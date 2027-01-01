/* A lamp program in bytes: checking it once, then running it step by step.
 * The byte format is in playground/README.md, and playground/lamp.js is the reference.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define PROGRAM_MAX_BYTES 512
#define PROGRAM_MAX_VARS  4
#define PROGRAM_MAX_STACK 16
#define PROGRAM_MAX_STEPS 32
#define STEP_MIN_MS       20

/* Fade from the colour before to this one, then stay on it. */
struct step {
	float color[3]; /* red, green, blue, 0 to 1 */
	uint32_t fade_ms, hold_ms;
};

typedef float (*random_fn)(void); /* 0 to 1 */

struct program_run {
	const uint8_t *bytes;
	size_t len;
	random_fn random;
	float vars[PROGRAM_MAX_VARS];
	uint32_t played; /* steps taken, for the list of colour steps */
};

/* True if the bytes are a program that can be run. Safe to call with any bytes. */
bool program_check(const uint8_t *bytes, size_t len);

/* Only for bytes that program_check accepted. They must stay while the program runs. */
void program_start(struct program_run *r, const uint8_t *bytes, size_t len, random_fn random);

/* The next step, `t_ms` after the start. Returns false when the program has ended. */
bool program_step(struct program_run *r, uint64_t t_ms, struct step *out);
