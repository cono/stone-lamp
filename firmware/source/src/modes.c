/* The button and mode table. Plain C, no Zephyr. */
#include "modes.h"

struct change mode_next(enum mode mode, enum event event)
{
	struct change next = {mode, ACTION_NONE}; /* most events change nothing */

	switch (event) {
	case EVENT_SHORT:
		next.mode = mode == MODE_OFF ? MODE_PROGRAM : MODE_OFF;
		break;
	case EVENT_LONG:
		if (mode == MODE_OFF) {
			next.mode = MODE_LEARN;
		} else if (mode == MODE_PROGRAM) {
			next.mode = MODE_WITCH;
		} else if (mode == MODE_WITCH) {
			next.mode = MODE_PROGRAM;
		} else {
			next.action = ACTION_FORGET_PHONES;
		}
		break;
	case EVENT_PAIRED:
		if (mode == MODE_LEARN) {
			next.mode = MODE_OFF;
			next.action = ACTION_SHOW_PAIRED;
		}
		break;
	case EVENT_LEARN_TIMEOUT:
		if (mode == MODE_LEARN) {
			next.mode = MODE_OFF;
		}
		break;
	case EVENT_PROGRAM_ENDED:
		if (mode == MODE_PROGRAM) {
			next.mode = MODE_OFF;
		}
		break;
	case EVENT_NEW_PROGRAM:
		if (mode != MODE_LEARN) {
			next.mode = MODE_PROGRAM;
		}
		break;
	}
	return next;
}
