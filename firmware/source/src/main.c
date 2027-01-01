/* Stone lamp, breadboard test.
 *
 * One loop does everything: it sleeps until the button moves, the phone writes
 * something or the colour has to change. While it sleeps, so does the chip.
 *
 * Everything in this file belongs to the loop, except `wake`.
 */
#include <string.h>

#include <zephyr/drivers/gpio.h>
#include <zephyr/kernel.h>
#include <zephyr/random/random.h>

#include "button.h"
#include "effects.h"
#include "led.h"
#include "modes.h"
#include "player.h"
#include "program.h"
#include "radio.h"
#include "store.h"

#define LEARN_MS (60 * 1000) /* how long learning mode waits for a phone */

/* blue 3, red 2, yellow 5 */
static const uint8_t default_program[] = {
	0x01, 0x00, 0x00,                                     /* colour steps, forever */
	0x00, 0x00, 0xff, 0xe8, 0x03, 0x00, 0xb8, 0x0b, 0x00, /* fade 1000 ms, hold 3000 ms */
	0xff, 0x00, 0x00, 0xe8, 0x03, 0x00, 0xd0, 0x07, 0x00, /* 1000, 2000 */
	0xff, 0xbe, 0x00, 0xe8, 0x03, 0x00, 0x88, 0x13, 0x00, /* 1000, 5000 */
};

static K_SEM_DEFINE(wake, 0, 1);

/* ---------- Mode and program ---------- */

static enum mode mode = MODE_OFF;
static int64_t mode_since;

static uint8_t program[PROGRAM_MAX_BYTES]; /* the player runs from these bytes */
static size_t program_len;
static struct player player;

static bool saved;     /* flash holds this same program */
static bool want_save;

/* A short light shown over the mode: red blinks or green pulses. */
static bool signal_on;
static enum effect signal_effect;
static int64_t signal_since;

/* From 0 up to but not including 1. The chip's own random numbers are slow to
 * make, so they only start this small generator (xorshift).
 */
static float next_random(void)
{
	static uint32_t x;

	if (x == 0) { /* not started yet; afterwards it never becomes 0 */
		x = sys_rand32_get();
		if (x == 0) {
			x = 1; /* 0 would give only zeros */
		}
	}
	x ^= x << 13;
	x ^= x >> 17;
	x ^= x << 5;
	return (x >> 8) / 16777216.0f; /* 24 bits fit a float exactly */
}

/* Also starts the mode from its beginning if the lamp is already in it. */
static void set_mode(enum mode new_mode)
{
	mode = new_mode;
	mode_since = k_uptime_get();
	if (mode == MODE_PROGRAM) {
		player_start(&player, program, program_len, next_random);
	}
}

static void start_signal(enum effect effect)
{
	signal_on = true;
	signal_effect = effect;
	signal_since = k_uptime_get();
}

static void end_signal(void)
{
	if (signal_on) {
		signal_on = false;
		if (mode == MODE_LEARN) {
			set_mode(MODE_LEARN); /* its light and its 60 s start again */
		}
	}
}

static void handle_event(enum event event)
{
	struct change next = mode_next(mode, event);

	if (next.mode != mode || (event == EVENT_NEW_PROGRAM && mode == MODE_PROGRAM)) {
		set_mode(next.mode);
	}
	switch (next.action) {
	case ACTION_NONE:
		break;
	case ACTION_FORGET_PHONES:
		if (radio_forget_phones() == 0) {
			start_signal(EFFECT_FORGOTTEN); /* learning starts again after it */
		}
		break;
	case ACTION_SHOW_PAIRED:
		start_signal(EFFECT_PAIRED);
		break;
	}
}

static void handle_button(enum button_event event)
{
	if (event != BUTTON_NONE) {
		end_signal();
		handle_event(event == BUTTON_LONG ? EVENT_LONG : EVENT_SHORT);
	}
}

static void handle_phone(void)
{
	static uint8_t received[PROGRAM_MAX_BYTES];
	size_t len = radio_take_program(received, sizeof(received));
	uint8_t state;

	if (radio_take_paired()) {
		handle_event(EVENT_PAIRED); /* first: the new phone may have written already */
	}
	if (len > 0) {
		if (len != program_len || memcmp(received, program, len) != 0) {
			memcpy(program, received, len);
			program_len = len;
			saved = false;
		}
		want_save = !saved;
		end_signal();
		handle_event(EVENT_NEW_PROGRAM); /* the player starts again, or is not running */
	}
	if (radio_take_state(&state)) {
		end_signal();
		if (mode != MODE_LEARN && mode != (enum mode)state) {
			set_mode((enum mode)state);
		}
	}
}

/* ---------- Light ---------- */

/* Finds the right colour. Returns ms until the next change, -1 = none. */
static int32_t find_color(float color[3])
{
	uint32_t next;

	if (signal_on) {
		if (effect_color(signal_effect, k_uptime_get() - signal_since, color, &next)) {
			return next;
		}
		end_signal();
	}
	if (mode == MODE_LEARN && k_uptime_get() - mode_since >= LEARN_MS) {
		handle_event(EVENT_LEARN_TIMEOUT);
	}
	if (mode == MODE_PROGRAM) {
		if (player_color(&player, k_uptime_get() - mode_since, color, &next)) {
			return next;
		}
		handle_event(EVENT_PROGRAM_ENDED); /* played the requested number of times */
	}
	if (mode == MODE_WITCH || mode == MODE_LEARN) {
		effect_color(mode == MODE_WITCH ? EFFECT_WITCH : EFFECT_LEARN,
			     k_uptime_get() - mode_since, color, &next);
		return next;
	}
	memset(color, 0, 3 * sizeof(color[0]));
	return -1;
}

static int32_t show_light(void)
{
	static float shown[3];
	float color[3];
	int32_t wait = find_color(color);

	if (memcmp(color, shown, sizeof(shown)) != 0) {
		led_set(color);
		memcpy(shown, color, sizeof(shown));
	}
	return wait;
}

/* ---------- Start ---------- */

static const struct gpio_dt_spec button_pin = GPIO_DT_SPEC_GET(DT_NODELABEL(button), gpios);
static struct gpio_callback button_callback;

static void button_changed(const struct device *port, struct gpio_callback *cb, uint32_t pins)
{
	k_sem_give(&wake);
}

static void phone_wrote(void)
{
	k_sem_give(&wake);
}

static const struct radio_callbacks radio_callbacks = {.wake = phone_wrote};

static int32_t sooner(int32_t a, int32_t b)
{
	return a < 0 ? b : b < 0 ? a : MIN(a, b);
}

int main(void)
{
	static struct button button;

	if (led_init() != 0) {
		return 0;
	}

	/* Red, green, blue at power-up: shows that the wiring is right. */
	led_set((const float[3]){1, 0, 0});
	k_msleep(500);
	led_set((const float[3]){0, 1, 0});
	k_msleep(500);
	led_set((const float[3]){0, 0, 1});
	k_msleep(500);
	led_set((const float[3]){0, 0, 0});

	program_len = store_load(program, sizeof(program));
	saved = program_len > 0;
	if (!saved) {
		memcpy(program, default_program, sizeof(default_program));
		program_len = sizeof(default_program);
	}

	gpio_pin_configure_dt(&button_pin, GPIO_INPUT);
	gpio_init_callback(&button_callback, button_changed, BIT(button_pin.pin));
	gpio_add_callback(button_pin.port, &button_callback);
	gpio_pin_interrupt_configure_dt(&button_pin, GPIO_INT_EDGE_BOTH);

	radio_set_program(program, program_len);
	radio_init(&radio_callbacks); /* without Bluetooth the button still works */

	while (true) {
		int32_t wait, button_wait;

		handle_button(button_update(&button, gpio_pin_get_dt(&button_pin) > 0,
					    k_uptime_get(), &button_wait));
		handle_phone();
		wait = sooner(show_light(), button_wait);
		radio_set_mode(mode);

		if (want_save) {
			/* Last, because it is slow: the new program already plays. */
			want_save = false;
			saved = store_save(program, program_len) == 0;
			continue; /* time has passed, so look again before sleeping */
		}
		k_sem_take(&wake, wait < 0 ? K_FOREVER : K_MSEC(wait));
	}
}
