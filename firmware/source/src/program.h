/* A colour program: a list of steps, how to read it from text and how to play it. */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define PROGRAM_MAX_STEPS 32

struct rgb {
	uint8_t r, g, b;
};

struct step {
	struct rgb color;
	uint8_t reserved;
	uint32_t hold_ms; /* stay on this colour */
	uint32_t fade_ms; /* then change gradually to the next one */
};

struct program {
	uint16_t count;
	uint16_t repeats; /* 0 = forever */
	struct step steps[PROGRAM_MAX_STEPS];
};

/* Bytes in use, so a short program takes little room in flash. */
size_t program_size(const struct program *p);

/* True if the first `len` bytes hold a complete program that can be played. */
bool program_valid(const struct program *p, size_t len);

/* Reads for example "blue 3, red 2 fade 1, #ff8000 5 x10".
 * Returns NULL when it is fine, otherwise a message for the person.
 */
const char *program_parse(const char *text, struct program *out);

/* The colour at `t_ms` after the start. `*next_ms` is how long the caller may
 * sleep before it has to ask again. Returns false when the program has ended.
 */
bool program_color(const struct program *p, uint64_t t_ms, struct rgb *out, uint32_t *next_ms);

/* The colour wheel, 0 to 1535. */
struct rgb rainbow(uint32_t position);
