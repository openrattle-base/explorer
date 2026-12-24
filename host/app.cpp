// Rattle Explorer's window. It draws, takes input, and hands files to Windows's own shell to open, copy or
// delete. What a folder holds, its order, the filter and the search all come from the Rattle core.
#define UNICODE
#define _UNICODE
#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <uxtheme.h>
#include <algorithm>
#include <map>
#include <set>
#include <string>
#include <vector>
extern "C" {
#include "engine.h"
}

using std::wstring;
typedef std::vector<uint8_t> Bytes;

enum { BY_NAME, BY_SIZE, BY_DATE, BY_TYPE };
enum { WM_DONE = WM_APP + 1, WM_ICON, WM_CHANGED };
enum { ID_ADDRESS = 10, ID_FILTER, TIMER_REFRESH = 1, TIMER_TYPED };
enum Hit { NOTHING, BACK, FORWARD, UP, REFRESH, PLACE, COLUMN, ROW, THUMB, TRACK, EMPTY };

// ---- Text ----

// The core's names are UTF-8, but Windows also allows half a surrogate pair. That has three bytes.
static wstring widen(const uint8_t *at, size_t size) {
    wstring out;
    const uint8_t *end = at + size;
    while (at < end) {
        uint32_t c = *at++;
        int more = c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : 0;
        if (more) c &= 0x3f >> more;
        while (more-- && at < end) c = c << 6 | (*at++ & 0x3f);
        if (c >= 0x10000) {
            out += (wchar_t)(0xd7c0 + (c >> 10));
            out += (wchar_t)(0xdc00 | (c & 0x3ff));
        } else out += (wchar_t)c;
    }
    return out;
}

static void narrow(Bytes &out, const wstring &text) {
    for (size_t i = 0; i < text.size(); i++) {
        uint32_t c = text[i];
        if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.size() && text[i + 1] >= 0xdc00 && text[i + 1] < 0xe000)
            c = 0x10000 + ((c - 0xd800) << 10) + (text[++i] - 0xdc00);
        if (c < 0x80) out.push_back((uint8_t)c);
        else if (c < 0x800) out.insert(out.end(), { (uint8_t)(0xc0 | c >> 6), (uint8_t)(0x80 | (c & 63)) });
        else if (c < 0x10000) out.insert(out.end(), { (uint8_t)(0xe0 | c >> 12), (uint8_t)(0x80 | (c >> 6 & 63)), (uint8_t)(0x80 | (c & 63)) });
        else out.insert(out.end(), { (uint8_t)(0xf0 | c >> 18), (uint8_t)(0x80 | (c >> 12 & 63)), (uint8_t)(0x80 | (c >> 6 & 63)), (uint8_t)(0x80 | (c & 63)) });
    }
}

static wstring grouped(uint64_t n) {
    wstring digits = std::to_wstring(n);
    for (int at = (int)digits.size() - 3; at > 0; at -= 3) digits.insert(at, L",");
    return digits;
}

static wstring join(const wstring &folder, const wstring &name) {
    return folder.empty() || folder.back() == L'\\' ? folder + name : folder + L"\\" + name;
}

static wstring parent_of(const wstring &path) {
    size_t at = path.find_last_of(L'\\');
    if (at == wstring::npos || path.size() <= 3) return L"";
    if (path.compare(0, 2, L"\\\\") == 0 && std::count(path.begin(), path.end(), L'\\') <= 3) return L"";
    return at == 2 ? path.substr(0, 3) : path.substr(0, at);
}

static wstring leaf_of(const wstring &path) {
    size_t at = path.find_last_of(L'\\');
    return path.size() <= 3 || at == wstring::npos ? path : path.substr(at + 1);
}

static double now() {
    static LARGE_INTEGER hz;
    LARGE_INTEGER t;
    if (!hz.QuadPart) QueryPerformanceFrequency(&hz);
    QueryPerformanceCounter(&t);
    return t.QuadPart * 1000.0 / hz.QuadPart;
}

// ---- The core, on its own thread ----

struct Job {
    wstring path, query; // With a query, a search below the path.
    wstring filter;
    int column = BY_NAME;
    bool descending = false, reads = false;
    unsigned number = 0;
};

struct Done {
    Job job;
    wstring error;
    uint32_t count = 0, folders = 0, shown = 0;
    uint64_t bytes = 0;
    double read_ms = 0, view_ms = 0;
};

struct Row {
    wstring name;
    uint32_t attributes = 0;
    uint64_t size = 0, modified = 0;
    bool is_folder() const { return attributes & FILE_ATTRIBUTE_DIRECTORY; }
};

static HWND window;
static CRITICAL_SECTION core_lock, job_lock;
static HANDLE job_ready;
static Job next_job;
static bool has_job;

static bool ask(const Bytes &request, Bytes &answer, wstring &error) {
    const uint8_t *bytes;
    uint32_t size;
    const char *problem = engine_call(request.data(), (uint32_t)request.size(), &bytes, &size);
    if (problem) {
        // Start again from the same file, so that one bad folder can't end the program.
        HRSRC it = FindResource(0, MAKEINTRESOURCE(1), RT_RCDATA);
        engine_start(LockResource(LoadResource(0, it)), SizeofResource(0, it));
        error = widen((const uint8_t *)problem, strlen(problem));
        return false;
    }
    if (bytes[0]) {
        error = widen(bytes + 1, size - 1);
        size_t at = error.find(L" (os error");
        if (at != wstring::npos) error.resize(at);
        return false;
    }
    answer.assign(bytes + 1, bytes + size);
    return true;
}

static uint32_t number_at(const Bytes &from, size_t at) { uint32_t n; memcpy(&n, &from[at], 4); return n; }
static uint64_t long_at(const Bytes &from, size_t at) { uint64_t n; memcpy(&n, &from[at], 8); return n; }

static DWORD WINAPI core_thread(void *) {
    for (;;) {
        WaitForSingleObject(job_ready, INFINITE);
        // The window may look at rows between jobs, and only then.
        EnterCriticalSection(&core_lock);
        EnterCriticalSection(&job_lock);
        Job job = next_job;
        bool is_new = has_job;
        has_job = false;
        engine_cancel = 0;
        LeaveCriticalSection(&job_lock);
        if (is_new) {
            Done *done = new Done;
            done->job = job;
            Bytes request, answer;
            bool is_good = true;
            if (job.reads) {
                request.push_back(job.query.empty() ? 'W' : 'w');
                narrow(request, job.path);
                if (!job.query.empty()) {
                    request.push_back(0);
                    narrow(request, job.query);
                }
                double start = now();
                is_good = ask(request, answer, done->error);
                done->read_ms = now() - start;
                if (is_good) {
                    done->count = number_at(answer, 0);
                    done->folders = number_at(answer, 4);
                    done->bytes = long_at(answer, 8);
                }
            }
            if (is_good) {
                request = { 'V', (uint8_t)job.column, (uint8_t)job.descending };
                narrow(request, job.filter);
                double start = now();
                if (ask(request, answer, done->error)) done->shown = number_at(answer, 0);
                done->view_ms = now() - start;
            }
            LeaveCriticalSection(&core_lock);
            PostMessage(window, WM_DONE, 0, (LPARAM)done);
        } else LeaveCriticalSection(&core_lock);
    }
}

// ---- Icons, on another thread, since the shell may be slow ----

struct Kind { HICON icon = 0; wstring name; };
static std::map<wstring, Kind> kinds;
static std::set<wstring> asked_kinds;
static std::vector<wstring> icon_queue;
static CRITICAL_SECTION icon_lock;
static HANDLE icon_ready;
static UINT icon_size;

static DWORD WINAPI icon_thread(void *) {
    CoInitializeEx(0, COINIT_APARTMENTTHREADED);
    for (;;) {
        WaitForSingleObject(icon_ready, INFINITE);
        for (;;) {
            EnterCriticalSection(&icon_lock);
            if (icon_queue.empty()) { LeaveCriticalSection(&icon_lock); break; }
            wstring key = icon_queue.back();
            icon_queue.pop_back();
            LeaveCriticalSection(&icon_lock);
            SHFILEINFO about = {};
            UINT flags = SHGFI_ICON | SHGFI_TYPENAME | SHGFI_SMALLICON;
            // A key is an extension, a slash for a folder, or a path for something with its own icon.
            bool is_path = key.size() > 2 && key[1] == L':';
            SHGetFileInfo(is_path ? key.c_str() : key == L"/" ? L"folder" : (L"x" + key).c_str(), key == L"/" ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL,
                          &about, sizeof about, is_path ? flags : flags | SHGFI_USEFILEATTRIBUTES);
            Kind *kind = new Kind;
            kind->icon = about.hIcon;
            kind->name = about.szTypeName;
            if (!PostMessage(window, WM_ICON, (WPARAM)new wstring(key), (LPARAM)kind)) return 0;
        }
    }
}

static const Kind &kind_of(const wstring &key) {
    static const Kind none;
    auto it = kinds.find(key);
    if (it != kinds.end()) return it->second;
    if (asked_kinds.insert(key).second) {
        EnterCriticalSection(&icon_lock);
        icon_queue.push_back(key);
        LeaveCriticalSection(&icon_lock);
        SetEvent(icon_ready);
    }
    return none;
}

// ---- State ----

struct Place { wstring name, path; wchar_t glyph; bool is_heading; };
struct Visit { wstring path; int scroll; wstring selected; };

static std::vector<Place> places;
static std::vector<Visit> behind, ahead;
static wstring folder, searched, message, select_after, typed;
static Done state;
static int column = BY_NAME, scroll_y, anchor_row = -1, focus_row = -1, hot_index = -1, drag_from, drag_scroll;
static bool descending, is_busy, is_dark, is_dragging, is_tracked;
static Hit hot = NOTHING;
static std::set<uint32_t> selection;
static unsigned job_number;
static HWND address, filter;
static HANDLE watch_stop;
static WNDPROC edit_proc;
static HFONT font, bold, small_font, glyphs;
static UINT dpi = 96;
static HBITMAP back_bitmap;
static HDC back;
static uint32_t *pixels;
static int width, height;

// Rows near the ones in sight.
static std::vector<Row> cache;
static uint32_t cache_start;
static unsigned cache_epoch, epoch;

static int px(int n) { return MulDiv(n, dpi, 96); }

struct Colors { COLORREF window, side, line, text, dim, hover, picked, accent, field; };
static const Colors light = { RGB(255, 255, 255), RGB(246, 247, 250), RGB(230, 232, 238), RGB(24, 26, 32), RGB(105, 110, 122), RGB(241, 243, 248), RGB(221, 230, 255), RGB(31, 79, 255), RGB(255, 255, 255) };
static const Colors dark = { RGB(24, 25, 29), RGB(31, 33, 38), RGB(48, 50, 58), RGB(236, 238, 243), RGB(152, 157, 170), RGB(38, 40, 47), RGB(38, 55, 110), RGB(116, 148, 255), RGB(38, 40, 47) };
static const Colors *colors = &light;

static int top_height() { return px(56); }
static int side_width() { return width < px(640) ? 0 : px(196); }
static int header_height() { return px(32); }
static int status_height() { return px(30); }
static int row_height() { return px(30); }
static int list_top() { return top_height() + header_height(); }
static int list_height() { return std::max(0, height - list_top() - status_height()); }
static int max_scroll() { return (int)std::max<int64_t>(0, (int64_t)state.shown * row_height() + px(8) - list_height()); }

struct Cell { int left, right; };
static Cell cell(int which) {
    int left = side_width() + px(12), right = width - px(20);
    int size = px(96), type = width > px(820) ? px(170) : 0, date = width > px(560) ? px(150) : 0;
    switch (which) {
    case BY_SIZE: return { right - size, right };
    case BY_TYPE: return { right - size - type, right - size };
    case BY_DATE: return { right - size - type - date, right - size - type };
    default: return { left, right - size - type - date - px(12) };
    }
}

// ---- Rows ----

static const Row *row_at(uint32_t row) {
    if (row >= state.shown) return 0;
    if (cache_epoch != epoch || row < cache_start || row >= cache_start + cache.size()) {
        // While the core reads another folder, the old rows are gone.
        if (!TryEnterCriticalSection(&core_lock)) return 0;
        Bytes request = { 'R' }, answer;
        wstring error;
        uint32_t start = row > 100 ? row - 100 : 0, count = 400;
        request.insert(request.end(), (uint8_t *)&start, (uint8_t *)(&start + 1));
        request.insert(request.end(), (uint8_t *)&count, (uint8_t *)(&count + 1));
        bool is_good = ask(request, answer, error);
        LeaveCriticalSection(&core_lock);
        cache.clear();
        cache_epoch = epoch;
        cache_start = start;
        if (!is_good) return 0;
        size_t at = 4;
        for (uint32_t n = number_at(answer, 0); n--;) {
            Row it;
            it.attributes = number_at(answer, at);
            it.size = long_at(answer, at + 4);
            it.modified = long_at(answer, at + 12);
            uint32_t length = number_at(answer, at + 20);
            it.name = widen(&answer[at + 24], length);
            at += 24 + length;
            cache.push_back(it);
        }
    }
    return row < cache_start + cache.size() ? &cache[row - cache_start] : 0;
}

static wstring path_at(uint32_t row) {
    const Row *it = row_at(row);
    return it ? join(folder, it->name) : L"";
}

static void repaint() { InvalidateRect(window, 0, FALSE); }

static void send_job(bool reads) {
    EnterCriticalSection(&job_lock);
    // A view that follows an unfinished read mustn't replace it.
    bool still_reads = has_job && next_job.reads;
    next_job.path = folder;
    next_job.query = searched;
    int length = GetWindowTextLength(filter);
    wstring text(length + 1, 0);
    GetWindowText(filter, &text[0], length + 1);
    text.resize(length);
    next_job.filter = searched.empty() ? text : L"";
    next_job.column = column;
    next_job.descending = descending;
    next_job.reads = reads || still_reads;
    next_job.number = ++job_number;
    has_job = true;
    if (reads) engine_cancel = 1;
    LeaveCriticalSection(&job_lock);
    is_busy = true;
    SetEvent(job_ready);
}

struct Watch { wstring path; HANDLE stop; };

static DWORD WINAPI watch_thread(void *it_) {
    Watch *it = (Watch *)it_;
    HANDLE change = FindFirstChangeNotification(it->path.c_str(), FALSE, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE);
    if (change != INVALID_HANDLE_VALUE) {
        HANDLE both[] = { it->stop, change };
        while (WaitForMultipleObjects(2, both, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
            PostMessage(window, WM_CHANGED, 0, 0);
            if (WaitForSingleObject(it->stop, 400) == WAIT_OBJECT_0 || !FindNextChangeNotification(change)) break;
        }
        FindCloseChangeNotification(change);
    }
    CloseHandle(it->stop);
    delete it;
    return 0;
}

// Watches one folder at a time. The thread closes its own copy of the event.
static void watch(const wstring &path) {
    if (watch_stop) {
        SetEvent(watch_stop);
        CloseHandle(watch_stop);
    }
    watch_stop = CreateEvent(0, TRUE, FALSE, 0);
    Watch *it = new Watch;
    it->path = path;
    DuplicateHandle(GetCurrentProcess(), watch_stop, GetCurrentProcess(), &it->stop, 0, FALSE, DUPLICATE_SAME_ACCESS);
    CloseHandle(CreateThread(0, 0, watch_thread, it, 0, 0));
}

// ---- Going places ----

static void set_filter_text(const wchar_t *text) {
    // Setting the text notifies the window, which must not start a job for it.
    SetWindowLongPtr(filter, GWLP_USERDATA, 1);
    SetWindowText(filter, text);
    SetWindowLongPtr(filter, GWLP_USERDATA, 0);
}

static void remember(std::vector<Visit> &where) {
    if (folder.empty()) return;
    const Row *it = focus_row >= 0 ? row_at(focus_row) : 0;
    where.push_back({ folder, scroll_y, it ? it->name : L"" });
}

static void show_folder(const wstring &path, const wstring &selected) {
    folder = path;
    searched.clear();
    select_after = selected;
    set_filter_text(L"");
    SetWindowText(address, path.c_str());
    SetWindowText(window, (leaf_of(path) + L" - Rattle Explorer").c_str());
    selection.clear();
    focus_row = anchor_row = -1;
    scroll_y = 0;
    send_job(true);
    watch(path);
    repaint();
}

static void go(wstring path) {
    while (path.size() > 3 && path.back() == L'\\') path.pop_back();
    if (path.size() == 2 && path[1] == L':') path += L'\\';
    if (path.empty() || path == folder && searched.empty()) return;
    remember(behind);
    ahead.clear();
    show_folder(path, L"");
}

static void travel(std::vector<Visit> &from, std::vector<Visit> &to) {
    if (from.empty()) return;
    remember(to);
    Visit it = from.back();
    from.pop_back();
    show_folder(it.path, it.selected);
}

static void go_up() {
    wstring up = parent_of(folder), old = leaf_of(folder);
    if (up.empty()) return;
    remember(behind);
    ahead.clear();
    show_folder(up, old);
}

static void refresh() {
    const Row *it = focus_row >= 0 ? row_at(focus_row) : 0;
    if (it) select_after = it->name;
    send_job(true);
}

static void open_row(int row) {
    const Row *it = row_at(row);
    if (!it) return;
    wstring path = path_at(row);
    if (it->is_folder()) go(path);
    else ShellExecute(window, 0, path.c_str(), 0, path.substr(0, path.find_last_of(L'\\')).c_str(), SW_SHOWNORMAL);
}

static void keep_in_sight(int row) {
    int top = row * row_height(), bottom = top + row_height() + px(8);
    if (top < scroll_y) scroll_y = top;
    if (bottom > scroll_y + list_height()) scroll_y = bottom - list_height();
    scroll_y = std::max(0, std::min(scroll_y, max_scroll()));
}

static void select_only(int row) {
    selection.clear();
    if (row >= 0 && row < (int)state.shown) {
        selection.insert(row);
        keep_in_sight(row);
    }
    focus_row = anchor_row = row;
    repaint();
}

static void select_range(int to) {
    if (anchor_row < 0) anchor_row = 0;
    selection.clear();
    for (int i = std::min(anchor_row, to); i <= std::max(anchor_row, to); i++) selection.insert(i);
    focus_row = to;
    keep_in_sight(to);
    repaint();
}

// ---- Windows's own menu and commands for files ----

static IContextMenu2 *menu_open;

// The items have to share one folder, so in a search only those beside the first are taken.
static IContextMenu *shell_menu() {
    std::vector<PIDLIST_ABSOLUTE> all;
    std::vector<PCUITEMID_CHILD> children;
    IShellFolder *parent = 0;
    IContextMenu *menu = 0;
    wstring first;
    for (uint32_t row : selection) {
        wstring path = path_at(row);
        if (path.empty()) continue;
        if (first.empty()) first = parent_of(path);
        PIDLIST_ABSOLUTE id;
        if (parent_of(path) != first || FAILED(SHParseDisplayName(path.c_str(), 0, &id, 0, 0))) continue;
        all.push_back(id);
        PCUITEMID_CHILD child;
        IShellFolder *it;
        if (SUCCEEDED(SHBindToParent(id, IID_PPV_ARGS(&it), &child))) {
            children.push_back(child);
            if (parent) it->Release();
            else parent = it;
        }
    }
    if (parent && !children.empty()) parent->GetUIObjectOf(window, (UINT)children.size(), children.data(), IID_IContextMenu, 0, (void **)&menu);
    if (parent) parent->Release();
    for (auto id : all) CoTaskMemFree(id);
    return menu;
}

static IContextMenu *background_menu() {
    PIDLIST_ABSOLUTE id;
    IContextMenu *menu = 0;
    IShellFolder *it;
    if (FAILED(SHParseDisplayName(folder.c_str(), 0, &id, 0, 0))) return 0;
    if (SUCCEEDED(SHBindToObject(0, id, 0, IID_PPV_ARGS(&it)))) {
        it->CreateViewObject(window, IID_PPV_ARGS(&menu));
        it->Release();
    }
    CoTaskMemFree(id);
    return menu;
}

static void invoke(IContextMenu *menu, const char *verb, int number) {
    wstring where = folder;
    CMINVOKECOMMANDINFOEX it = { sizeof it };
    it.fMask = CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE;
    it.hwnd = window;
    it.lpVerb = verb ? verb : MAKEINTRESOURCEA(number);
    wstring wide = verb ? widen((const uint8_t *)verb, strlen(verb)) : L"";
    it.lpVerbW = verb ? wide.c_str() : MAKEINTRESOURCEW(number);
    it.lpDirectoryW = where.c_str();
    it.nShow = SW_SHOWNORMAL;
    GetCursorPos(&it.ptInvoke);
    menu->InvokeCommand((CMINVOKECOMMANDINFO *)&it);
}

static void command(const char *verb, bool on_folder = false) {
    if (IContextMenu *menu = on_folder ? background_menu() : selection.empty() ? 0 : shell_menu()) {
        // Some verbs work only once the menu has been filled.
        HMENU popup = CreatePopupMenu();
        menu->QueryContextMenu(popup, 0, 1, 0x7fff, CMF_NORMAL);
        invoke(menu, verb, 0);
        DestroyMenu(popup);
        menu->Release();
    }
}

static void show_menu(int x, int y) {
    IContextMenu *menu = selection.empty() ? background_menu() : shell_menu();
    if (!menu) return;
    HMENU popup = CreatePopupMenu();
    menu->QueryContextMenu(popup, 0, 1, 0x7fff, CMF_NORMAL);
    menu->QueryInterface(IID_PPV_ARGS(&menu_open));
    int picked = TrackPopupMenuEx(popup, TPM_RETURNCMD | TPM_RIGHTBUTTON, x, y, window, 0);
    if (menu_open) menu_open->Release();
    menu_open = 0;
    if (picked > 0) {
        char verb[64] = "";
        menu->GetCommandString(picked - 1, GCS_VERBA, 0, verb, sizeof verb);
        // Folders open here, and not in Windows's own window.
        if (!strcmp(verb, "open") && selection.size() == 1) open_row(*selection.begin());
        else invoke(menu, 0, picked - 1);
    }
    DestroyMenu(popup);
    menu->Release();
}

static void new_folder() {
    if (!searched.empty()) return;
    wstring name = L"New folder";
    for (int i = 2; !CreateDirectory(join(folder, name).c_str(), 0); i++) {
        if (GetLastError() != ERROR_ALREADY_EXISTS || i > 999) return;
        name = L"New folder (" + std::to_wstring(i) + L")";
    }
    select_after = name;
    send_job(true);
}

// ---- Drawing ----

static void fill(int left, int top, int right, int bottom, COLORREF color) {
    left = std::max(left, 0), top = std::max(top, 0), right = std::min(right, width), bottom = std::min(bottom, height);
    uint32_t it = GetRValue(color) << 16 | GetGValue(color) << 8 | GetBValue(color);
    for (int y = top; y < bottom; y++) std::fill(pixels + y * width + left, pixels + y * width + std::max(left, right), it);
}

// A rectangle with smooth round corners.
static void round_box(int left, int top, int right, int bottom, float radius, COLORREF color) {
    float cx = (left + right) / 2.f, cy = (top + bottom) / 2.f, hw = (right - left) / 2.f - radius, hh = (bottom - top) / 2.f - radius;
    for (int y = std::max(top, 0); y < std::min(bottom, height); y++)
        for (int x = std::max(left, 0); x < std::min(right, width); x++) {
            float dx = std::max(fabsf(x + .5f - cx) - hw, 0.f), dy = std::max(fabsf(y + .5f - cy) - hh, 0.f);
            float cover = std::min(1.f, std::max(0.f, radius - sqrtf(dx * dx + dy * dy) + .5f));
            uint32_t &p = pixels[y * width + x];
            auto mix = [&](int shift, int to) { int from = p >> shift & 255; return (uint32_t)(from + (to - from) * cover + .5f) << shift; };
            p = mix(16, GetRValue(color)) | mix(8, GetGValue(color)) | mix(0, GetBValue(color));
        }
}

static void text(const wstring &it, RECT box, HFONT with, COLORREF color, UINT flags = 0) {
    SelectObject(back, with);
    SetTextColor(back, color);
    DrawText(back, it.c_str(), (int)it.size(), &box, DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX | DT_END_ELLIPSIS | flags);
}

static wstring when(uint64_t time) {
    if (!time) return L"";
    FILETIME utc = { (DWORD)time, (DWORD)(time >> 32) };
    SYSTEMTIME system, local;
    wchar_t day[64], hour[64];
    if (!FileTimeToSystemTime(&utc, &system) || !SystemTimeToTzSpecificLocalTime(0, &system, &local)) return L"";
    GetDateFormatEx(LOCALE_NAME_USER_DEFAULT, DATE_SHORTDATE, &local, 0, day, 64, 0);
    GetTimeFormatEx(LOCALE_NAME_USER_DEFAULT, TIME_NOSECONDS, &local, 0, hour, 64);
    return wstring(day) + L" " + hour;
}

static wstring size_text(uint64_t size) {
    wchar_t out[32];
    StrFormatByteSizeW(size, out, 32);
    return out;
}

static wstring key_of(const Row &row) {
    if (row.is_folder()) return L"/";
    size_t dot = row.name.find_last_of(L'.');
    if (dot == wstring::npos || row.name.find(L'\\', dot) != wstring::npos) return L"";
    wstring key = row.name.substr(dot);
    CharLowerBuff(&key[0], (DWORD)key.size());
    // Programs and shortcuts have their own icons.
    if (key == L".exe" || key == L".lnk" || key == L".ico") return join(folder, row.name);
    return key;
}

static void draw_button(int index, wchar_t glyph, bool is_on, Hit hit) {
    int left = px(10) + index * px(38), top = px(11), size = px(34);
    if (hot == hit && is_on) round_box(left, top, left + size, top + size, (float)px(8), colors->hover);
    text(wstring(1, glyph), { left, top, left + size, top + size }, glyphs, is_on ? colors->text : colors->line, DT_CENTER);
}

static void draw_field(HWND edit) {
    RECT box;
    GetWindowRect(edit, &box);
    MapWindowPoints(0, window, (POINT *)&box, 2);
    int left = box.left - px(12), right = box.right + px(10), top = px(11), bottom = px(45);
    bool has_focus = GetFocus() == edit;
    round_box(left, top, right, bottom, (float)px(8), has_focus ? colors->accent : colors->line);
    int edge = has_focus ? std::max(2, px(2) - 1) : std::max(1, px(1));
    round_box(left + edge, top + edge, right - edge, bottom - edge, (float)px(8) - edge, colors->field);
}

static void draw_header() {
    static const wchar_t *names[] = { L"Name", L"Size", L"Date modified", L"Type" };
    int top = top_height(), bottom = top + header_height();
    fill(side_width(), top, width, bottom, colors->window);
    for (int i = 0; i < 4; i++) {
        Cell c = cell(i);
        if (c.right - c.left < px(30)) continue;
        if (hot == COLUMN && hot_index == i) round_box(c.left - px(4), top + px(3), c.right, bottom - px(3), (float)px(6), colors->hover);
        wstring label = names[i];
        if (column == i) label += descending ? L"  \u2193" : L"  \u2191";
        text(label, { c.left + (i == BY_NAME ? px(6) : px(4)), top, c.right - px(8), bottom }, small_font, column == i ? colors->accent : colors->dim, i == BY_SIZE ? DT_RIGHT : 0);
    }
    fill(side_width(), bottom - 1, width, bottom, colors->line);
}

static void draw_rows() {
    int top = list_top(), left = side_width(), rows = row_height();
    fill(left, top, width, height - status_height(), colors->window);
    if (!message.empty() || !state.shown) {
        wstring note = !message.empty() ? message : is_busy ? L"" : !searched.empty() ? L"No file here has that in its name" : state.count ? L"Nothing matches the filter. Press Enter to search the folders below." : L"This folder is empty";
        text(note, { left, top + px(24), width, top + px(64) }, font, colors->dim, DT_CENTER);
        return;
    }
    HRGN clip = CreateRectRgn(left, top, width, height - status_height());
    for (int row = scroll_y / rows; row < (int)state.shown; row++) {
        int y = top + px(4) + row * rows - scroll_y;
        if (y >= height - status_height()) break;
        const Row *it = row_at(row);
        if (!it) continue;
        bool is_picked = selection.count(row) != 0;
        int low = std::max(y, top), high = std::min(y + rows - px(2), height - status_height());
        if (low < high && (is_picked || hot == ROW && hot_index == row))
            round_box(left + px(8), y < top ? top - px(8) : y, width - px(16), high, (float)px(6), is_picked ? colors->picked : colors->hover);
        SelectClipRgn(back, clip);
        Cell c = cell(BY_NAME);
        const Kind &kind = kind_of(key_of(*it));
        bool is_hidden = (it->attributes & FILE_ATTRIBUTE_HIDDEN) != 0;
        if (kind.icon) DrawIconEx(back, c.left + px(4), y + (rows - px(2) - icon_size) / 2, kind.icon, icon_size, icon_size, 0, 0, DI_NORMAL);
        int bottom = y + rows - px(2);
        text(it->name, { c.left + px(10) + (int)icon_size, y, c.right, bottom }, font, is_hidden ? colors->dim : colors->text, searched.empty() ? 0 : DT_PATH_ELLIPSIS);
        c = cell(BY_DATE);
        if (c.right > c.left) text(when(it->modified), { c.left + px(4), y, c.right - px(8), bottom }, font, colors->dim);
        c = cell(BY_TYPE);
        if (c.right > c.left) text(kind.name, { c.left + px(4), y, c.right - px(8), bottom }, font, colors->dim);
        c = cell(BY_SIZE);
        if (!it->is_folder()) text(size_text(it->size), { c.left, y, c.right - px(8), bottom }, font, colors->dim, DT_RIGHT);
        SelectClipRgn(back, 0);
        GdiFlush();
    }
    DeleteObject(clip);
    // round_box writes over the header where a row is cut off, so draw that last.
}

static bool thumb(int &top, int &bottom) {
    int limit = max_scroll();
    if (!limit) return false;
    int track = list_height() - px(8);
    int size = std::max(px(36), (int)((int64_t)track * list_height() / (limit + list_height())));
    top = list_top() + px(4) + (int)((int64_t)(track - size) * scroll_y / limit);
    bottom = top + size;
    return true;
}

static void draw_side() {
    int right = side_width();
    if (!right) return;
    fill(0, top_height(), right, height, colors->side);
    int y = top_height() + px(8);
    for (size_t i = 0; i < places.size(); i++) {
        const Place &it = places[i];
        if (it.is_heading) {
            text(it.name, { px(20), y + px(4), right, y + px(30) }, small_font, colors->dim);
        } else {
            bool is_here = searched.empty() && it.path == folder;
            if (is_here || hot == PLACE && hot_index == (int)i)
                round_box(px(8), y, right - px(8), y + px(30), (float)px(6), is_here ? colors->picked : is_dark ? colors->hover : RGB(234, 237, 244));
            text(wstring(1, it.glyph), { px(16), y, px(40), y + px(30) }, glyphs, is_here ? colors->accent : colors->dim, DT_CENTER);
            text(it.name, { px(46), y, right - px(12), y + px(30) }, font, colors->text);
        }
        y += px(32);
    }
}

static void draw_status() {
    int top = height - status_height();
    fill(side_width(), top, width, height, colors->window);
    fill(side_width(), top, width, top + 1, colors->line);
    wstring left;
    if (is_busy && state.job.number != job_number) left = searched.empty() ? L"Reading..." : L"Searching " + leaf_of(folder) + L"...";
    else if (message.empty()) {
        left = grouped(state.shown) + (state.shown == 1 ? L" item" : L" items");
        if (state.shown != state.count) left += L" of " + grouped(state.count);
        if (!selection.empty()) {
            uint64_t bytes = 0;
            if (selection.size() <= 400) for (uint32_t row : selection) if (const Row *it = row_at(row)) bytes += it->is_folder() ? 0 : it->size;
            left += L"   |   " + grouped(selection.size()) + L" selected";
            if (bytes) left += L", " + size_text(bytes);
        } else if (state.bytes) left += L"   |   " + size_text(state.bytes);
    }
    text(left, { side_width() + px(18), top, width - px(300), height }, small_font, colors->dim);
    if (message.empty() && !is_busy) {
        wchar_t speed[96];
        swprintf_s(speed, state.job.reads ? L"Rattle core: read %.1f ms, view %.1f ms" : L"Rattle core: view %.1f ms", state.job.reads ? state.read_ms : state.view_ms, state.view_ms);
        text(speed, { width - px(300), top, width - px(18), height }, small_font, colors->dim, DT_RIGHT);
    }
}

static void paint() {
    PAINTSTRUCT it;
    HDC screen = BeginPaint(window, &it);
    if (pixels) {
        GdiFlush();
        fill(0, 0, width, top_height(), colors->window);
        draw_rows();
        fill(0, 0, width, top_height(), colors->window);
        draw_button(0, 0xe72b, !behind.empty(), BACK);
        draw_button(1, 0xe72a, !ahead.empty(), FORWARD);
        draw_button(2, 0xe74a, !parent_of(folder).empty(), UP);
        draw_button(3, 0xe72c, true, REFRESH);
        draw_field(address);
        draw_field(filter);
        draw_header();
        draw_status();
        draw_side();
        fill(0, top_height() - 1, width, top_height(), colors->line);
        int top, bottom;
        if (thumb(top, bottom)) round_box(width - px(11), top, width - px(4), bottom, px(7) / 2.f, is_dragging || hot == THUMB ? colors->dim : colors->line);
        GdiFlush();
        BitBlt(screen, 0, 0, width, height, back, 0, 0, SRCCOPY);
    }
    EndPaint(window, &it);
}

// ---- Layout ----

static void make_fonts() {
    for (HFONT *it : { &font, &bold, &small_font, &glyphs }) if (*it) DeleteObject(*it);
    auto make = [](int size, int weight, const wchar_t *face) {
        return CreateFont(-MulDiv(size, dpi, 960), 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, face);
    };
    font = make(130, 400, L"Segoe UI");
    bold = make(130, 600, L"Segoe UI");
    small_font = make(120, 400, L"Segoe UI");
    // Windows 11 has the newer set. Both have the same codes.
    HDC dc = GetDC(0);
    LOGFONT wanted = {};
    wcscpy_s(wanted.lfFaceName, L"Segoe Fluent Icons");
    wanted.lfCharSet = DEFAULT_CHARSET;
    bool has_fluent = false;
    EnumFontFamiliesEx(dc, &wanted, [](const LOGFONT *, const TEXTMETRIC *, DWORD, LPARAM found) { *(bool *)found = true; return 0; }, (LPARAM)&has_fluent, 0);
    ReleaseDC(0, dc);
    glyphs = make(150, 400, has_fluent ? L"Segoe Fluent Icons" : L"Segoe MDL2 Assets");
    icon_size = GetSystemMetricsForDpi(SM_CXSMICON, dpi);
    for (HWND it : { address, filter }) if (it) SendMessage(it, WM_SETFONT, (WPARAM)font, TRUE);
}

static void lay_out() {
    RECT box;
    GetClientRect(window, &box);
    width = box.right;
    height = box.bottom;
    if (!width || !height) return;
    if (!back) back = CreateCompatibleDC(0);
    BITMAPINFO about = { { sizeof(BITMAPINFOHEADER), width, -height, 1, 32, BI_RGB } };
    HBITMAP made = CreateDIBSection(back, &about, DIB_RGB_COLORS, (void **)&pixels, 0, 0);
    SelectObject(back, made);
    if (back_bitmap) DeleteObject(back_bitmap);
    back_bitmap = made;
    SetBkMode(back, TRANSPARENT);
    int find = std::min(px(240), width / 3), left = px(10) + 4 * px(38) + px(18), line = px(20), top = px(18);
    MoveWindow(address, left, top, std::max(px(40), width - left - find - px(46)), line, TRUE);
    MoveWindow(filter, width - find - px(6), top, find - px(16), line, TRUE);
    scroll_y = std::max(0, std::min(scroll_y, max_scroll()));
}

static void pick_colors() {
    DWORD is_light = 1, size = sizeof is_light;
    RegGetValue(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", L"AppsUseLightTheme", RRF_RT_REG_DWORD, 0, &is_light, &size);
    is_dark = !is_light;
    colors = is_dark ? &dark : &light;
    BOOL value = is_dark;
    DwmSetWindowAttribute(window, 20, &value, sizeof value);
    DwmSetWindowAttribute(window, 35, &colors->window, sizeof(COLORREF));
}

static void find_places() {
    places.clear();
    static const struct { const KNOWNFOLDERID *id; const wchar_t *name; wchar_t glyph; } known[] = {
        { &FOLDERID_Profile, L"Home", 0xe80f }, { &FOLDERID_Desktop, L"Desktop", 0xe7f4 }, { &FOLDERID_Documents, L"Documents", 0xe8a5 },
        { &FOLDERID_Downloads, L"Downloads", 0xe896 }, { &FOLDERID_Pictures, L"Pictures", 0xe8b9 }, { &FOLDERID_Music, L"Music", 0xe8d6 }, { &FOLDERID_Videos, L"Videos", 0xe8b2 } };
    for (auto &it : known) {
        PWSTR path;
        if (SUCCEEDED(SHGetKnownFolderPath(*it.id, 0, 0, &path))) places.push_back({ it.name, path, it.glyph, false });
        CoTaskMemFree(path);
    }
    places.push_back({ L"Drives", L"", 0, true });
    DWORD drives = GetLogicalDrives();
    for (int i = 0; i < 26; i++) {
        if (!(drives >> i & 1)) continue;
        wstring root = wstring(1, (wchar_t)(L'A' + i)) + L":\\";
        UINT kind = GetDriveType(root.c_str());
        places.push_back({ root.substr(0, 2) + (kind == DRIVE_REMOVABLE ? L"  Removable" : kind == DRIVE_REMOTE ? L"  Network" : kind == DRIVE_CDROM ? L"  Disc" : L"  Local disk"), root, 0xeda2, false });
    }
}

// ---- Input ----

static Hit hit_test(int x, int y, int &index) {
    index = -1;
    if (y < top_height()) {
        int i = (x - px(10)) / px(38);
        return x >= px(10) && i < 4 && y >= px(11) && y < px(45) ? (Hit)(BACK + i) : NOTHING;
    }
    if (x < side_width()) {
        index = (y - top_height() - px(8)) / px(32);
        return y >= top_height() + px(8) && index < (int)places.size() && !places[index].is_heading ? PLACE : NOTHING;
    }
    if (y < list_top()) {
        for (index = 0; index < 4; index++) if (x >= cell(index).left && x < cell(index).right) return COLUMN;
        return NOTHING;
    }
    if (y >= height - status_height()) return NOTHING;
    int top, bottom;
    if (x >= width - px(14) && thumb(top, bottom)) return y >= top && y < bottom ? THUMB : TRACK;
    index = (y - list_top() - px(4) + scroll_y) / row_height();
    return y >= list_top() + px(4) - scroll_y && index < (int)state.shown ? ROW : EMPTY;
}

static void scroll_to(int to) {
    to = std::max(0, std::min(to, max_scroll()));
    if (to != scroll_y) {
        scroll_y = to;
        repaint();
    }
}

static void find_typed() {
    Bytes request = { 'N' }, answer;
    uint32_t start = focus_row < 0 ? 0 : typed.size() == 1 ? focus_row + 1 : focus_row;
    request.insert(request.end(), (uint8_t *)&start, (uint8_t *)(&start + 1));
    narrow(request, typed);
    wstring error;
    if (!TryEnterCriticalSection(&core_lock)) return;
    bool is_good = ask(request, answer, error);
    LeaveCriticalSection(&core_lock);
    if (is_good && number_at(answer, 0) != ~0u) select_only(number_at(answer, 0));
}

static bool on_key(WPARAM key) {
    bool ctrl = GetKeyState(VK_CONTROL) < 0, shift = GetKeyState(VK_SHIFT) < 0;
    int page = std::max(1, list_height() / row_height() - 1), last = (int)state.shown - 1, to = -1;
    switch (key) {
    case VK_DOWN: to = focus_row + 1; break;
    case VK_UP: to = focus_row < 0 ? 0 : focus_row - 1; break;
    case VK_NEXT: to = focus_row + page; break;
    case VK_PRIOR: to = focus_row - page; break;
    case VK_HOME: to = 0; break;
    case VK_END: to = last; break;
    case VK_RETURN: if (focus_row >= 0) open_row(focus_row); return true;
    case VK_BACK: go_up(); return true;
    case VK_F2: command("rename"); return true;
    case VK_F5: refresh(); return true;
    case VK_DELETE: command("delete"); return true;
    case VK_ESCAPE:
        if (!searched.empty() || GetWindowTextLength(filter)) show_folder(folder, L"");
        else select_only(-1);
        return true;
    case 'A':
        if (ctrl) {
            for (uint32_t i = 0; i < state.shown; i++) selection.insert(selection.end(), i);
            repaint();
        }
        return ctrl;
    case 'C': if (ctrl) command("copy"); return ctrl;
    case 'X': if (ctrl) command("cut"); return ctrl;
    case 'V': if (ctrl) command("paste", true); return ctrl;
    case 'N': if (ctrl && shift) new_folder(); return ctrl;
    default: return false;
    }
    if (last < 0) return true;
    to = std::max(0, std::min(to, last));
    if (shift) select_range(to);
    else select_only(to);
    return true;
}

// The keys that work wherever the caret is.
static bool on_shortcut(const MSG &it) {
    bool ctrl = GetKeyState(VK_CONTROL) < 0;
    if (it.message == WM_SYSKEYDOWN) {
        if (it.wParam == VK_LEFT) return travel(behind, ahead), true;
        if (it.wParam == VK_RIGHT) return travel(ahead, behind), true;
        if (it.wParam == VK_UP) return go_up(), true;
        return false;
    }
    if (it.message != WM_KEYDOWN) return false;
    if (ctrl && (it.wParam == 'F' || it.wParam == 'E')) return SetFocus(filter), SendMessage(filter, EM_SETSEL, 0, -1), true;
    if (ctrl && it.wParam == 'L') return SetFocus(address), SendMessage(address, EM_SETSEL, 0, -1), true;
    return false;
}

static LRESULT CALLBACK on_edit(HWND edit, UINT kind, WPARAM w, LPARAM l) {
    if (kind == WM_CHAR && (w == L'\r' || w == 27 || w == 127)) return 0;
    if (kind == WM_KEYDOWN) {
        if (w == VK_ESCAPE) {
            SetFocus(window);
            if (edit == filter) show_folder(folder, L"");
            else SetWindowText(address, folder.c_str());
            return 0;
        }
        if (w == VK_DOWN && edit == filter) {
            SetFocus(window);
            select_only(0);
            return 0;
        }
        if (w == VK_RETURN) {
            wstring it(GetWindowTextLength(edit) + 1, 0);
            GetWindowText(edit, &it[0], (int)it.size());
            it.pop_back();
            if (edit == address) {
                wchar_t full[4096];
                if (it.size() > 1 && it.front() == L'"' && it.back() == L'"') it = it.substr(1, it.size() - 2);
                if (ExpandEnvironmentStrings(it.c_str(), full, 4096)) it = full;
                for (auto &c : it) if (c == L'/') c = L'\\';
                SetFocus(window);
                go(it);
            } else if (!it.empty()) {
                searched = it;
                selection.clear();
                focus_row = anchor_row = -1;
                scroll_y = 0;
                send_job(true);
                repaint();
            }
            return 0;
        }
    }
    if (kind == WM_SETFOCUS || kind == WM_KILLFOCUS) repaint();
    return CallWindowProc(edit_proc, edit, kind, w, l);
}

static void on_done(Done *done) {
    // Only the newest answer matters.
    if (done->job.number == job_number) {
        bool is_new = done->job.reads;
        uint32_t count = state.count, folders = state.folders;
        uint64_t bytes = state.bytes;
        state = *done;
        if (!is_new) state.count = count, state.folders = folders, state.bytes = bytes;
        message = done->error;
        if (!message.empty()) state.shown = 0;
        is_busy = false;
        epoch++;
        selection.clear();
        focus_row = anchor_row = -1;
        if (!select_after.empty()) {
            for (uint32_t i = 0; i < state.shown; i++) {
                const Row *it = row_at(i);
                if (it && it->name == select_after) {
                    select_only(i);
                    break;
                }
            }
            select_after.clear();
        }
        scroll_y = std::max(0, std::min(scroll_y, max_scroll()));
        repaint();
        UpdateWindow(window);
    } else if (done->job.reads) {
        // A newer job only changed the view, so keep what this one read.
        state.count = done->count, state.folders = done->folders, state.bytes = done->bytes;
        message = done->error;
    }
    delete done;
}

static LRESULT CALLBACK on_message(HWND it, UINT kind, WPARAM w, LPARAM l) {
    int x = GET_X_LPARAM(l), y = GET_Y_LPARAM(l), index;
    if (menu_open && (kind == WM_INITMENUPOPUP || kind == WM_DRAWITEM || kind == WM_MEASUREITEM)) {
        menu_open->HandleMenuMsg(kind, w, l);
        return 0;
    }
    switch (kind) {
    case WM_PAINT: paint(); return 0;
    case WM_ERASEBKGND: return 1;
    case WM_SIZE:
        lay_out();
        repaint();
        return 0;
    case WM_GETMINMAXINFO: ((MINMAXINFO *)l)->ptMinTrackSize = { px(460), px(320) }; return 0;
    case WM_DPICHANGED: {
        dpi = HIWORD(w);
        make_fonts();
        kinds.clear();
        asked_kinds.clear();
        RECT *box = (RECT *)l;
        SetWindowPos(it, 0, box->left, box->top, box->right - box->left, box->bottom - box->top, SWP_NOZORDER);
        return 0;
    }
    case WM_SETTINGCHANGE:
        pick_colors();
        repaint();
        return 0;
    case WM_CTLCOLOREDIT: {
        static HBRUSH brush;
        if (brush) DeleteObject(brush);
        brush = CreateSolidBrush(colors->field);
        SetTextColor((HDC)w, colors->text);
        SetBkColor((HDC)w, colors->field);
        return (LRESULT)brush;
    }
    case WM_COMMAND:
        if (LOWORD(w) == ID_FILTER && HIWORD(w) == EN_CHANGE && !GetWindowLongPtr(filter, GWLP_USERDATA)) {
            // Leaving a search needs the folder again.
            bool was_search = !searched.empty();
            searched.clear();
            scroll_y = 0;
            send_job(was_search);
        }
        return 0;
    case WM_DONE: on_done((Done *)l); return 0;
    case WM_ICON:
        kinds[*(wstring *)w] = *(Kind *)l;
        delete (wstring *)w;
        delete (Kind *)l;
        repaint();
        return 0;
    case WM_CHANGED: SetTimer(it, TIMER_REFRESH, 250, 0); return 0;
    case WM_DEVICECHANGE:
        find_places();
        repaint();
        return 0;
    case WM_TIMER:
        KillTimer(it, w);
        if (w == TIMER_TYPED) typed.clear();
        else if (searched.empty()) refresh();
        return 0;
    case WM_MOUSEWHEEL: {
        UINT lines = 3;
        SystemParametersInfo(SPI_GETWHEELSCROLLLINES, 0, &lines, 0);
        scroll_to(scroll_y - GET_WHEEL_DELTA_WPARAM(w) * (int)std::min(lines, 20u) * row_height() / WHEEL_DELTA);
        return 0;
    }
    case WM_MOUSEMOVE: {
        if (is_dragging) {
            int top, bottom;
            thumb(top, bottom);
            int room = list_height() - px(8) - (bottom - top);
            if (room > 0) scroll_to(drag_scroll + (int)((int64_t)(y - drag_from) * max_scroll() / room));
            return 0;
        }
        Hit now_hot = hit_test(x, y, index);
        if (now_hot != hot || index != hot_index) {
            hot = now_hot;
            hot_index = index;
            repaint();
        }
        if (!is_tracked) {
            TRACKMOUSEEVENT track = { sizeof track, TME_LEAVE, it, 0 };
            is_tracked = TrackMouseEvent(&track) != 0;
        }
        return 0;
    }
    case WM_MOUSELEAVE:
        is_tracked = false;
        hot = NOTHING;
        repaint();
        return 0;
    case WM_LBUTTONDOWN: {
        SetFocus(it);
        Hit hit = hit_test(x, y, index);
        bool ctrl = (w & MK_CONTROL) != 0, shift = (w & MK_SHIFT) != 0;
        if (hit == BACK) travel(behind, ahead);
        else if (hit == FORWARD) travel(ahead, behind);
        else if (hit == UP) go_up();
        else if (hit == REFRESH) refresh();
        else if (hit == PLACE) go(places[index].path);
        else if (hit == COLUMN) {
            descending = column == index ? !descending : index == BY_SIZE || index == BY_DATE;
            column = index;
            send_job(false);
        } else if (hit == THUMB) {
            is_dragging = true;
            drag_from = y;
            drag_scroll = scroll_y;
            SetCapture(it);
        } else if (hit == TRACK) {
            int top, bottom;
            thumb(top, bottom);
            scroll_to(scroll_y + (y < top ? -list_height() : list_height()));
        } else if (hit == EMPTY) select_only(-1);
        else if (hit == ROW) {
            if (shift) select_range(index);
            else if (ctrl) {
                if (!selection.erase(index)) selection.insert(index);
                focus_row = anchor_row = index;
                repaint();
            } else select_only(index);
        }
        return 0;
    }
    case WM_LBUTTONUP:
        if (is_dragging) {
            is_dragging = false;
            ReleaseCapture();
            repaint();
        }
        return 0;
    case WM_LBUTTONDBLCLK:
        if (hit_test(x, y, index) == ROW) open_row(index);
        else SendMessage(it, WM_LBUTTONDOWN, w, l);
        return 0;
    case WM_RBUTTONUP: {
        Hit hit = hit_test(x, y, index);
        if (hit != ROW && hit != EMPTY) return 0;
        SetFocus(it);
        if (hit == EMPTY) select_only(-1);
        else if (!selection.count(index)) select_only(index);
        UpdateWindow(it);
        POINT at = { x, y };
        ClientToScreen(it, &at);
        show_menu(at.x, at.y);
        return 0;
    }
    case WM_CONTEXTMENU: {
        // From the menu key or Shift+F10. A right click has its own case above.
        if (l != -1) break;
        POINT at = { side_width() + px(60), list_top() + std::max(0, std::max(0, focus_row) * row_height() - scroll_y) + row_height() };
        ClientToScreen(it, &at);
        show_menu(at.x, at.y);
        return 0;
    }
    case WM_XBUTTONUP:
        if (HIWORD(w) == XBUTTON1) travel(behind, ahead);
        else travel(ahead, behind);
        return TRUE;
    case WM_KEYDOWN: return on_key(w) ? 0 : DefWindowProc(it, kind, w, l);
    case WM_CHAR:
        if (w >= 32 && w != 127 && GetKeyState(VK_CONTROL) >= 0) {
            typed += (wchar_t)w;
            SetTimer(it, TIMER_TYPED, 900, 0);
            find_typed();
        }
        return 0;
    case WM_DESTROY: PostQuitMessage(0); return 0;
    }
    return DefWindowProc(it, kind, w, l);
}

int WINAPI wWinMain(HINSTANCE self, HINSTANCE, PWSTR, int show) {
    OleInitialize(0);
    HRSRC core = FindResource(0, MAKEINTRESOURCE(1), RT_RCDATA);
    if (const char *problem = engine_start(LockResource(LoadResource(0, core)), SizeofResource(0, core))) {
        MessageBoxA(0, problem, "Rattle Explorer can't start its core", MB_ICONERROR);
        return 1;
    }
    for (CRITICAL_SECTION *it : { &core_lock, &job_lock, &icon_lock }) InitializeCriticalSection(it);
    job_ready = CreateEvent(0, FALSE, FALSE, 0);
    icon_ready = CreateEvent(0, FALSE, FALSE, 0);

    WNDCLASSEX about = { sizeof about, CS_DBLCLKS, on_message, 0, 0, self, LoadIcon(self, MAKEINTRESOURCE(1)), LoadCursor(0, IDC_ARROW), 0, 0, L"RattleExplorer" };
    RegisterClassEx(&about);
    dpi = GetDpiForSystem();
    window = CreateWindowEx(0, L"RattleExplorer", L"Rattle Explorer", WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, CW_USEDEFAULT, CW_USEDEFAULT, px(1040), px(680), 0, 0, self, 0);
    dpi = GetDpiForWindow(window);
    address = CreateWindow(L"EDIT", L"", WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL, 0, 0, 10, 10, window, (HMENU)ID_ADDRESS, self, 0);
    filter = CreateWindow(L"EDIT", L"", WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL, 0, 0, 10, 10, window, (HMENU)ID_FILTER, self, 0);
    SendMessage(filter, EM_SETCUEBANNER, TRUE, (LPARAM)L"Filter, or Enter to search");
    edit_proc = (WNDPROC)SetWindowLongPtr(address, GWLP_WNDPROC, (LONG_PTR)on_edit);
    SetWindowLongPtr(filter, GWLP_WNDPROC, (LONG_PTR)on_edit);
    make_fonts();
    pick_colors();
    find_places();
    lay_out();
    CloseHandle(CreateThread(0, 0, core_thread, 0, 0, 0));
    CloseHandle(CreateThread(0, 0, icon_thread, 0, 0, 0));

    int count;
    LPWSTR *words = CommandLineToArgvW(GetCommandLine(), &count);
    wchar_t start[4096];
    if (count > 1 && GetFullPathName(words[1], 4096, start, 0)) go(start);
    else go(places[0].path);
    ShowWindow(window, show);
    SetFocus(window);

    MSG it;
    while (GetMessage(&it, 0, 0, 0) > 0) {
        if (on_shortcut(it)) continue;
        TranslateMessage(&it);
        DispatchMessage(&it);
    }
    // The threads end with the process.
    ExitProcess(0);
}
