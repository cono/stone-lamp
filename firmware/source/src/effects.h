/* The lights the lamp makes itself: Witch mode and the signals about phones. */
#pragma once

#include <stdbool.h>
#include <stdint.h>

enum effect {
	EFFECT_WITCH,     /* a rainbow, until the hand sensor is connected */
	EFFECT_LEARN,     /* breathes blue */
	EFFECT_FORGOTTEN, /* two red blinks: all phones are forgotten */
	EFFECT_PAIRED,    /* two green swells: a new phone is paired */
};

/* The colour `t_ms` after the effect started, as in player_color.
 * *next_ms is when to ask again: 20 or less while the colour moves, else the time to the next blink.
 * False when a one-time effect has ended: the colour is then black and *next_ms is not set.
 */
bool effect_color(enum effect e, uint64_t t_ms, float color[3], uint32_t *next_ms);
