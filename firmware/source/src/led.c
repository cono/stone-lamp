#include "led.h"

#include <zephyr/drivers/pwm.h>
#include <zephyr/kernel.h>

#if DT_NODE_EXISTS(DT_NODELABEL(lamp_led))

static const struct pwm_dt_spec channels[] = {
	PWM_DT_SPEC_GET(DT_NODELABEL(red)),
	PWM_DT_SPEC_GET(DT_NODELABEL(green)),
	PWM_DT_SPEC_GET(DT_NODELABEL(blue)),
};

int led_init(void)
{
	for (size_t i = 0; i < ARRAY_SIZE(channels); i++) {
		if (!pwm_is_ready_dt(&channels[i])) {
			return -ENODEV;
		}
	}
	led_set((struct rgb){0, 0, 0});
	return 0;
}

void led_set(struct rgb color)
{
	const uint8_t values[] = {color.r, color.g, color.b};

	for (size_t i = 0; i < ARRAY_SIZE(channels); i++) {
		/* The eye is more sensitive to small amounts of light. Squaring
		 * the value makes a fade look even from start to end.
		 */
		uint32_t square = values[i] * values[i];
		uint32_t pulse = (uint64_t)channels[i].period * square / (255 * 255);

		pwm_set_pulse_dt(&channels[i], pulse);
	}
}

#else /* simulator: no LED, print the colour instead */

int led_init(void)
{
	return 0;
}

void led_set(struct rgb color)
{
	printk("LED %u %u %u\n", color.r, color.g, color.b);
}

#endif
