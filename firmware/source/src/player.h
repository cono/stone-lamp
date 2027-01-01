/* Plays a lamp program of either kind: which colour to show at a given moment.
 * Player in playground/lamp.js is the reference.
 */
#pragma once

#include "program.h"

struct player {
	struct program_run run;
	float from[3];     /* the colour the step fades from */
	struct step now;
	uint64_t start_ms; /* when this step started */
	bool ended;
};

/* Only for bytes that program_check accepted. They must stay while the program plays. */
void player_start(struct player *p, const uint8_t *bytes, size_t len, random_fn random);

/* The colour `t_ms` after the start. Time may only move forward.
 * *next_ms is when to ask again: 20 or less during a fade, the rest of the hold during a hold.
 * Returns false when the program has ended: the colour is then black and *next_ms is not set.
 */
bool player_color(struct player *p, uint64_t t_ms, float color[3], uint32_t *next_ms);
