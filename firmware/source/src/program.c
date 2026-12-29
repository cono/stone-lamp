#include "program.h"

#include <string.h>
#include <strings.h>

#define FADE_TICK_MS 20
#define DEFAULT_FADE_MS 1000
#define MAX_TIME_MS 3600000 /* one hour */

static const struct {
	const char *name;
	struct rgb color;
} names[] = {
	{"red", {255, 0, 0}},      {"orange", {255, 110, 0}}, {"yellow", {255, 190, 0}},
	{"green", {0, 255, 0}},    {"cyan", {0, 255, 255}},   {"blue", {0, 0, 255}},
	{"purple", {160, 0, 255}}, {"pink", {255, 60, 140}},  {"white", {255, 255, 255}},
	{"black", {0, 0, 0}},
};

size_t program_size(const struct program *p)
{
	return offsetof(struct program, steps) + p->count * sizeof(struct step);
}

static uint64_t cycle_ms(const struct program *p)
{
	uint64_t total = 0;

	for (int i = 0; i < p->count; i++) {
		total += p->steps[i].hold_ms + p->steps[i].fade_ms;
	}
	return total;
}

bool program_valid(const struct program *p, size_t len)
{
	return len >= offsetof(struct program, steps) && p->count >= 1 &&
	       p->count <= PROGRAM_MAX_STEPS && len == program_size(p) && cycle_ms(p) > 0;
}

/* Copies the next word in lower case. "," and "->" and ";" count as the word ",". */
static bool next_word(const char **text, char *word, size_t size)
{
	const char *s = *text;
	size_t n = 0;

	while (*s == ' ' || *s == '\t') {
		s++;
	}
	if (*s == '\0') {
		*text = s;
		return false;
	}
	if (*s == ',' || *s == ';' || (s[0] == '-' && s[1] == '>')) {
		*text = s + (*s == '-' ? 2 : 1);
		strcpy(word, ",");
		return true;
	}
	while (*s != '\0' && strchr(" \t,;", *s) == NULL && !(s[0] == '-' && s[1] == '>')) {
		if (n < size - 1) {
			word[n++] = (*s >= 'A' && *s <= 'Z') ? *s + 32 : *s;
		}
		s++;
	}
	word[n] = '\0';
	*text = s;
	return true;
}

/* "3", "0.5" or "3s", in seconds. */
static bool parse_seconds(const char *s, uint32_t *ms)
{
	uint32_t whole = 0, part = 0, scale = 100;
	bool digits = false;

	for (; *s >= '0' && *s <= '9'; s++) {
		whole = whole * 10 + (*s - '0');
		digits = true;
		if (whole > MAX_TIME_MS / 1000) {
			return false;
		}
	}
	if (*s == '.') {
		for (s++; *s >= '0' && *s <= '9'; s++) {
			part += (*s - '0') * scale;
			scale /= 10;
			digits = true;
		}
	}
	if (*s == 's') {
		s++;
	}
	*ms = whole * 1000 + part;
	return digits && *s == '\0' && *ms <= MAX_TIME_MS;
}

static bool parse_color(const char *s, struct rgb *c)
{
	if (s[0] == '#' && strlen(s) == 7) {
		uint32_t v = 0;

		for (s++; *s != '\0'; s++) {
			int d = (*s >= '0' && *s <= '9')   ? *s - '0'
				: (*s >= 'a' && *s <= 'f') ? *s - 'a' + 10
							   : -1;
			if (d < 0) {
				return false;
			}
			v = v * 16 + d;
		}
		*c = (struct rgb){v >> 16, v >> 8, v};
		return true;
	}
	for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
		if (strcasecmp(s, names[i].name) == 0) {
			*c = names[i].color;
			return true;
		}
	}
	return false;
}

/* "x10": how many times to play the whole program. */
static bool parse_repeats(const char *s, uint16_t *out)
{
	uint32_t v = 0;

	if (*s++ != 'x' || *s == '\0') {
		return false;
	}
	for (; *s >= '0' && *s <= '9'; s++) {
		v = v * 10 + (*s - '0');
		if (v > UINT16_MAX) {
			return false;
		}
	}
	*out = v;
	return *s == '\0' && v > 0;
}

const char *program_parse(const char *text, struct program *out)
{
	char word[16];
	bool more = next_word(&text, word, sizeof(word));

	memset(out, 0, sizeof(*out));
	while (more) {
		struct step *step = &out->steps[out->count];

		if (strcmp(word, ",") == 0) {
			more = next_word(&text, word, sizeof(word));
			continue;
		}
		if (out->count > 0 && parse_repeats(word, &out->repeats)) {
			if (next_word(&text, word, sizeof(word))) {
				return "x10 must be the last word";
			}
			break;
		}
		if (out->count == PROGRAM_MAX_STEPS) {
			return "Too many steps, 32 is the most";
		}
		if (!parse_color(word, &step->color)) {
			return "I don't know that colour";
		}
		if (!next_word(&text, word, sizeof(word)) ||
		    !parse_seconds(word, &step->hold_ms)) {
			return "Write seconds after each colour, like: blue 3";
		}
		step->fade_ms = DEFAULT_FADE_MS;
		out->count++;

		more = next_word(&text, word, sizeof(word));
		if (more && strcmp(word, "fade") == 0) {
			if (!next_word(&text, word, sizeof(word)) ||
			    !parse_seconds(word, &step->fade_ms)) {
				return "Write seconds after fade, like: fade 2";
			}
			more = next_word(&text, word, sizeof(word));
		}
	}
	if (out->count == 0) {
		return "Write at least one colour, like: play blue 3";
	}
	if (cycle_ms(out) == 0) {
		return "The program lasts 0 seconds";
	}
	return NULL;
}

static uint8_t mix(uint8_t from, uint8_t to, uint32_t t, uint32_t length)
{
	return from + ((int64_t)to - from) * t / length;
}

bool program_color(const struct program *p, uint64_t t_ms, struct rgb *out, uint32_t *next_ms)
{
	uint64_t total = cycle_ms(p);
	uint64_t t = t_ms % total;

	if (p->repeats != 0 && t_ms / total >= p->repeats) {
		return false;
	}
	for (int i = 0; i < p->count; i++) {
		const struct step *s = &p->steps[i];
		struct rgb to = p->steps[(i + 1) % p->count].color;

		if (t < s->hold_ms) {
			*out = s->color;
			*next_ms = s->hold_ms - t;
			return true;
		}
		t -= s->hold_ms;
		if (t < s->fade_ms) {
			out->r = mix(s->color.r, to.r, t, s->fade_ms);
			out->g = mix(s->color.g, to.g, t, s->fade_ms);
			out->b = mix(s->color.b, to.b, t, s->fade_ms);
			*next_ms = s->fade_ms - t < FADE_TICK_MS ? s->fade_ms - t : FADE_TICK_MS;
			return true;
		}
		t -= s->fade_ms;
	}
	return false; /* not reached: t is below the total */
}

struct rgb rainbow(uint32_t position)
{
	uint8_t up = position % 256, down = 255 - up;

	switch ((position / 256) % 6) {
	case 0:
		return (struct rgb){255, up, 0};
	case 1:
		return (struct rgb){down, 255, 0};
	case 2:
		return (struct rgb){0, 255, up};
	case 3:
		return (struct rgb){0, down, 255};
	case 4:
		return (struct rgb){up, 0, 255};
	default:
		return (struct rgb){255, 0, down};
	}
}
