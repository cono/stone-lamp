#include "radio.h"

#include <string.h>

#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/bluetooth/conn.h>
#include <zephyr/bluetooth/gatt.h>
#include <zephyr/kernel.h>

#include "program.h"

/* All UUIDs are the same but for the first group. */
#define LAMP_UUID(first) BT_UUID_128_ENCODE(first, 0x3ab5, 0x427c, 0x80b2, 0xce803309c4c7)
#define SERVICE_UUID     LAMP_UUID(0x9c47de7a)
#define STATE_UUID       LAMP_UUID(0x9c47de7b)
#define PROGRAM_UUID     LAMP_UUID(0x9c47de7c)
#define INFO_UUID        LAMP_UUID(0x9c47de7d)

#define FORMAT_VERSION 1

#define ERR_BAD_PROGRAM BT_GATT_ERR(0x80)
#define ERR_BAD_STATE   BT_GATT_ERR(0x81)

static const struct radio_callbacks *callbacks;

/* ---------- What the phone wrote and reads ---------- */

/* Shared by the Bluetooth thread and the main loop, under `data_lock`. */
static K_MUTEX_DEFINE(data_lock);
static uint8_t program[PROGRAM_MAX_BYTES]; /* the newest one, which the phone reads */
static size_t program_len;
static bool program_waits; /* the loop has not taken it yet */
static uint8_t state;      /* what the phone asked for */
static bool state_waits;

static atomic_t reported = MODE_OFF; /* the State that the phone reads */

static ssize_t read_state(struct bt_conn *conn, const struct bt_gatt_attr *attr, void *buf,
			  uint16_t len, uint16_t offset)
{
	uint8_t value = atomic_get(&reported);

	return bt_gatt_attr_read(conn, attr, buf, len, offset, &value, sizeof(value));
}

static ssize_t write_state(struct bt_conn *conn, const struct bt_gatt_attr *attr, const void *buf,
			   uint16_t len, uint16_t offset, uint8_t flags)
{
	const uint8_t *value = buf;

	if (flags & BT_GATT_WRITE_FLAG_CMD) {
		return BT_GATT_ERR(BT_ATT_ERR_WRITE_REQ_REJECTED); /* not confirmed */
	}
	if (offset != 0) {
		return BT_GATT_ERR(BT_ATT_ERR_INVALID_OFFSET);
	}
	if (len != 1 || value[0] > MODE_WITCH) {
		return ERR_BAD_STATE;
	}
	k_mutex_lock(&data_lock, K_FOREVER);
	state = value[0];
	state_waits = true;
	k_mutex_unlock(&data_lock);
	callbacks->wake();
	return len;
}

static ssize_t read_program(struct bt_conn *conn, const struct bt_gatt_attr *attr, void *buf,
			    uint16_t len, uint16_t offset)
{
	ssize_t result;

	k_mutex_lock(&data_lock, K_FOREVER);
	result = bt_gatt_attr_read(conn, attr, buf, len, offset, program, program_len);
	k_mutex_unlock(&data_lock);
	return result;
}

/* A long program comes in pieces. Zephyr puts them together and calls this once. */
static ssize_t write_program(struct bt_conn *conn, const struct bt_gatt_attr *attr,
			     const void *buf, uint16_t len, uint16_t offset, uint8_t flags)
{
	if (flags & BT_GATT_WRITE_FLAG_CMD) {
		return BT_GATT_ERR(BT_ATT_ERR_WRITE_REQ_REJECTED); /* not confirmed */
	}
	if (offset != 0) {
		return BT_GATT_ERR(BT_ATT_ERR_INVALID_OFFSET);
	}
	if (!program_check(buf, len)) {
		return ERR_BAD_PROGRAM;
	}
	k_mutex_lock(&data_lock, K_FOREVER);
	memcpy(program, buf, len);
	program_len = len;
	program_waits = true;
	state_waits = false; /* it was written earlier, and a new program plays */
	k_mutex_unlock(&data_lock);
	callbacks->wake();
	return len;
}

static ssize_t read_info(struct bt_conn *conn, const struct bt_gatt_attr *attr, void *buf,
			 uint16_t len, uint16_t offset)
{
	static const uint8_t info[] = {FORMAT_VERSION, PROGRAM_MAX_BYTES & 0xff,
				       PROGRAM_MAX_BYTES >> 8};

	return bt_gatt_attr_read(conn, attr, buf, len, offset, info, sizeof(info));
}

BT_GATT_SERVICE_DEFINE(lamp_service,
	BT_GATT_PRIMARY_SERVICE(BT_UUID_DECLARE_128(SERVICE_UUID)),
	BT_GATT_CHARACTERISTIC(BT_UUID_DECLARE_128(STATE_UUID),
			       BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE | BT_GATT_CHRC_NOTIFY,
			       BT_GATT_PERM_READ | BT_GATT_PERM_WRITE,
			       read_state, write_state, NULL),
	BT_GATT_CCC(NULL, BT_GATT_PERM_READ | BT_GATT_PERM_WRITE),
	BT_GATT_CHARACTERISTIC(BT_UUID_DECLARE_128(PROGRAM_UUID),
			       BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE,
			       BT_GATT_PERM_READ | BT_GATT_PERM_WRITE,
			       read_program, write_program, NULL),
	BT_GATT_CHARACTERISTIC(BT_UUID_DECLARE_128(INFO_UUID),
			       BT_GATT_CHRC_READ, BT_GATT_PERM_READ,
			       read_info, NULL, NULL),
);

#define STATE_ATTR (&lamp_service.attrs[1])

bool radio_take_state(uint8_t *out)
{
	bool taken;

	k_mutex_lock(&data_lock, K_FOREVER);
	taken = state_waits && !program_waits;
	if (taken) {
		*out = state;
		state_waits = false;
	}
	k_mutex_unlock(&data_lock);
	return taken;
}

size_t radio_take_program(uint8_t *bytes, size_t size)
{
	size_t len = 0;

	k_mutex_lock(&data_lock, K_FOREVER);
	if (program_waits && program_len <= size) {
		len = program_len;
		memcpy(bytes, program, len);
		program_waits = false;
	}
	k_mutex_unlock(&data_lock);
	return len;
}

void radio_set_program(const uint8_t *bytes, size_t len)
{
	if (len > sizeof(program)) {
		return;
	}
	k_mutex_lock(&data_lock, K_FOREVER);
	memcpy(program, bytes, len);
	program_len = len;
	k_mutex_unlock(&data_lock);
}

/* ---------- The connection ---------- */

static struct bt_conn *phone;
static K_MUTEX_DEFINE(phone_lock);
static atomic_t link_lost, link_changed;

static const struct bt_data ad[] = {
	BT_DATA_BYTES(BT_DATA_FLAGS, BT_LE_AD_GENERAL | BT_LE_AD_NO_BREDR),
	BT_DATA(BT_DATA_NAME_COMPLETE, CONFIG_BT_DEVICE_NAME, sizeof(CONFIG_BT_DEVICE_NAME) - 1),
};

static const struct bt_data sd[] = {
	BT_DATA_BYTES(BT_DATA_UUID128_ALL, SERVICE_UUID),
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
static void update_radio(bool slow)
{
	const struct bt_le_adv_param *adv =
		slow ? BT_LE_ADV_PARAM(BT_LE_ADV_OPT_CONN, 0x0640, 0x0664, NULL)  /* 1 s */
		     : BT_LE_ADV_PARAM(BT_LE_ADV_OPT_CONN, 0x00a0, 0x00f0, NULL); /* 0.1 s */
	const struct bt_le_conn_param *link =
		slow ? BT_LE_CONN_PARAM(320, 400, 1, 600) /* 0.4 to 0.5 s */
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

/* ---------- Reporting State ---------- */

/* Changes that the phone has not been told yet. */
K_MSGQ_DEFINE(changes, sizeof(uint8_t), 8, 1);
static atomic_t sending;

/* Runs in a Bluetooth or system thread. */
static void sent(struct bt_conn *conn, void *user_data)
{
	atomic_clear(&sending);
	callbacks->wake();
}

/* One at a time: with Zephyr's few buffers full, bt_gatt_notify would make the
 * loop wait for the phone, and the light and the button with it.
 */
static void report_changes(void)
{
	uint8_t value;

	while (!atomic_get(&sending) && k_msgq_get(&changes, &value, K_NO_WAIT) == 0) {
		struct bt_gatt_notify_params params = {
			.attr = STATE_ATTR,
			.data = &value,
			.len = sizeof(value),
			.func = sent,
		};
		struct bt_conn *conn = phone_ref();

		if (!conn) {
			continue;
		}
		atomic_set(&sending, 1);
		if (bt_gatt_notify_cb(conn, &params) != 0) {
			atomic_clear(&sending); /* the phone is not watching */
		}
		bt_conn_unref(conn);
	}
}

/* ---------- Connection events, in the Bluetooth thread ---------- */

/* A connection slot is free again. This also happens each time update_radio()
 * restarts the announcements, so act on it only after losing a phone.
 */
static void recycled(void)
{
	if (atomic_clear(&link_lost)) {
		atomic_set(&link_changed, 1);
		callbacks->wake();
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
	k_msgq_purge(&changes); /* the next phone reads State itself */
	atomic_clear(&sending);
	atomic_set(&link_lost, 1);
}

BT_CONN_CB_DEFINE(conn_callbacks) = {
	.connected = connected,
	.disconnected = disconnected,
	.recycled = recycled,
};

/* ---------- For the main loop ---------- */

static bool radio_slow = true;

int radio_init(const struct radio_callbacks *cb)
{
	int err;

	callbacks = cb;
	err = bt_enable(NULL);
	if (err == 0) {
		update_radio(radio_slow);
	}
	return err;
}

void radio_set_mode(enum mode mode)
{
	uint8_t value = mode == MODE_LEARN ? MODE_OFF : mode; /* a phone doesn't see learning */
	bool slow = mode == MODE_OFF;

	if (value != atomic_get(&reported)) {
		uint8_t oldest;

		atomic_set(&reported, value);
		if (k_msgq_put(&changes, &value, K_NO_WAIT) != 0) {
			k_msgq_get(&changes, &oldest, K_NO_WAIT);
			k_msgq_put(&changes, &value, K_NO_WAIT);
		}
	}
	report_changes();

	if (atomic_clear(&link_changed) || slow != radio_slow) {
		radio_slow = slow;
		update_radio(slow);
	}
}
