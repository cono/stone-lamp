/* The lamp's Bluetooth side: announcing itself, the connection, and the service
 * the phone uses. The values and their UUIDs are in docs/superpowers/specs.
 *
 * What a phone writes waits here until the main loop takes it. Only the main
 * loop calls these functions.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "modes.h"

struct radio_callbacks {
	/* Something waits for the loop. Runs in a Bluetooth thread, so it only wakes the loop. */
	void (*wake)(void);
};

/* Starts as MODE_OFF. `cb` must stay. Call radio_set_program first. */
int radio_init(const struct radio_callbacks *cb);

/* Call it on every pass of the loop: it sets how often the radio is used,
 * reports a changed State to a watching phone, and announces the lamp again
 * after a phone has left. Phones can pair only in MODE_LEARN, until the first
 * one has. Does nothing if none of that is needed.
 */
void radio_set_mode(enum mode mode);

/* The State byte that the phone wrote since last asked. While a program waits
 * too, this answers false: that program was sent earlier, so take it first.
 */
bool radio_take_state(uint8_t *state);

/* The checked program that the phone wrote since last asked, 0 = none. */
size_t radio_take_program(uint8_t *bytes, size_t size);

/* What the phone reads until it writes a program itself. */
void radio_set_program(const uint8_t *bytes, size_t len);

/* True once after a new phone has paired. */
bool radio_take_paired(void);

/* Forgets all phones and disconnects. Slow: it erases them from flash too.
 * 0 = done. Call it only in MODE_LEARN; phones can pair again afterwards.
 */
int radio_forget_phones(void);
