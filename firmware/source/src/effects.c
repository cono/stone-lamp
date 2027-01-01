/* Plain C, no Zephyr. Times are cut down as integers first: a float loses
 * milliseconds after a few hours.
 */
#include "effects.h"

#include <math.h>
#include <string.h>

#define TICK_MS 20 /* how often a smooth effect changes */

#define WITCH_TURN_MS 4000 /* one turn of the rainbow */

#define BREATH_MS 4000
#define BREATH_LOW 0.05f
#define BREATH_HIGH 0.35f

#define BLINK_MS 200 /* on, then off as long */
#define BLINKS 2
#define BLINK_RED 0.6f

#define SWELL_MS 600
#define SWELLS 2
#define SWELL_GREEN 0.4f

/* From 0 up to 1 and back as `part` goes from 0 to 1. */
static float wave(float part)
{
	return 0.5f - 0.5f * cosf(6.2831853f * part);
}

/* Red, yellow, green, cyan, blue, purple and back to red, `part` from 0 to 1. */
static void rainbow(float part, float color[3])
{
	float at = part * 6.0f;
	int sixth = (int)at;
	float up = at - (float)sixth, down = 1.0f - up;
	const float sixths[6][3] = {
		{1.0f, up, 0.0f}, {down, 1.0f, 0.0f}, {0.0f, 1.0f, up},
		{0.0f, down, 1.0f}, {up, 0.0f, 1.0f}, {1.0f, 0.0f, down},
	};

	memcpy(color, sixths[sixth], sizeof(sixths[sixth]));
}

bool effect_color(enum effect e, uint64_t t_ms, float color[3], uint32_t *next_ms)
{
	memset(color, 0, 3 * sizeof(color[0]));

	switch (e) {
	case EFFECT_WITCH:
		rainbow((float)(uint32_t)(t_ms % WITCH_TURN_MS) / (float)WITCH_TURN_MS, color);
		*next_ms = TICK_MS;
		return true;
	case EFFECT_LEARN: {
		float part = (float)(uint32_t)(t_ms % BREATH_MS) / (float)BREATH_MS;

		color[2] = BREATH_LOW + (BREATH_HIGH - BREATH_LOW) * wave(part);
		*next_ms = TICK_MS;
		return true;
	}
	case EFFECT_FORGOTTEN:
		if (t_ms >= BLINKS * 2 * BLINK_MS) {
			return false;
		}
		if (t_ms / BLINK_MS % 2 == 0) {
			color[0] = BLINK_RED;
		}
		*next_ms = BLINK_MS - (uint32_t)(t_ms % BLINK_MS);
		return true;
	case EFFECT_PAIRED:
		if (t_ms >= SWELLS * SWELL_MS) {
			return false;
		}
		color[1] = SWELL_GREEN * wave((float)(uint32_t)(t_ms % SWELL_MS) / (float)SWELL_MS);
		*next_ms = TICK_MS;
		return true;
	}
	return false; /* not an effect */
}
