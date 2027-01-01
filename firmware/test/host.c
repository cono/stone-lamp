/* Runs the lamp's logic on this computer, so test.js can compare it with the playground.
 * Reads one program per line, in hex, from stdin.
 *   host check     answers "ok" or "bad" for each program
 *   host steps N   prints up to N steps of each program, then "end"
 *   host play EVERY_MS COUNT START_MS
 *                  asks the player COUNT times, prints "r g b next_ms", "end" in front once ended
 */
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "player.h"
#include "program.h"

static uint32_t seed;

/* The same numbers as in test.js, each fits a float exactly. */
static float next_random(void)
{
	seed = seed * 1664525u + 1013904223u;
	return (seed >> 8) / 16777216.0f;
}

static void do_check(const uint8_t *bytes, size_t len, const long *args)
{
	(void)args;
	puts(program_check(bytes, len) ? "ok" : "bad");
}

static void do_steps(const uint8_t *bytes, size_t len, const long *args)
{
	long count = args[0];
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

static void do_play(const uint8_t *bytes, size_t len, const long *args)
{
	long every_ms = args[0], count = args[1], start_ms = args[2];
	struct player player;

	if (!program_check(bytes, len)) {
		puts("bad");
		return;
	}
	seed = 1;
	player_start(&player, bytes, len, next_random);
	player.start_ms = start_ms; /* so that a late start does not play all that time */
	for (long i = 0; i < count; i++) {
		float color[3] = {-1.0f, -1.0f, -1.0f}; /* shows if the player leaves them */
		uint32_t next_ms = 0;
		bool playing = player_color(&player, start_ms + i * every_ms, color, &next_ms);

		printf("%s%.6f %.6f %.6f %" PRIu32 "\n", playing ? "" : "end ", color[0], color[1],
		       color[2], next_ms);
	}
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
		void (*run)(const uint8_t *bytes, size_t len, const long *args);
	} modes[] = {
		{"check", do_check},
		{"steps", do_steps},
		{"play", do_play},
	};
	char line[4096];
	long args[3] = {0}; /* the numbers after the mode */

	for (int i = 2; i < argc && i < 5; i++) {
		args[i - 2] = strtol(argv[i], NULL, 10);
	}

	for (size_t m = 0; argc > 1 && m < sizeof(modes) / sizeof(modes[0]); m++) {
		if (strcmp(argv[1], modes[m].name) != 0) {
			continue;
		}
		while (fgets(line, sizeof(line), stdin) != NULL) {
			size_t len;
			uint8_t *bytes = from_hex(line, &len);

			modes[m].run(bytes, len, args);
			free(bytes);
		}
		return 0;
	}
	fprintf(stderr, "usage: host check | host steps N | host play EVERY_MS COUNT START_MS\n");
	return 2;
}
