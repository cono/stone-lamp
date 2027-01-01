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
	led_set((const float[3]){0});
	return 0;
}

void led_set(const float color[3])
{
	for (size_t i = 0; i < ARRAY_SIZE(channels); i++) {
		/* The eye is more sensitive to small amounts of light. Squaring
		 * the value makes a fade look even from start to end.
		 */
		uint32_t pulse = (float)channels[i].period * color[i] * color[i];

		pwm_set_pulse_dt(&channels[i], pulse);
	}
}

#else /* simulator: no LED, print the colour instead */

int led_init(void)
{
	return 0;
}

void led_set(const float color[3])
{
	unsigned int values[3];

	for (size_t i = 0; i < ARRAY_SIZE(values); i++) {
		values[i] = color[i] * 255.0f + 0.5f; /* 0 to 255, easier to read */
	}
	printk("LED %u %u %u\n", values[0], values[1], values[2]);
}

#endif
