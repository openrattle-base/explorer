/* The Rattle core on a command line, for tests: it passes messages between the core and standard input
   and output, as they are. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "engine.h"

static void *read_file(const char *path, size_t *size) {
    FILE *f = fopen(path, "rb");
    if (!f) return 0;
    fseek(f, 0, SEEK_END);
    *size = ftell(f);
    rewind(f);
    void *bytes = malloc(*size);
    if (fread(bytes, 1, *size, f) != *size) return 0;
    fclose(f);
    return bytes;
}

int main(int argc, char **argv) {
    size_t size;
    LARGE_INTEGER hz, a, b;
    if (argc < 2) return fprintf(stderr, "usage: rxcli CORE [--about]\n"), 2;
    void *core = read_file(argv[1], &size);
    if (!core) return fprintf(stderr, "can't read %s\n", argv[1]), 1;
    QueryPerformanceFrequency(&hz);
    QueryPerformanceCounter(&a);
    const char *error = engine_start(core, size);
    QueryPerformanceCounter(&b);
    if (error) return fprintf(stderr, "%s\n", error), 1;
    if (argc > 2) {
        printf("{\"sites\": %u, \"system_calls\": %u, \"mapped\": %llu, \"start_us\": %.1f}\n", engine_stats.sites,
               engine_stats.system_calls, engine_stats.mapped, (b.QuadPart - a.QuadPart) * 1e6 / hz.QuadPart);
        return 0;
    }
    _setmode(0, _O_BINARY);
    _setmode(1, _O_BINARY);
    uint32_t length;
    static uint8_t request[1 << 20];
    while (fread(&length, 4, 1, stdin) == 1 && length <= sizeof request && fread(request, 1, length, stdin) == length) {
        const uint8_t *answer;
        uint32_t answer_size;
        if ((error = engine_call(request, length, &answer, &answer_size)) != 0) return fprintf(stderr, "%s\n", error), 1;
        fwrite(&answer_size, 4, 1, stdout);
        fwrite(answer, 1, answer_size, stdout);
        fflush(stdout);
    }
    return 0;
}
