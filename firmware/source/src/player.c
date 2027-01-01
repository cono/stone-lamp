/* Follows Player in playground/lamp.js. Plain C, no Zephyr. */
#include "player.h"

#include <string.h>

#define FADE_TICK_MS 20 /* how often the colour changes during a fade */

void player_start(struct player *p, const uint8_t *bytes, size_t len, random_fn random)
{
	*p = (struct player){0}; /* from black */
	program_start(&p->run, bytes, len, random);
	p->ended = !program_step(&p->run, 0, &p->now);
}

/* Goes on to the step that is running at `t_ms`. */
static void advance(struct player *p, uint64_t t_ms)
{
	while (!p->ended && t_ms >= p->start_ms + p->now.fade_ms + p->now.hold_ms) {
		p->start_ms += p->now.fade_ms + p->now.hold_ms;
		memcpy(p->from, p->now.color, sizeof(p->from));
		p->ended = !program_step(&p->run, p->start_ms, &p->now);
	}
}

bool player_color(struct player *p, uint64_t t_ms, float color[3], uint32_t *next_ms)
{
	advance(p, t_ms);
	if (p->ended) {
		memset(color, 0, 3 * sizeof(color[0]));
		return false;
	}

	uint32_t since = (uint32_t)(t_ms - p->start_ms);
	uint32_t fade = p->now.fade_ms;

	if (since < fade) {
		float part = (float)since / (float)fade;
		uint32_t left = fade - since;

		for (int i = 0; i < 3; i++) {
			color[i] = p->from[i] + (p->now.color[i] - p->from[i]) * part;
		}
		*next_ms = left < FADE_TICK_MS ? left : FADE_TICK_MS;
	} else {
		memcpy(color, p->now.color, sizeof(p->now.color));
		*next_ms = fade + p->now.hold_ms - since;
	}
	return true;
}
