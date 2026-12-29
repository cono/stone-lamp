/* Turns the raw button level into short and long presses. */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define BUTTON_DEBOUNCE_MS 30 /* a contact bounces for a few ms, ignore that */
#define BUTTON_LONG_MS 800

enum button_event {
	BUTTON_NONE,
	BUTTON_SHORT, /* reported on release */
	BUTTON_LONG,  /* reported while still held, so the lamp answers at once */
};

struct button {
	bool raw, pressed, long_done;
	int64_t raw_since, pressed_since;
};

/* Call when the level changes and again after `*next_ms`, unless that is -1. */
enum button_event button_update(struct button *b, bool down, int64_t now_ms, int32_t *next_ms);
