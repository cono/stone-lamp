/* Used by the page and by the tests. */
const EXAMPLES = {
  steps: {
    'Three colours': 'blue 3 fade 2, red 2 fade 2, yellow 5 fade 2',
    'Hard switch': 'red 1 fade 0, white 1 fade 0 x10',
    'Sunset': '#ff8000 4 fade 6, #ff2000 3 fade 6, #400060 5 fade 6',
  },
  formula: {
    'Breathing': `hsv(30, 0.9, 0.5 + 0.5*sin(t))`,
    'Drifting sea': `hue = 200 + 25*sin(t/3) + 15*sin(t/4.7)
hsv(hue, 0.9, 0.7 + 0.2*sin(t/2.3))`,
    'Heartbeat': `beat = t % 1.2
v = exp(-9*beat) + 0.6*exp(-9*abs(beat - 0.3))
hsv(350, 1, 0.08 + v)`,
    'Candle': `# v is remembered, so each flicker starts from the last one
v = v + 0.2*(random(0.3, 1) - v)
hsv(18 + 14*v, 0.95, v)
hold(0.04)`,
    'Thunderstorm': `flash = if(random(0, 1) < 0.015, 1, flash*0.85)
hsv(225, 0.8 - 0.7*flash, 0.15 + 0.85*flash)
hold(0.04)`,
    'Wanderer': `# picks a colour, glides to it, rests. Wakes the chip least.
hue = (hue + random(60, 180)) % 360
hsv(hue, 0.9, random(0.4, 1))
fade(random(1, 4))
hold(random(0.5, 2))`,
    'State machine': `# 0 = ember, 1 = flare, 2 = cool down
state = if(state == 0, random(0, 1) < 0.4, (state + 1) % 3)
hsv(if(state == 2, 280, 15 + 25*state), 1, if(state == 1, 1, 0.3))
fade(if(state == 1, 0.2, 1.5))
hold(if(state == 1, 0.3, 0.5))`,
  },
};
if (typeof module !== 'undefined') module.exports = EXAMPLES;
