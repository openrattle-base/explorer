/* Runs the Rattle core inside this process, and passes it requests. */
#pragma once
#include <stddef.h>
#include <stdint.h>

/* Loads the core. Returns 0, or a message. The bytes are the Linux executable that Rattle built. */
const char *engine_start(const void *elf, size_t size);

/* Sends a request and waits for the answer, which stays valid until the next call. Returns 0, or a
   message if the core stopped. Call it from one thread at a time. */
const char *engine_call(const void *request, uint32_t size, const uint8_t **answer, uint32_t *answer_size);

/* Makes a running search end early. Any thread may set it. */
extern volatile long engine_cancel;

/* What the loader did, for tests. */
typedef struct { uint32_t sites, system_calls, folders, blocks; uint64_t mapped; } engine_counts;
extern engine_counts engine_stats;
