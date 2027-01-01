/* Runs the lamp's logic on this computer, so test.js can compare it with the playground.
 * Reads one program per line, in hex, from stdin.
 *   host check     answers "ok" or "bad" for each program
 *   host steps N   prints up to N steps of each program, then "end"
 */
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "program.h"

static uint32_t seed;

/* The same numbers as in test.js, each fits a float exactly. */
static float next_random(void)
{
	seed = seed * 1664525u + 1013904223u;
	return (seed >> 8) / 16777216.0f;
}

static void do_check(const uint8_t *bytes, size_t len, long count)
{
	(void)count;
	puts(program_check(bytes, len) ? "ok" : "bad");
}

static void do_steps(const uint8_t *bytes, size_t len, long count)
{
	struct program_run run;
	struct step step;
	uint64_t t_ms = 0;

	if (!program_check(bytes, len)) {
		puts("bad");
		return;
	}
	seed = 1;
	program_start(&run, bytes, len, next_random);
	for (long i = 0; i < count && program_step(&run, t_ms, &step); i++) {
		printf("%.6f %.6f %.6f %" PRIu32 " %" PRIu32 "\n", step.color[0], step.color[1],
		       step.color[2], step.fade_ms, step.hold_ms);
		t_ms += step.fade_ms + step.hold_ms;
	}
	puts("end");
}

/* Turns a line of hex into exactly as many bytes, so reading past them is caught. */
static uint8_t *from_hex(const char *line, size_t *len)
{
	*len = strcspn(line, "\n") / 2;

	uint8_t *bytes = malloc(*len);

	if (bytes == NULL && *len != 0) {
		exit(1);
	}
	for (size_t i = 0; i < *len; i++) {
		unsigned int value;

		if (sscanf(line + 2 * i, "%2x", &value) != 1) {
			exit(1);
		}
		bytes[i] = value;
	}
	return bytes;
}

int main(int argc, char **argv)
{
	static const struct {
		const char *name;
		void (*run)(const uint8_t *bytes, size_t len, long count);
	} modes[] = {
		{"check", do_check},
		{"steps", do_steps},
	};
	char line[4096];
	long count = argc > 2 ? strtol(argv[2], NULL, 10) : 0;

	for (size_t m = 0; argc > 1 && m < sizeof(modes) / sizeof(modes[0]); m++) {
		if (strcmp(argv[1], modes[m].name) != 0) {
			continue;
		}
		while (fgets(line, sizeof(line), stdin) != NULL) {
			size_t len;
			uint8_t *bytes = from_hex(line, &len);

			modes[m].run(bytes, len, count);
			free(bytes);
		}
		return 0;
	}
	fprintf(stderr, "usage: host check | host steps N\n");
	return 2;
}
