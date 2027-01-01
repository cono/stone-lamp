/* What the lamp is doing, and what the button, the phone and the program change. */
#pragma once

enum mode {
	MODE_OFF, /* the first three are the State byte */
	MODE_PROGRAM,
	MODE_WITCH,
	MODE_LEARN, /* waits for a new phone to pair */
};

enum event {
	EVENT_SHORT, /* button presses */
	EVENT_LONG,
	EVENT_PAIRED,
	EVENT_LEARN_TIMEOUT,
	EVENT_PROGRAM_ENDED,
	EVENT_NEW_PROGRAM,
};

/* What to do besides changing the mode. */
enum action {
	ACTION_NONE,
	ACTION_FORGET_PHONES,
	ACTION_SHOW_PAIRED,
};

struct change {
	enum mode mode;
	enum action action;
};

struct change mode_next(enum mode mode, enum event event);
