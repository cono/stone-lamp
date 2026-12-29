#include "button.h"

enum button_event button_update(struct button *b, bool down, int64_t now, int32_t *next_ms)
{
	enum button_event event = BUTTON_NONE;

	*next_ms = -1;
	if (down != b->raw) {
		b->raw = down;
		b->raw_since = now;
	}
	if (b->raw != b->pressed) {
		int64_t stable = now - b->raw_since;

		if (stable < BUTTON_DEBOUNCE_MS) {
			*next_ms = BUTTON_DEBOUNCE_MS - stable;
		} else {
			b->pressed = b->raw;
			if (b->pressed) {
				b->pressed_since = b->raw_since;
				b->long_done = false;
			} else if (!b->long_done) {
				event = BUTTON_SHORT;
			}
		}
	}
	if (b->pressed && b->raw && !b->long_done) {
		int64_t held = now - b->pressed_since;

		if (held >= BUTTON_LONG_MS) {
			b->long_done = true;
			event = BUTTON_LONG;
		} else {
			*next_ms = BUTTON_LONG_MS - held;
		}
	}
	return event;
}
