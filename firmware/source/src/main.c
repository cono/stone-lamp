/* Stone lamp, breadboard test.
 *
 * One loop does everything: it sleeps until the button moves, the phone writes
 * something or the colour has to change. While it sleeps, so does the chip.
 */
#include <string.h>
#include <strings.h>

#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/bluetooth/conn.h>
#include <zephyr/bluetooth/gatt.h>
#include <zephyr/bluetooth/services/nus.h>
#include <zephyr/drivers/gpio.h>
#include <zephyr/kernel.h>
#include <zephyr/settings/settings.h>

#include "button.h"
#include "led.h"
#include "program.h"

#define WITCH_TURN_MS 4000 /* one turn of the rainbow */
#define LINE_MAX 1024
#define LINE_IDLE_MS 400 /* a command without a line end is complete after this */

enum mode {
	MODE_OFF,
	MODE_PROGRAM,
	MODE_WITCH,
};

static const char *const mode_names[] = {"off", "program", "witch"};

static enum mode mode = MODE_OFF;
static int64_t mode_since;
static struct program program;

static K_SEM_DEFINE(wake, 0, 1);

/* ---------- Program storage ---------- */

static int load_setting(const char *key, size_t len, settings_read_cb read, void *arg)
{
	static struct program loaded;

	if (strcmp(key, "program") != 0) {
		return -ENOENT;
	}
	memset(&loaded, 0, sizeof(loaded));
	if (len <= sizeof(loaded) && read(arg, &loaded, len) == (ssize_t)len &&
	    program_valid(&loaded, len)) {
		program = loaded;
	}
	return 0;
}

SETTINGS_STATIC_HANDLER_DEFINE(lamp, "lamp", NULL, load_setting, NULL, NULL);

/* ---------- Bluetooth ---------- */

static struct bt_conn *phone;
static K_MUTEX_DEFINE(phone_lock);
static atomic_t link_lost, link_changed;
K_MSGQ_DEFINE(rx_queue, sizeof(char), LINE_MAX, 1);

static const struct bt_data ad[] = {
	BT_DATA_BYTES(BT_DATA_FLAGS, BT_LE_AD_GENERAL | BT_LE_AD_NO_BREDR),
	BT_DATA(BT_DATA_NAME_COMPLETE, CONFIG_BT_DEVICE_NAME, sizeof(CONFIG_BT_DEVICE_NAME) - 1),
};

static const struct bt_data sd[] = {
	BT_DATA_BYTES(BT_DATA_UUID128_ALL, BT_UUID_NUS_SRV_VAL),
};

static struct bt_conn *phone_ref(void)
{
	struct bt_conn *conn;

	k_mutex_lock(&phone_lock, K_FOREVER);
	conn = phone ? bt_conn_ref(phone) : NULL;
	k_mutex_unlock(&phone_lock);
	return conn;
}

/* How often the lamp uses its radio. Rarely while it is off, to save battery:
 * the phone then needs a second or two to reach it.
 */
static void update_radio(void)
{
	const struct bt_le_adv_param *adv =
		mode == MODE_OFF
			? BT_LE_ADV_PARAM(BT_LE_ADV_OPT_CONN, 0x0640, 0x0664, NULL) /* 1 s */
			: BT_LE_ADV_PARAM(BT_LE_ADV_OPT_CONN, 0x00a0, 0x00f0, NULL); /* 0.1 s */
	const struct bt_le_conn_param *link =
		mode == MODE_OFF ? BT_LE_CONN_PARAM(320, 400, 1, 600) /* 0.4 to 0.5 s */
				 : BT_LE_CONN_PARAM(24, 40, 0, 400);  /* 30 to 50 ms */
	struct bt_conn *conn = phone_ref();

	if (conn) {
		bt_conn_le_param_update(conn, link);
		bt_conn_unref(conn);
		return;
	}
	bt_le_adv_stop();
	bt_le_adv_start(adv, ad, ARRAY_SIZE(ad), sd, ARRAY_SIZE(sd));
}

/* A connection slot is free again. This also happens each time update_radio()
 * restarts the announcements, so act on it only after losing a phone.
 */
static void recycled(void)
{
	if (atomic_clear(&link_lost)) {
		atomic_set(&link_changed, 1);
		k_sem_give(&wake);
	}
}

static void connected(struct bt_conn *conn, uint8_t err)
{
	if (err) {
		atomic_set(&link_lost, 1);
		return; /* `recycled` follows and starts the announcements again */
	}
	k_mutex_lock(&phone_lock, K_FOREVER);
	phone = bt_conn_ref(conn);
	k_mutex_unlock(&phone_lock);
}

static void disconnected(struct bt_conn *conn, uint8_t reason)
{
	k_mutex_lock(&phone_lock, K_FOREVER);
	if (phone) {
		bt_conn_unref(phone);
		phone = NULL;
	}
	k_mutex_unlock(&phone_lock);
	atomic_set(&link_lost, 1);
}

BT_CONN_CB_DEFINE(conn_callbacks) = {
	.connected = connected,
	.disconnected = disconnected,
	.recycled = recycled,
};

static void received(struct bt_conn *conn, const void *data, uint16_t len, void *ctx)
{
	for (uint16_t i = 0; i < len; i++) {
		k_msgq_put(&rx_queue, (const char *)data + i, K_NO_WAIT);
	}
	k_sem_give(&wake);
}

static struct bt_nus_cb nus_callbacks = {.received = received};

static void reply(const char *text)
{
	struct bt_conn *conn = phone_ref();
	size_t left = strlen(text);

	if (!conn) {
		return;
	}
	while (left > 0) {
		size_t n = MIN(left, bt_gatt_get_mtu(conn) - 3);

		if (bt_nus_send(conn, text, n) != 0) {
			break; /* the phone is not listening */
		}
		text += n;
		left -= n;
	}
	bt_conn_unref(conn);
}

/* ---------- Modes and commands ---------- */

static void set_mode(enum mode new_mode)
{
	bool radio = (mode == MODE_OFF) != (new_mode == MODE_OFF);

	mode = new_mode;
	mode_since = k_uptime_get();
	if (radio) {
		update_radio();
	}
}

static void run_play(const char *text)
{
	static struct program parsed;
	const char *problem = program_parse(text, &parsed);
	bool saved = true;
	char answer[64];

	if (problem) {
		snprintk(answer, sizeof(answer), "%s\n", problem);
		reply(answer);
		return;
	}
	if (memcmp(&parsed, &program, sizeof(parsed)) != 0) {
		program = parsed;
		saved = settings_save_one("lamp/program", &program, program_size(&program)) == 0;
	}
	set_mode(MODE_PROGRAM);
	reply(saved ? "Saved and playing\n" : "Playing, but saving failed\n");
}

static void run_command(char *line)
{
	char answer[24];
	char *args;

	while (*line == ' ') {
		line++;
	}
	args = line + strcspn(line, " ");
	if (*args != '\0') {
		*args++ = '\0';
	}

	if (*line == '\0') {
		return;
	} else if (strcasecmp(line, "play") == 0) {
		run_play(args);
		return;
	} else if (strcasecmp(line, "on") == 0) {
		set_mode(MODE_PROGRAM);
	} else if (strcasecmp(line, "off") == 0) {
		set_mode(MODE_OFF);
	} else if (strcasecmp(line, "witch") == 0) {
		set_mode(MODE_WITCH);
	} else if (strcasecmp(line, "status") != 0) {
		reply("Commands: on, off, witch, status, play blue 3, red 2 fade 1\n");
		return;
	}
	snprintk(answer, sizeof(answer), "Lamp: %s\n", mode_names[mode]);
	reply(answer);
}

/* Collects what the phone sends into lines. Returns ms until it wants to run again. */
static int32_t handle_phone(int64_t now)
{
	static char line[LINE_MAX];
	static size_t length;
	static int64_t last_rx;
	char c;

	while (k_msgq_get(&rx_queue, &c, K_NO_WAIT) == 0) {
		last_rx = now;
		if (c == '\n' || c == '\r') {
			line[length] = '\0';
			length = 0;
			run_command(line);
		} else if (length < sizeof(line) - 1) {
			line[length++] = c;
		}
	}
	if (length == 0) {
		return -1;
	}
	if (now - last_rx >= LINE_IDLE_MS) {
		line[length] = '\0';
		length = 0;
		run_command(line);
		return -1;
	}
	return LINE_IDLE_MS - (now - last_rx);
}

static void handle_button(enum button_event event)
{
	if (event == BUTTON_LONG && mode != MODE_WITCH) {
		set_mode(MODE_WITCH);
	} else if (event == BUTTON_SHORT) {
		set_mode(mode == MODE_PROGRAM ? MODE_OFF : MODE_PROGRAM);
	}
}

/* Shows the right colour. Returns ms until the next change, -1 = none. */
static int32_t show_light(int64_t now)
{
	static struct rgb shown;
	struct rgb color = {0, 0, 0};
	uint32_t next = 0;
	int32_t wait = -1;

	if (mode == MODE_PROGRAM) {
		if (program_color(&program, now - mode_since, &color, &next)) {
			wait = next;
		} else {
			set_mode(MODE_OFF); /* played the requested number of times */
			color = (struct rgb){0, 0, 0};
		}
	} else if (mode == MODE_WITCH) {
		/* Stand-in until the hand sensor is connected: a fast rainbow. */
		color = rainbow((now - mode_since) % WITCH_TURN_MS * 1536 / WITCH_TURN_MS);
		wait = 20;
	}
	if (memcmp(&color, &shown, sizeof(color)) != 0) {
		led_set(color);
		shown = color;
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
	led_set((struct rgb){255, 0, 0});
	k_msleep(500);
	led_set((struct rgb){0, 255, 0});
	k_msleep(500);
	led_set((struct rgb){0, 0, 255});
	k_msleep(500);
	led_set((struct rgb){0, 0, 0});

	program_parse("blue 3, red 2, yellow 5", &program);
	if (settings_subsys_init() == 0) {
		settings_load(); /* replaces it with the saved program, if there is one */
	}

	gpio_pin_configure_dt(&button_pin, GPIO_INPUT);
	gpio_init_callback(&button_callback, button_changed, BIT(button_pin.pin));
	gpio_add_callback(button_pin.port, &button_callback);
	gpio_pin_interrupt_configure_dt(&button_pin, GPIO_INT_EDGE_BOTH);

	bt_nus_cb_register(&nus_callbacks, NULL);
	if (bt_enable(NULL) == 0) {
		update_radio();
	}

	while (true) {
		int64_t now = k_uptime_get();
		int32_t wait, button_wait;

		if (atomic_clear(&link_changed)) {
			update_radio();
		}
		handle_button(button_update(&button, gpio_pin_get_dt(&button_pin) > 0, now,
					    &button_wait));
		wait = sooner(handle_phone(now), button_wait);
		wait = sooner(wait, show_light(k_uptime_get()));
		k_sem_take(&wake, wait < 0 ? K_FOREVER : K_MSEC(wait));
	}
}
