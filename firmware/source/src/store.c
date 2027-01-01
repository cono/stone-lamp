#include "store.h"

#include <string.h>

#include <zephyr/settings/settings.h>

#include "program.h"

#define KEY "lamp/bytes"
#define OLD_KEY "lamp/program" /* saved by the firmware with text commands, in another format */

struct loading {
	uint8_t *bytes;
	size_t size, len;
	bool old_found;
};

/* Called for each setting under "lamp", with the rest of its name. */
static int found(const char *key, size_t len, settings_read_cb read, void *arg, void *param)
{
	struct loading *l = param;

	if (!key) {
		return 0;
	}
	if (strcmp(key, "program") == 0) {
		l->old_found = true;
	} else if (strcmp(key, "bytes") == 0 && len <= l->size &&
		   read(arg, l->bytes, len) == (ssize_t)len && program_check(l->bytes, len)) {
		l->len = len;
	}
	return 0;
}

size_t store_load(uint8_t *bytes, size_t size)
{
	struct loading l = {.bytes = bytes, .size = size};

	if (settings_subsys_init() != 0) {
		return 0;
	}
	settings_load_subtree_direct("lamp", found, &l);
	if (l.old_found) {
		settings_delete(OLD_KEY);
	}
	return l.len;
}

int store_save(const uint8_t *bytes, size_t len)
{
	return settings_save_one(KEY, bytes, len);
}
