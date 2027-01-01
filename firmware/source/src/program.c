/* Follows check(), Machine and StepList in playground/lamp.js. Plain C, no Zephyr. */
#include "program.h"

#include <math.h>
#include <string.h>

#define KIND_STEPS   1
#define KIND_FORMULA 2
#define STEPS_HEADER 3 /* kind, repeats */
#define STEP_BYTES   9 /* red, green, blue, fade ms, hold ms */
#define MAX_SECONDS  3600.0f

enum opcode {
	OP_U8 = 0x01, OP_F32, OP_LOAD, OP_STORE, OP_TIME,
	OP_ADD = 0x10, OP_SUB, OP_MUL, OP_DIV, OP_MOD, OP_POW, OP_NEG,
	OP_LT = 0x20, OP_LE, OP_GT, OP_GE, OP_EQ, OP_NE, OP_AND, OP_OR, OP_NOT, OP_IF,
	OP_SIN = 0x30, OP_COS, OP_EXP, OP_SQRT, OP_ABS, OP_FLOOR, OP_MIN, OP_MAX, OP_RANDOM,
	OP_HSV = 0x40, OP_RGB, OP_FADE, OP_HOLD,
};

/* Values taken from the stack, values put back, bytes that follow the opcode. */
static const struct op {
	bool known;
	uint8_t pops, pushes, extra;
} ops[] = {
	[OP_U8] = {true, 0, 1, 1},     [OP_F32] = {true, 0, 1, 4},
	[OP_LOAD] = {true, 0, 1, 1},   [OP_STORE] = {true, 1, 0, 1},
	[OP_TIME] = {true, 0, 1},      [OP_ADD] = {true, 2, 1},
	[OP_SUB] = {true, 2, 1},       [OP_MUL] = {true, 2, 1},
	[OP_DIV] = {true, 2, 1},       [OP_MOD] = {true, 2, 1},
	[OP_POW] = {true, 2, 1},       [OP_NEG] = {true, 1, 1},
	[OP_LT] = {true, 2, 1},        [OP_LE] = {true, 2, 1},
	[OP_GT] = {true, 2, 1},        [OP_GE] = {true, 2, 1},
	[OP_EQ] = {true, 2, 1},        [OP_NE] = {true, 2, 1},
	[OP_AND] = {true, 2, 1},       [OP_OR] = {true, 2, 1},
	[OP_NOT] = {true, 1, 1},       [OP_IF] = {true, 3, 1},
	[OP_SIN] = {true, 1, 1},       [OP_COS] = {true, 1, 1},
	[OP_EXP] = {true, 1, 1},       [OP_SQRT] = {true, 1, 1},
	[OP_ABS] = {true, 1, 1},       [OP_FLOOR] = {true, 1, 1},
	[OP_MIN] = {true, 2, 1},       [OP_MAX] = {true, 2, 1},
	[OP_RANDOM] = {true, 2, 1},    [OP_HSV] = {true, 3, 0},
	[OP_RGB] = {true, 3, 0},       [OP_FADE] = {true, 1, 0},
	[OP_HOLD] = {true, 1, 0},
};

static bool check_steps(size_t len)
{
	size_t size = len - STEPS_HEADER;

	return len >= STEPS_HEADER + STEP_BYTES && size % STEP_BYTES == 0 &&
	       size / STEP_BYTES <= PROGRAM_MAX_STEPS;
}

/* There are no jumps, so one pass proves that the stack never overflows or runs
 * empty, and run_formula needs no checks.
 */
static bool check_formula(const uint8_t *bytes, size_t len)
{
	int depth = 0;
	bool has_color = false;

	for (size_t i = 1; i < len;) {
		uint8_t code = bytes[i];

		if (code >= sizeof(ops) / sizeof(ops[0]) || !ops[code].known) {
			return false;
		}

		const struct op *op = &ops[code];

		if (i + op->extra >= len) {
			return false; /* cut off */
		}
		if ((code == OP_LOAD || code == OP_STORE) && bytes[i + 1] >= PROGRAM_MAX_VARS) {
			return false;
		}
		if (depth < op->pops) {
			return false;
		}
		depth += op->pushes - op->pops;
		if (depth > PROGRAM_MAX_STACK) {
			return false;
		}
		has_color = has_color || code == OP_HSV || code == OP_RGB;
		i += 1 + op->extra;
	}
	return depth == 0 && has_color;
}

bool program_check(const uint8_t *bytes, size_t len)
{
	if (len == 0 || len > PROGRAM_MAX_BYTES) {
		return false;
	}
	if (bytes[0] == KIND_STEPS) {
		return check_steps(len);
	}
	return bytes[0] == KIND_FORMULA && check_formula(bytes, len);
}

void program_start(struct program_run *r, const uint8_t *bytes, size_t len, random_fn random)
{
	*r = (struct program_run){.bytes = bytes, .len = len, .random = random};
}

/* Not a number gives `low`. */
static float clampf(float x, float low, float high)
{
	return x > low ? (x < high ? x : high) : low;
}

/* Never negative for a positive divisor. */
static float floor_mod(float a, float b)
{
	if (b == 0.0f) {
		return 0.0f;
	}
	if (isinf(b)) {
		return NAN; /* as in the playground */
	}

	float rest = fmodf(a, b);

	return rest != 0.0f && (rest < 0.0f) != (b < 0.0f) ? rest + b : rest;
}

/* C's fminf, fmaxf and powf can answer with a number where JavaScript does not,
 * and fminf and fmaxf may pick either of -0 and 0.
 */
static float min_of(float a, float b)
{
	if (isnan(a) || isnan(b)) {
		return NAN;
	}
	if (a == b) {
		return signbit(a) ? a : b;
	}
	return a < b ? a : b;
}

static float max_of(float a, float b)
{
	if (isnan(a) || isnan(b)) {
		return NAN;
	}
	if (a == b) {
		return signbit(a) ? b : a;
	}
	return a > b ? a : b;
}

static float power(float a, float b)
{
	if (b == 0.0f) {
		return 1.0f; /* powf gives not a number for a signaling one */
	}
	if (isnan(b) || (isinf(b) && fabsf(a) == 1.0f)) {
		return NAN;
	}
	return powf(a, b);
}

static void hsv(float h, float s, float v, float color[3])
{
	static const float offset[3] = {5.0f, 3.0f, 1.0f}; /* red, green, blue */

	h = floor_mod(isfinite(h) ? h : 0.0f, 360.0f) / 60.0f;
	s = clampf(s, 0.0f, 1.0f);
	v = clampf(v, 0.0f, 1.0f);
	for (int i = 0; i < 3; i++) {
		float k = fmodf(offset[i] + h, 6.0f);

		color[i] = v - v * s * clampf(fminf(k, 4.0f - k), 0.0f, 1.0f);
	}
}

/* In double, so that the playground rounds to the very same millisecond. */
static uint32_t to_ms(float seconds)
{
	return (uint32_t)round((double)seconds * 1000);
}

/* Every step ends up here, so that none is too short. */
static void set_times(struct step *out, uint32_t fade_ms, uint32_t hold_ms)
{
	if (fade_ms + hold_ms < STEP_MIN_MS) {
		hold_ms = STEP_MIN_MS - fade_ms;
	}
	out->fade_ms = fade_ms;
	out->hold_ms = hold_ms;
}

/* Runs the formula once: that gives one step. */
static void run_formula(struct program_run *r, float seconds, struct step *out)
{
	/* Two spare places, as a, b and c are read also when an operation takes fewer. */
	float s[PROGRAM_MAX_STACK + 2] = {0};
	float fade = 0.0f, hold = 0.0f;
	int n = 0; /* values on the stack */

	*out = (struct step){0};
	for (size_t i = 1; i < r->len;) {
		uint8_t code = r->bytes[i++];
		const uint8_t *extra = &r->bytes[i];
		const struct op *op = &ops[code];

		n -= op->pops;

		float a = s[n], b = s[n + 1], c = s[n + 2];
		float result = 0.0f;

		switch ((enum opcode)code) {
		case OP_U8: result = extra[0]; break;
		case OP_F32: memcpy(&result, extra, sizeof(result)); break; /* little-endian */
		case OP_LOAD: result = r->vars[extra[0]]; break;
		case OP_STORE: r->vars[extra[0]] = isfinite(a) ? a : 0.0f; break;
		case OP_TIME: result = seconds; break;
		case OP_ADD: result = a + b; break;
		case OP_SUB: result = a - b; break;
		case OP_MUL: result = a * b; break;
		case OP_DIV: result = b == 0.0f ? 0.0f : a / b; break;
		case OP_MOD: result = floor_mod(a, b); break;
		case OP_POW: result = power(a, b); break;
		case OP_NEG: result = -a; break;
		case OP_LT: result = a < b; break;
		case OP_LE: result = a <= b; break;
		case OP_GT: result = a > b; break;
		case OP_GE: result = a >= b; break;
		case OP_EQ: result = a == b; break;
		case OP_NE: result = a != b; break;
		case OP_AND: result = a != 0.0f && b != 0.0f; break;
		case OP_OR: result = a != 0.0f || b != 0.0f; break;
		case OP_NOT: result = a == 0.0f; break;
		case OP_IF: result = a != 0.0f ? b : c; break;
		case OP_SIN: result = sinf(a); break;
		case OP_COS: result = cosf(a); break;
		case OP_EXP: result = expf(a); break;
		case OP_SQRT: result = sqrtf(a); break;
		case OP_ABS: result = fabsf(a); break;
		case OP_FLOOR: result = floorf(a); break;
		case OP_MIN: result = min_of(a, b); break;
		case OP_MAX: result = max_of(a, b); break;
		/* In double and rounded once, as the playground does. */
		case OP_RANDOM: result = (float)(a + ((double)b - a) * r->random()); break;
		case OP_HSV: hsv(a, b, c, out->color); break;
		case OP_RGB:
			out->color[0] = clampf(a, 0.0f, 1.0f);
			out->color[1] = clampf(b, 0.0f, 1.0f);
			out->color[2] = clampf(c, 0.0f, 1.0f);
			break;
		case OP_FADE: fade = clampf(a, 0.0f, MAX_SECONDS); break;
		case OP_HOLD: hold = clampf(a, 0.0f, MAX_SECONDS); break;
		}
		if (op->pushes) {
			s[n++] = result;
		}
		i += op->extra;
	}
	set_times(out, to_ms(fade), to_ms(hold));
}

static uint32_t read_ms(const uint8_t *b)
{
	return b[0] | (uint32_t)b[1] << 8 | (uint32_t)b[2] << 16;
}

/* Reads the next row of a list of colour steps. */
static bool next_row(struct program_run *r, struct step *out)
{
	uint32_t count = (r->len - STEPS_HEADER) / STEP_BYTES;
	uint32_t repeats = r->bytes[1] | r->bytes[2] << 8; /* 0 = forever */

	if (repeats != 0 && r->played >= count * repeats) {
		return false;
	}

	const uint8_t *row = &r->bytes[STEPS_HEADER + STEP_BYTES * (r->played++ % count)];

	for (int i = 0; i < 3; i++) {
		out->color[i] = row[i] / 255.0f;
	}
	set_times(out, read_ms(row + 3), read_ms(row + 6));
	return true;
}

bool program_step(struct program_run *r, uint64_t t_ms, struct step *out)
{
	if (r->bytes[0] == KIND_STEPS) {
		return next_row(r, out);
	}
	/* Divided in double, so that a long run sees the same time as the playground. */
	run_formula(r, (float)((double)t_ms / 1000), out);
	return true;
}
