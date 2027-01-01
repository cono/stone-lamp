#pragma once

int led_init(void);

/* Red, green and blue, 0 to 1. */
void led_set(const float color[3]);
