/* Runs a Linux executable that Rattle built inside a Windows process.
 *
 * Rattle's programs need no library and no loader. All that ties them to Linux is the system calls, and
 * the compiler writes each one as the same seven bytes: mov eax, NUMBER; syscall. This file maps the
 * executable, points those bytes at engine_system_call, and answers the few calls that the core makes.
 * All its other machine code runs as the compiler wrote it.
 *
 * The core can list folders and talk to the host. It has no way to open, change or delete a file.
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <string.h>
#include "engine.h"

typedef struct {
    uint64_t rax, rbx, rbp, rsp, rdi, rsi, rdx, r8, r9, r10, r12, r13, r14, r15, rip, flags;
    uint64_t host, waits, unused[2];
    uint8_t ymm[16][32];
} context;
C_ASSERT(offsetof(context, ymm) == 160);

typedef struct { uint8_t *bytes; size_t size, room; } buffer;

context *engine_context;
volatile long engine_cancel;
engine_counts engine_stats;

void engine_enter(void);
void engine_trap(void);
void engine_leave(void);

#define PAGE 4096ull
#define STACK_BYTES (2ull << 20)
#define STACK_MAPPED (STACK_BYTES + (64ull << 10))
#define SITE_BYTES 7
#define STUB_BYTES 32
#define FOLDERS 16

static uint8_t *image, *stack;
static size_t image_bytes;
static HANDLE folders[FOLDERS];
static buffer input, output;
static size_t input_at;
static const char *stopped = "the core isn't loaded";
static __declspec(align(16)) uint8_t block[65536];

enum { EIO_ = 5, ENOENT_ = 2, EBADF_ = 9, ENOMEM_ = 12, EACCES_ = 13, EFAULT_ = 14, ENOTDIR_ = 20,
       EINVAL_ = 22, EMFILE_ = 24, ENOSYS_ = 38, ECANCELED_ = 125 };

static int append(buffer *to, const void *bytes, size_t size) {
    if (to->size + size > to->room) {
        size_t room = (to->size + size) * 2 + 4096;
        uint8_t *grown = to->bytes ? HeapReAlloc(GetProcessHeap(), 0, to->bytes, room)
                                   : HeapAlloc(GetProcessHeap(), 0, room);
        if (!grown) return 0;
        to->bytes = grown;
        to->room = room;
    }
    memcpy(to->bytes + to->size, bytes, size);
    to->size += size;
    return 1;
}

/* ---- System calls ---- */

static int64_t last_error(void) {
    switch (GetLastError()) {
    case ERROR_FILE_NOT_FOUND: case ERROR_PATH_NOT_FOUND: case ERROR_INVALID_NAME: case ERROR_BAD_NETPATH:
    case ERROR_INVALID_DRIVE: case ERROR_NOT_READY: case ERROR_BAD_NET_NAME: return -ENOENT_;
    case ERROR_ACCESS_DENIED: case ERROR_SHARING_VIOLATION: return -EACCES_;
    case ERROR_DIRECTORY: return -ENOTDIR_;
    default: return -EIO_;
    }
}

/* From the core's bytes to UTF-16. Three bytes may give half a surrogate pair, as names.rt says. */
static size_t widen(const uint8_t *from, wchar_t *to, size_t room) {
    size_t n = 0;
    while (*from && n + 2 < room) {
        uint32_t c = *from++;
        int more = c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : 0;
        if (more) c &= 0x3f >> more;
        while (more-- && (*from & 0xc0) == 0x80) c = c << 6 | (*from++ & 0x3f);
        if (c >= 0x10000) {
            to[n++] = (wchar_t)(0xd7c0 + (c >> 10));
            to[n++] = (wchar_t)(0xdc00 | (c & 0x3ff));
        } else to[n++] = (wchar_t)c;
    }
    to[n] = 0;
    return n;
}

static int64_t open_folder(const uint8_t *path) {
    static wchar_t wide[33000];
    if (engine_cancel) return -ECANCELED_;
    int slot = 0;
    while (slot < FOLDERS && folders[slot]) slot++;
    if (slot == FOLDERS) return -EMFILE_;
    /* The prefix lifts the limit of 260 characters. */
    wchar_t *start = wide + 8;
    size_t n = widen(path, start, 32700);
    if (n > 2 && start[1] == L':' && start[2] == L'\\') {
        start -= 4;
        memcpy(start, L"\\\\?\\", 8);
    } else if (n > 2 && start[0] == L'\\' && start[1] == L'\\' && start[2] != L'?' && start[2] != L'.') {
        start -= 6;
        memcpy(start, L"\\\\?\\UNC", 14);
        start[7] = L'\\';
    }
    HANDLE it = CreateFileW(start, FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                            0, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, 0);
    if (it == INVALID_HANDLE_VALUE) return last_error();
    BY_HANDLE_FILE_INFORMATION about;
    if (GetFileInformationByHandle(it, &about) && !(about.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
        CloseHandle(it);
        return -ENOTDIR_;
    }
    folders[slot] = it;
    engine_stats.folders++;
    return slot + 3;
}

static HANDLE *folder_of(uint64_t descriptor) {
    return descriptor >= 3 && descriptor < 3 + FOLDERS && folders[descriptor - 3] ? &folders[descriptor - 3] : 0;
}

static int64_t read_folder(HANDLE from, uint8_t *to, uint64_t size) {
    if (engine_cancel) return -ECANCELED_;
    if (size < sizeof block) return -EINVAL_;
    memset(block, 0, sizeof block);
    if (!GetFileInformationByHandleEx(from, FileFullDirectoryInfo, block, sizeof block))
        return GetLastError() == ERROR_NO_MORE_FILES ? 0 : last_error();
    engine_stats.blocks++;
    /* Only as much as the records take. */
    uint32_t at = 0, next, name;
    while (memcpy(&next, block + at, 4), next) at += next;
    memcpy(&name, block + at + 60, 4);
    memcpy(to, block, at + 68 + name);
    return at + 68 + name;
}

static int64_t map(uint64_t size) {
    size = (size + PAGE - 1) & ~(PAGE - 1);
    void *it = VirtualAlloc(0, size, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!it) return -ENOMEM_;
    engine_stats.mapped += size;
    return (int64_t)it;
}

static int64_t unmap(uint8_t *start, uint64_t size) {
    MEMORY_BASIC_INFORMATION about;
    size = (size + PAGE - 1) & ~(PAGE - 1);
    if (!VirtualQuery(start, &about, sizeof about) || about.State != MEM_COMMIT) return -EINVAL_;
    engine_stats.mapped -= size;
    if (about.AllocationBase == start && about.RegionSize <= size) return VirtualFree(start, 0, MEM_RELEASE) ? 0 : -EINVAL_;
    return VirtualFree(start, size, MEM_DECOMMIT) ? 0 : -EINVAL_;
}

/* The core calls this on the host's stack. */
void engine_system_call(void) {
    context *c = engine_context;
    HANDLE *folder;
    int64_t result = -ENOSYS_;
    engine_stats.system_calls++;
    switch (c->rax) {
    case 0: /* read */
        if (c->rdi == 0) {
            if (input_at == input.size) {
                /* The answer is complete, and the core wants the next request. */
                c->waits = 1;
                return;
            }
            uint64_t size = min(c->rdx, input.size - input_at);
            memcpy((void *)c->rsi, input.bytes + input_at, size);
            input_at += size;
            result = size;
        } else if ((folder = folder_of(c->rdi)) != 0) result = read_folder(*folder, (uint8_t *)c->rsi, c->rdx);
        else result = -EBADF_;
        break;
    case 1: /* write */
        if (c->rdi != 1 && c->rdi != 2) result = -EBADF_;
        else if (c->rdi == 2) result = c->rdx;
        else result = append(&output, (void *)c->rsi, c->rdx) ? (int64_t)c->rdx : -EIO_;
        break;
    case 3: /* close */
        result = -EBADF_;
        if ((folder = folder_of(c->rdi)) != 0) {
            CloseHandle(*folder);
            *folder = 0;
            result = 0;
        }
        break;
    case 9: result = map(c->rsi); break;
    case 11: result = unmap((uint8_t *)c->rdi, c->rsi); break;
    case 13: result = 0; break; /* rt_sigaction: Windows has no SIGPIPE to ignore */
    case 14: /* rt_sigprocmask, by which the start code asks whether its stack is there */
        result = c->rsi >= (uint64_t)stack && c->rsi < (uint64_t)stack + STACK_MAPPED ? -EINVAL_ : -EFAULT_;
        break;
    case 24: result = 0; break; /* sched_yield */
    case 25: { /* mremap */
        int64_t to = map(c->rdx);
        if (to > 0) {
            memcpy((void *)to, (void *)c->rdi, min(c->rsi, c->rdx));
            unmap((uint8_t *)c->rdi, c->rsi);
        }
        result = to;
        break;
    }
    case 28: result = 0; break; /* madvise: the runtime only discards pages that it unmaps next */
    case 97: { /* getrlimit */
        uint64_t limit[2] = { STACK_BYTES, STACK_BYTES };
        memcpy((void *)c->rsi, limit, sizeof limit);
        result = 0;
        break;
    }
    case 99: { /* sysinfo: 1 GiB of memory, which only bounds the stack */
        uint8_t about[112] = { 0 };
        about[35] = 0x40;
        about[104] = 1;
        memcpy((void *)c->rdi, about, sizeof about);
        result = 0;
        break;
    }
    case 257: result = open_folder((const uint8_t *)c->rsi); break;
    case 60: case 231: /* exit */
        stopped = "the core ended";
        c->waits = 1;
        return;
    }
    c->rax = (uint64_t)result;
}

/* A Rattle program that panics or runs out of stack executes a trap. */
static LONG CALLBACK on_exception(EXCEPTION_POINTERS *it) {
    uint64_t at = it->ContextRecord->Rip;
    if (!image || at < (uint64_t)image || at >= (uint64_t)image + image_bytes) return EXCEPTION_CONTINUE_SEARCH;
    stopped = it->ExceptionRecord->ExceptionCode == EXCEPTION_ACCESS_VIOLATION ? "the core touched bad memory"
                                                                                : "the core stopped with a panic";
    it->ContextRecord->Rip = (uint64_t)engine_leave;
    return EXCEPTION_CONTINUE_EXECUTION;
}

/* ---- Loading ---- */

typedef struct { uint32_t type, flags; uint64_t offset, address, physical, in_file, in_memory, align; } segment;

static void put(uint8_t **at, const void *bytes, size_t size) { memcpy(*at, bytes, size); *at += size; }

const char *engine_start(const void *elf, size_t size) {
    static context *area;
    const uint8_t *file = elf;
    segment parts[16];
    uint64_t entry, table;
    uint16_t count, i;
    uint64_t end = 0;
    size_t sites = 0;

    if (image) VirtualFree(image, 0, MEM_RELEASE);
    if (stack) VirtualFree(stack, 0, MEM_RELEASE);
    image = stack = 0;
    for (i = 0; i < FOLDERS; i++) if (folders[i]) { CloseHandle(folders[i]); folders[i] = 0; }
    if (!IsProcessorFeaturePresent(PF_AVX2_INSTRUCTIONS_AVAILABLE)) return stopped = "this processor has no AVX2";
    if (size < 64 || memcmp(file, "\177ELF\2\1", 6) || file[16] != 3 || file[18] != 62) return stopped = "the core isn't an ELF file";
    memcpy(&entry, file + 24, 8);
    memcpy(&table, file + 32, 8);
    memcpy(&count, file + 56, 2);
    if (count > 16 || table > size || count * sizeof(segment) > size - table) return stopped = "the core is malformed";
    memcpy(parts, file + table, count * sizeof(segment));
    for (i = 0; i < count; i++) {
        segment *p = &parts[i];
        if (p->type != 1) continue;
        if (p->in_file > size || p->offset > size - p->in_file || p->in_file > p->in_memory || p->in_memory > 1u << 30 || p->address > 1u << 30)
            return stopped = "the core is malformed";
        end = max(end, p->address + p->in_memory);
        if (p->flags & 1)
            for (uint64_t at = p->offset; at + SITE_BYTES <= p->offset + p->in_file; at++)
                sites += file[at] == 0xb8 && file[at + 3] == 0 && file[at + 4] == 0 && file[at + 5] == 0x0f && file[at + 6] == 5;
    }
    end = (end + PAGE - 1) & ~(PAGE - 1);
    uint64_t stubs_bytes = (sites * STUB_BYTES + PAGE - 1) & ~(PAGE - 1);
    image_bytes = end + stubs_bytes;
    image = VirtualAlloc(0, image_bytes, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    stack = VirtualAlloc(0, STACK_MAPPED, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!area) area = VirtualAlloc(0, sizeof *area, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!image || !stack || !area) return stopped = "there isn't enough memory";
    for (i = 0; i < count; i++) if (parts[i].type == 1) memcpy(image + parts[i].address, file + parts[i].offset, parts[i].in_file);

    /* Each system call becomes a jump to its own stub: mov eax, NUMBER; lea r11, [after]; jmp engine_trap. */
    uint8_t *stub = image + end;
    for (i = 0; i < count; i++) {
        if (parts[i].type != 1 || !(parts[i].flags & 1)) continue;
        uint8_t *at = image + parts[i].address, *last = at + parts[i].in_file;
        for (; at + SITE_BYTES <= last; at++) {
            if (!(at[0] == 0xb8 && at[3] == 0 && at[4] == 0 && at[5] == 0x0f && at[6] == 5)) continue;
            uint8_t *to = stub;
            int32_t back;
            uint64_t trap = (uint64_t)engine_trap;
            put(&to, at, 5);
            back = (int32_t)(at + SITE_BYTES - (to + 7));
            put(&to, "\x4c\x8d\x1d", 3);
            put(&to, &back, 4);
            put(&to, "\x48\xb9", 2);
            put(&to, &trap, 8);
            put(&to, "\xff\xe1", 2);
            int32_t there = (int32_t)(stub - (at + 5));
            at[0] = 0xe9;
            memcpy(at + 1, &there, 4);
            at[5] = at[6] = 0xcc;
            at += SITE_BYTES - 1;
            stub += STUB_BYTES;
        }
    }
    DWORD old;
    for (i = 0; i < count; i++) {
        if (parts[i].type != 1 || parts[i].flags & 2) continue;
        VirtualProtect(image + parts[i].address, parts[i].in_memory, parts[i].flags & 1 ? PAGE_EXECUTE_READ : PAGE_READONLY, &old);
    }
    if (stubs_bytes) VirtualProtect(image + end, stubs_bytes, PAGE_EXECUTE_READ, &old);
    FlushInstructionCache(GetCurrentProcess(), image, image_bytes);

    /* What Linux puts on a new program's stack: the count and addresses of its arguments, its variables
       and facts about the system, each list with a null at its end, and the strings. */
    uint64_t *top = (uint64_t *)(stack + STACK_MAPPED - 16384);
    memset(area, 0, sizeof *area);
    top[0] = 1;
    top[1] = (uint64_t)(top + 16);
    memcpy(top + 16, "core\0core", 10);
    area->rsp = (uint64_t)top;
    area->rip = (uint64_t)image + entry;
    area->flags = 0x202;
    engine_context = area;
    input.size = input_at = output.size = 0;
    memset(&engine_stats, 0, sizeof engine_stats);
    engine_stats.sites = (uint32_t)sites;
    static void *handler;
    if (!handler) handler = AddVectoredExceptionHandler(1, on_exception);
    stopped = 0;
    engine_enter(); /* up to its first read */
    return stopped;
}

const char *engine_call(const void *request, uint32_t size, const uint8_t **answer, uint32_t *answer_size) {
    if (stopped) return stopped;
    input.size = input_at = output.size = 0;
    if (!append(&input, &size, 4) || !append(&input, request, size)) return "there isn't enough memory";
    engine_context->waits = 0;
    engine_context->rax = min(engine_context->rdx, input.size);
    memcpy((void *)engine_context->rsi, input.bytes, engine_context->rax);
    input_at = engine_context->rax;
    engine_enter();
    if (stopped) return stopped;
    uint32_t length;
    if (output.size < 5 || (memcpy(&length, output.bytes, 4), length != output.size - 4)) return stopped = "the core's answer is malformed";
    *answer = output.bytes + 4;
    *answer_size = length;
    return 0;
}
