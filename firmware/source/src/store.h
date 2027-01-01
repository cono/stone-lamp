/* Keeps the lamp's program in flash, so it survives power-off. Only the main loop calls these. */
#pragma once

#include <stddef.h>
#include <stdint.h>

/* Returns the length, 0 = nothing valid is saved; `bytes` may then hold anything. */
size_t store_load(uint8_t *bytes, size_t size);

/* Slow: writing flash can take a tenth of a second. 0 = saved. */
int store_save(const uint8_t *bytes, size_t len);
