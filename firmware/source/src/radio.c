#include "radio.h"

#include <errno.h>
#include <string.h>

#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/bluetooth/conn.h>
#include <zephyr/bluetooth/gatt.h>
#include <zephyr/kernel.h>
#include <zephyr/settings/settings.h>
#include <zephyr/sys/printk.h>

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

/* How long a phone may stay connected before it has encrypted or paired.
 * Longer while learning: a person has to agree on the phone.
 */
#define ENCRYPT_MS       (5 * 1000)
#define ENCRYPT_LEARN_MS (30 * 1000)

#define RETRY_MS 1000 /* when the lamp couldn't announce itself or disconnect */

static const struct radio_callbacks *callbacks;

/* ---------- Who may control the lamp ---------- */

/* Shared by the Bluetooth and system threads and the main loop, under
 * `phone_lock`. Never call Bluetooth functions that wait while holding it.
 */
static K_MUTEX_DEFINE(phone_lock);
static struct bt_conn *phone;

/* About this one connection. Starts empty for each phone. */
static struct {
	int64_t trust_by; /* uptime at which the connection is closed if not trusted */
	/* The phone may control the lamp: it was remembered before, or has paired
	 * on this connection. Encrypted is not enough, because a phone that is
	 * still pairing, or has failed to, is encrypted too.
	 */
	bool trusted;
	bool encrypted;
	enum { NOT_TRIED, RUNNING, FAILED } pairing; /* a new pairing on this connection */
	bool closing; /* the lamp is ending it: nothing from this phone counts any more */
} link;

static bool learning; /* only the main loop changes it */
static bool may_pair; /* ends with the first pairing, before `learning` does */
static bool new_phone; /* paired, and the loop has not taken it yet */

/* A phone that tried to pair but may not stay remembered: it finished too late
 * or not at all. Zephyr can still hold a key for it. The loop makes the lamp
 * forget it before announcing again, so one note is enough.
 */
static bool unwanted_waits;
static bt_addr_le_t unwanted_phone;

static void limit_over(struct k_work *work);
static K_WORK_DELAYABLE_DEFINE(limit_work, limit_over);

static bool may_control(struct bt_conn *conn)
{
	bool may;

	k_mutex_lock(&phone_lock, K_FOREVER);
	may = conn == phone && link.trusted && !link.closing;
	k_mutex_unlock(&phone_lock);
	return may;
}

/* The caller holds a reference to `conn`, so its place can't be given to
 * another phone meanwhile.
 */
static void close_link(struct bt_conn *conn)
{
	int err;

	k_mutex_lock(&phone_lock, K_FOREVER);
	if (conn == phone) {
		link.closing = true;
	}
	k_mutex_unlock(&phone_lock);
	err = bt_conn_disconnect(conn, BT_HCI_ERR_REMOTE_USER_TERM_CONN);
	if (err && err != -ENOTCONN) {
		k_work_reschedule(&limit_work, K_MSEC(RETRY_MS));
	}
}

/* Runs in the system thread when a connection's time may be over. It looks at
 * the current connection's own limit, so a late call for an earlier phone
 * can't close a later one.
 */
static void limit_over(struct k_work *work)
{
	struct bt_conn *conn = NULL;

	k_mutex_lock(&phone_lock, K_FOREVER);
	if (phone && (link.closing || (!link.trusted && k_uptime_get() >= link.trust_by))) {
		conn = bt_conn_ref(phone);
	}
	k_mutex_unlock(&phone_lock);
	if (conn) {
		close_link(conn);
		bt_conn_unref(conn);
	}
}

/* Learning needs the only place, so it closes any connection. Otherwise only
 * a phone that is not trusted has to go.
 */
static void set_access(bool learn, bool pair)
{
	struct bt_conn *conn = NULL;

	k_mutex_lock(&phone_lock, K_FOREVER);
	learning = learn;
	may_pair = pair;
	if (learn) {
		new_phone = false; /* an old note */
	}
	if (phone && (learn || !link.trusted)) {
		link.closing = true;
		conn = bt_conn_ref(phone);
	}
	k_mutex_unlock(&phone_lock);
	if (conn) {
		close_link(conn);
		bt_conn_unref(conn);
	}
}

static enum bt_security_err pairing_accept(struct bt_conn *conn,
					   const struct bt_conn_pairing_feat *const feat)
{
	bool accept;

	k_mutex_lock(&phone_lock, K_FOREVER);
	/* The empty address means "all phones" to bt_unpair, so nobody may have it. */
	accept = may_pair && conn == phone && !link.closing &&
		 !bt_addr_le_eq(bt_conn_get_dst(conn), BT_ADDR_LE_ANY);
	if (accept) {
		link.pairing = RUNNING;
	}
	k_mutex_unlock(&phone_lock);
	return accept ? BT_SECURITY_ERR_SUCCESS : BT_SECURITY_ERR_PAIR_NOT_ALLOWED;
}

/* Zephyr calls this after `security_changed`, or before it if the phone had
 * no more keys to send.
 */
static void pairing_complete(struct bt_conn *conn, bool bonded)
{
	bool welcome;

	k_mutex_lock(&phone_lock, K_FOREVER);
	welcome = bonded && may_pair && conn == phone && !link.closing;
	if (welcome) {
		may_pair = false; /* here, so that no second phone slips in */
		link.trusted = true;
		new_phone = true;
	} else if (bonded) {
		bt_addr_le_copy(&unwanted_phone, bt_conn_get_dst(conn));
		unwanted_waits = true;
	}
	k_mutex_unlock(&phone_lock);
	if (!welcome) {
		close_link(conn);
	}
	callbacks->wake();
}

static void pairing_failed(struct bt_conn *conn, enum bt_security_err reason)
{
	bool close = false;

	k_mutex_lock(&phone_lock, K_FOREVER);
	if (conn == phone && !link.trusted && link.pairing == RUNNING) {
		link.pairing = FAILED;
		/* Zephyr leaves the connection open and encrypted. If it is not
		 * encrypted yet, the phone may try again.
		 */
		close = link.encrypted;
	}
	k_mutex_unlock(&phone_lock);
	if (close) {
		close_link(conn);
	}
}

static void security_changed(struct bt_conn *conn, bt_security_t level, enum bt_security_err err)
{
	bool close = false;

	k_mutex_lock(&phone_lock, K_FOREVER);
	if (conn == phone && !err && level >= BT_SECURITY_L2) {
		link.encrypted = true;
		if (link.trusted || link.pairing == RUNNING) {
			/* nothing new, or `pairing_complete` decides */
		} else if (link.pairing == NOT_TRIED && !learning) {
			/* It has a key, so it is remembered: `disconnected` sees to it
			 * that keys from unfinished pairings are forgotten.
			 */
			link.trusted = true;
		} else {
			/* A pairing that failed, or an already remembered phone,
			 * which must not take the new one's place.
			 */
			close = true;
		}
	}
	k_mutex_unlock(&phone_lock);
	if (close) {
		close_link(conn);
	}
}

/* Nothing else here: with any other function, phones would show a code. */
static const struct bt_conn_auth_cb auth_callbacks = {
	.pairing_accept = pairing_accept,
};

static struct bt_conn_auth_info_cb auth_info_callbacks = {
	.pairing_complete = pairing_complete,
	.pairing_failed = pairing_failed,
};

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

	if ((flags & BT_GATT_WRITE_FLAG_CMD) || !may_control(conn)) {
		return BT_GATT_ERR(BT_ATT_ERR_WRITE_REQ_REJECTED); /* not confirmed, or not trusted */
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
	if ((flags & BT_GATT_WRITE_FLAG_CMD) || !may_control(conn)) {
		return BT_GATT_ERR(BT_ATT_ERR_WRITE_REQ_REJECTED); /* not confirmed, or not trusted */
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

/* Only Info is open to all. */
BT_GATT_SERVICE_DEFINE(lamp_service,
	BT_GATT_PRIMARY_SERVICE(BT_UUID_DECLARE_128(SERVICE_UUID)),
	BT_GATT_CHARACTERISTIC(BT_UUID_DECLARE_128(STATE_UUID),
			       BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE | BT_GATT_CHRC_NOTIFY,
			       BT_GATT_PERM_READ_ENCRYPT | BT_GATT_PERM_WRITE_ENCRYPT,
			       read_state, write_state, NULL),
	BT_GATT_CCC(NULL, BT_GATT_PERM_READ_ENCRYPT | BT_GATT_PERM_WRITE_ENCRYPT),
	BT_GATT_CHARACTERISTIC(BT_UUID_DECLARE_128(PROGRAM_UUID),
			       BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE,
			       BT_GATT_PERM_READ_ENCRYPT | BT_GATT_PERM_WRITE_ENCRYPT,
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

/* Runs in the system thread. The loop then looks at the radio again. */
static void try_again(struct k_work *work)
{
	atomic_set(&link_changed, 1);
	callbacks->wake();
}

static K_WORK_DELAYABLE_DEFINE(retry_work, try_again);

static void forget_unwanted_phone(void)
{
	bt_addr_le_t addr;
	bool waits;

	k_mutex_lock(&phone_lock, K_FOREVER);
	waits = unwanted_waits;
	unwanted_waits = false;
	bt_addr_le_copy(&addr, &unwanted_phone);
	k_mutex_unlock(&phone_lock);
	if (waits) {
		bt_unpair(BT_ID_DEFAULT, &addr);
	}
}

/* How often the lamp uses its radio. Rarely while it is off, to save battery:
 * the phone then needs a second or two to reach it.
 */
static void update_radio(bool slow, bool speed_changed)
{
	const struct bt_le_adv_param *adv =
		slow ? BT_LE_ADV_PARAM(BT_LE_ADV_OPT_CONN, 0x0640, 0x0664, NULL)  /* 1 s */
		     : BT_LE_ADV_PARAM(BT_LE_ADV_OPT_CONN, 0x00a0, 0x00f0, NULL); /* 0.1 s */
	const struct bt_le_conn_param *interval =
		slow ? BT_LE_CONN_PARAM(320, 400, 1, 600) /* 0.4 to 0.5 s */
		     : BT_LE_CONN_PARAM(24, 40, 0, 400);  /* 30 to 50 ms */
	struct bt_conn *conn = phone_ref();

	if (conn) {
		if (speed_changed) {
			bt_conn_le_param_update(conn, interval);
		}
		bt_conn_unref(conn);
		return;
	}
	forget_unwanted_phone(); /* no phone can connect until the next lines */
	bt_le_adv_stop();
	if (bt_le_adv_start(adv, ad, ARRAY_SIZE(ad), sd, ARRAY_SIZE(sd)) != 0) {
		k_work_reschedule(&retry_work, K_MSEC(RETRY_MS));
	}
}

/* ---------- Reporting State ---------- */

/* Changes that the phone has not been told yet. */
static char changes_buffer[8];
static struct k_msgq changes;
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

/* ---------- Connection events, in a Bluetooth or system thread ---------- */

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
	int32_t limit;
	bool ask;

	if (err) {
		atomic_set(&link_lost, 1);
		return; /* `recycled` follows and starts the announcements again */
	}
	k_mutex_lock(&phone_lock, K_FOREVER);
	phone = bt_conn_ref(conn);
	memset(&link, 0, sizeof(link));
	limit = learning ? ENCRYPT_LEARN_MS : ENCRYPT_MS;
	link.trust_by = k_uptime_get() + limit;
	/* Ask a remembered phone to encrypt, so that it makes it in time. An
	 * unknown phone would show its owner a question about pairing. Zephyr
	 * also asks a remembered phone that watches State, even while learning
	 * (CONFIG_BT_GATT_AUTO_SEC_REQ). That does no harm: it is closed then.
	 */
	ask = !learning && bt_le_bond_exists(BT_ID_DEFAULT, bt_conn_get_dst(conn));
	k_mutex_unlock(&phone_lock);

	k_work_reschedule(&limit_work, K_MSEC(limit));
	if (ask) {
		bt_conn_set_security(conn, BT_SECURITY_L2); /* if it fails, the limit stays */
	}
}

static void disconnected(struct bt_conn *conn, uint8_t reason)
{
	k_mutex_lock(&phone_lock, K_FOREVER);
	if (phone) {
		/* Zephyr can keep the key of a pairing that was never finished,
		 * without telling us.
		 */
		if (link.pairing != NOT_TRIED && !link.trusted) {
			bt_addr_le_copy(&unwanted_phone, bt_conn_get_dst(conn));
			unwanted_waits = true;
		}
		bt_conn_unref(phone);
		phone = NULL;
	}
	k_mutex_unlock(&phone_lock);
	k_work_cancel_delayable(&limit_work);
	k_msgq_purge(&changes); /* the next phone reads State itself */
	atomic_clear(&sending);
	atomic_set(&link_lost, 1);
}

BT_CONN_CB_DEFINE(conn_callbacks) = {
	.connected = connected,
	.disconnected = disconnected,
	.recycled = recycled,
	.security_changed = security_changed,
};

/* ---------- For the main loop ---------- */

static bool radio_ready;
static bool radio_slow = true;

int radio_init(const struct radio_callbacks *cb)
{
	int err;

	callbacks = cb;
	k_msgq_init(&changes, changes_buffer, sizeof(uint8_t), sizeof(changes_buffer));
	err = bt_conn_auth_cb_register(&auth_callbacks);
	if (err == 0) {
		err = bt_conn_auth_info_cb_register(&auth_info_callbacks);
	}
	if (err == 0) {
		err = bt_enable(NULL);
	}
	if (err) {
		return err;
	}
	/* The remembered phones and the lamp's own address. Without this step
	 * Zephyr can't announce the lamp.
	 */
	err = settings_load_subtree("bt");
	if (!bt_is_ready()) {
		return err ? err : -EIO;
	}
	radio_ready = true;
	update_radio(radio_slow, false);
	return 0;
}

bool radio_take_paired(void)
{
	bool taken;

	k_mutex_lock(&phone_lock, K_FOREVER);
	taken = new_phone;
	new_phone = false;
	k_mutex_unlock(&phone_lock);
	return taken;
}

#define PHONES_KEY "bt/keys" /* where Zephyr saves the phones */

static int first_saved(const char *key, size_t len, settings_read_cb read, void *arg, void *param)
{
	if (key) {
		snprintk(param, SETTINGS_FULL_NAME_LEN, PHONES_KEY "/%s", key);
	}
	return 1; /* one is enough */
}

/* bt_unpair doesn't tell when erasing from flash failed, and such a phone would
 * be back after a power cut. So look, and erase what is left.
 */
static int erase_saved_phones(void)
{
	for (int i = 0; i <= CONFIG_BT_MAX_PAIRED; i++) {
		char key[SETTINGS_FULL_NAME_LEN] = "";
		int err;

		settings_load_subtree_direct(PHONES_KEY, first_saved, key);
		if (key[0] == '\0') {
			return 0;
		}
		err = settings_delete(key);
		if (err) {
			return err;
		}
	}
	return -EIO;
}

int radio_forget_phones(void)
{
	int err;

	if (!radio_ready) {
		return -EAGAIN;
	}
	set_access(true, false); /* no pairing while the phones are being erased */
	err = bt_unpair(BT_ID_DEFAULT, BT_ADDR_LE_ANY);
	if (err == 0) {
		err = erase_saved_phones();
	}
	set_access(true, true); /* also closes a phone that came in meanwhile */
	return err;
}

void radio_set_mode(enum mode mode)
{
	uint8_t value = mode == MODE_LEARN ? MODE_OFF : mode; /* a phone doesn't see learning */
	bool slow = mode == MODE_OFF;
	bool speed_changed = slow != radio_slow;

	if (value != atomic_get(&reported)) {
		uint8_t oldest;

		atomic_set(&reported, value);
		if (k_msgq_put(&changes, &value, K_NO_WAIT) != 0) {
			k_msgq_get(&changes, &oldest, K_NO_WAIT);
			k_msgq_put(&changes, &value, K_NO_WAIT);
		}
	}
	report_changes();

	if (!radio_ready) {
		return;
	}
	if ((mode == MODE_LEARN) != learning) {
		set_access(mode == MODE_LEARN, mode == MODE_LEARN);
	}
	forget_unwanted_phone();

	if (atomic_clear(&link_changed) || speed_changed) {
		radio_slow = slow;
		update_radio(slow, speed_changed);
	}
}
