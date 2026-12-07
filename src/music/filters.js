'use strict';

/**
 * FFmpeg audio DSP filters for a Discord music bot.
 *
 * Every filter string is generated from DSP formulas instead of hand-typed
 * magic numbers:
 *
 *  - EQ filters are built from biquad sections (RBJ cookbook). The module
 *    evaluates the real combined frequency response, finds the peak boost,
 *    and inserts a matching pre-amp cut so boosts don't slam into the limiter.
 *  - High/low-pass filters use Butterworth Q values (maximally flat).
 *  - Pitch/speed effects resample to 48 kHz FIRST, so they are correct no
 *    matter what sample rate the source stream has.
 *  - Reverb tap gains follow an RT60 decay law: g = wet * 10^(-3 * t / RT60),
 *    with prime-ish delays to avoid comb-filter coloration, and gain-staged
 *    so aecho never hard-clips internally.
 *
 * Note: Track.js automatically appends alimiter=limit=0.95:attack=5:release=50
 * whenever an active filter is applied (final safety net against clipping).
 *
 * Requires FFmpeg 4.x or newer.
 */

const SAMPLE_RATE = 48000;

// How much of the EQ's peak boost the pre-amp cancels (0 = none, 1 = all).
// 1.0 is perfectly clip-safe but sounds quiet, because real music rarely has
// full-scale energy exactly at the boosted frequency. 0.6 is a good balance.
const HEADROOM_COMPENSATION = 0.6;

// ─────────────────────────── math helpers ───────────────────────────

const dbToLin = (db) => 10 ** (db / 20);
const linToDb = (x) => 20 * Math.log10(x);
const semitones = (ratio) => 12 * Math.log2(ratio);
const num = (x, digits = 4) => String(Number(x.toFixed(digits)));

/** Butterworth Q values for each biquad stage of an even-order filter. */
function butterworthQs(order) {
  const qs = [];
  for (let k = 1; k <= Math.floor(order / 2); k++) {
    qs.push(1 / (2 * Math.sin((Math.PI * (2 * k - 1)) / (2 * order))));
  }
  return qs; // order 2 -> [0.7071], order 4 -> [1.3066, 0.5412]
}

// ─────────────────────── EQ section constructors ───────────────────────

const peak = (f, gain, q = 1) => ({ type: 'peak', f, gain, q });
const lowShelf = (f, gain, q = 0.707) => ({ type: 'lowshelf', f, gain, q });
const highShelf = (f, gain, q = 0.707) => ({ type: 'highshelf', f, gain, q });
const highPass = (f, order = 2) =>
  butterworthQs(order).map((q) => ({ type: 'highpass', f, gain: 0, q }));
const lowPass = (f, order = 2) =>
  butterworthQs(order).map((q) => ({ type: 'lowpass', f, gain: 0, q }));

// ───────────────────── biquad math (frequency response) ─────────────────────

function coefficients({ type, f, gain, q }) {
  const w0 = (2 * Math.PI * f) / SAMPLE_RATE;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const A = 10 ** (gain / 40);
  const beta = 2 * Math.sqrt(A) * alpha;

  switch (type) {
    case 'peak':
      return { b0: 1 + alpha * A, b1: -2 * cosW, b2: 1 - alpha * A,
               a0: 1 + alpha / A, a1: -2 * cosW, a2: 1 - alpha / A };
    case 'lowshelf':
      return { b0: A * ((A + 1) - (A - 1) * cosW + beta),
               b1: 2 * A * ((A - 1) - (A + 1) * cosW),
               b2: A * ((A + 1) - (A - 1) * cosW - beta),
               a0: (A + 1) + (A - 1) * cosW + beta,
               a1: -2 * ((A - 1) + (A + 1) * cosW),
               a2: (A + 1) + (A - 1) * cosW - beta };
    case 'highshelf':
      return { b0: A * ((A + 1) + (A - 1) * cosW + beta),
               b1: -2 * A * ((A - 1) + (A + 1) * cosW),
               b2: A * ((A + 1) + (A - 1) * cosW - beta),
               a0: (A + 1) - (A - 1) * cosW + beta,
               a1: 2 * ((A - 1) - (A + 1) * cosW),
               a2: (A + 1) - (A - 1) * cosW - beta };
    case 'highpass':
      return { b0: (1 + cosW) / 2, b1: -(1 + cosW), b2: (1 + cosW) / 2,
               a0: 1 + alpha, a1: -2 * cosW, a2: 1 - alpha };
    case 'lowpass':
      return { b0: (1 - cosW) / 2, b1: 1 - cosW, b2: (1 - cosW) / 2,
               a0: 1 + alpha, a1: -2 * cosW, a2: 1 - alpha };
    default:
      throw new Error(`Unknown EQ section type: ${type}`);
  }
}

/** |H(e^jw)| in dB for one biquad at frequency f. */
function magnitudeDb(c, f) {
  const w = (2 * Math.PI * f) / SAMPLE_RATE;
  const nr = c.b0 + c.b1 * Math.cos(w) + c.b2 * Math.cos(2 * w);
  const ni = -(c.b1 * Math.sin(w) + c.b2 * Math.sin(2 * w));
  const dr = c.a0 + c.a1 * Math.cos(w) + c.a2 * Math.cos(2 * w);
  const di = -(c.a1 * Math.sin(w) + c.a2 * Math.sin(2 * w));
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

/** Highest gain (dB) of the combined cascade across 20 Hz – 20 kHz. */
function peakGainDb(sections) {
  const coeffs = sections.map(coefficients);
  const points = 480;
  let max = -Infinity;
  for (let i = 0; i < points; i++) {
    const f = 20 * 1000 ** (i / (points - 1)); // log-spaced 20 Hz -> 20 kHz
    const total = coeffs.reduce((sum, c) => sum + magnitudeDb(c, f), 0);
    if (total > max) max = total;
  }
  return max;
}

function sectionToFfmpeg({ type, f, gain, q }) {
  const g = num(gain, 2);
  const w = num(q, 4);
  switch (type) {
    case 'peak':      return `equalizer=f=${f}:t=q:w=${w}:g=${g}`;
    case 'lowshelf':  return `bass=f=${f}:t=q:w=${w}:g=${g}`;
    case 'highshelf': return `treble=f=${f}:t=q:w=${w}:g=${g}`;
    case 'highpass':  return `highpass=f=${f}:p=2:t=q:w=${w}`;
    case 'lowpass':   return `lowpass=f=${f}:p=2:t=q:w=${w}`;
    default: throw new Error(`Unknown EQ section type: ${type}`);
  }
}

/** Builds an EQ chain with an automatic, math-derived headroom pre-amp. */
function eq(...sections) {
  const flat = sections.flat();
  const boostDb = peakGainDb(flat);
  const preampDb = boostDb > 0.1 ? -boostDb * HEADROOM_COMPENSATION : 0;
  const chain = flat.map(sectionToFfmpeg);
  if (preampDb) chain.unshift(`volume=${num(preampDb, 2)}dB`);
  return chain.join(',');
}

// ───────────────────────── time-domain effects ─────────────────────────

/**
 * Tape-style speed + pitch change (like speeding up a record).
 * Resamples to 48 kHz first so asetrate is right for ANY source rate.
 */
const tape = (ratio) =>
  `aresample=${SAMPLE_RATE},asetrate=${Math.round(SAMPLE_RATE * ratio)},aresample=${SAMPLE_RATE}`;

/**
 * Multi-tap reverb using aecho.
 *  - tap gain follows the RT60 law: g = wet * 10^(-3 * t / RT60)
 *  - out_gain = 1 / (in_gain + sum of tap gains): aecho hard-clips
 *    internally, so this guarantees it can never exceed full scale.
 *  - a trailing volume stage restores RMS-neutral loudness.
 */
function reverb({ delays, rt60, wet }) {
  const inGain = 1;
  const decays = delays.map((ms) => wet * 10 ** ((-3 * (ms / 1000)) / rt60));
  const outGain = 1 / (inGain + decays.reduce((a, d) => a + d, 0));
  const rms = Math.sqrt(inGain ** 2 + decays.reduce((a, d) => a + d * d, 0));
  const makeupDb = -linToDb(outGain * rms);
  return (
    `aecho=${inGain}:${num(outGain)}:${delays.join('|')}:${decays.map((d) => num(d)).join('|')},` +
    `volume=${num(makeupDb, 2)}dB`
  );
}

/** Downward compressor via compand, written as threshold / ratio / makeup. */
function compressor({ thresholdDb, ratio, makeupDb, attack = 0.02, release = 0.3, knee = 6 }) {
  const outAt0dB = thresholdDb - thresholdDb / ratio + makeupDb;
  return (
    `compand=attacks=${attack}:decays=${release}:` +
    `points=-90/${num(-90 + makeupDb, 1)}|${thresholdDb}/${num(thresholdDb + makeupDb, 1)}|0/${num(outAt0dB, 2)}:` +
    `soft-knee=${knee}`
  );
}

// ───────────────────────────── filter presets ─────────────────────────────

const RATE = { slowedReverb: 0.88, vaporwave: 0.85, nightcore: 1.25, daycore: 0.9 };
const st = (ratio) => `${semitones(ratio) > 0 ? '+' : ''}${semitones(ratio).toFixed(1)} st`;

const AUDIO_FILTERS = {
  off: {
    name: 'Normal (Direct)',
    emoji: '🎵',
    description: 'Clean, original stream',
    ffmpeg: null,
    speedFactor: 1.0,
    cpuLoad: 'Very Low'
  },

  bassboost: {
    name: 'Bass Boost',
    emoji: '🔊',
    description: 'Tight low-end lift: +5 dB shelf at 100 Hz plus a +4 dB punch at 60 Hz',
    ffmpeg: eq(lowShelf(100, 5, 0.6), peak(60, 4, 0.9)),
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  subbass: {
    name: 'Deep Sub-Bass (Car Audio)',
    emoji: '🚗',
    description: 'Heavy 40–80 Hz rumble with an infrasonic filter to protect speakers',
    ffmpeg: eq(highPass(28, 2), lowShelf(80, 7, 0.5), peak(48, 5, 1.1)),
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  crystal: {
    name: 'Crystal Hi-Fi Clarity',
    emoji: '💎',
    description: 'Mud cut at 300 Hz, presence at 3.5 kHz, and 9 kHz studio air',
    ffmpeg: eq(
      peak(300, -1.5, 1.0),
      lowShelf(100, 2, 0.7),
      peak(3500, 2.5, 0.9),
      highShelf(9000, 3.5, 0.7)
    ),
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  vocal: {
    name: 'Studio Vocal Boost',
    emoji: '🎤',
    description: 'Removes rumble and mud, adds 3.2 kHz presence and a touch of air',
    ffmpeg: eq(
      highPass(90, 2),
      peak(250, -2.5, 1.2),
      peak(3200, 3.5, 1.0),
      highShelf(10000, 2, 0.7)
    ),
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  karaoke: {
    name: 'Karaoke / Instrumental',
    emoji: '🎶',
    description: 'Cuts the center channel by 30 dB, where lead vocals usually sit',
    // Mid level -30 dB, side level +3 dB to make up for the lost energy.
    ffmpeg: `stereotools=mlev=${num(dbToLin(-30))}:slev=${num(dbToLin(3))}`,
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  '8d': {
    name: '8D Spatial Surround',
    emoji: '🎧',
    description: 'Sound rotates around your head every 8 seconds',
    // offset_r = 0.5 puts the right channel half a cycle out of phase with the
    // left, which is what makes the sound pan. Without it both ears pulse
    // together and you only get a tremolo.
    ffmpeg:
      `apulsator=mode=sine:hz=${num(1 / 8)}:amount=0.85:offset_l=0:offset_r=0.5,` +
      reverb({ delays: [29, 47, 71], rt60: 0.8, wet: 0.18 }),
    speedFactor: 1.0,
    cpuLoad: 'Medium'
  },

  stereo: {
    name: 'Wide Stereo Stage',
    emoji: '🌌',
    description: 'Widens the side channel by 4 dB for a bigger soundstage',
    // Side gain 1.6 = +4.1 dB. The -1.5 dB pre-gain covers the worst case.
    ffmpeg: `volume=-1.5dB,extrastereo=m=${num(dbToLin(4.1), 2)}:c=0`,
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  concert: {
    name: 'Concert Hall / Stadium',
    emoji: '🏟️',
    description: 'Large hall acoustics: 1.8 s decay with early reflections',
    ffmpeg:
      reverb({ delays: [31, 53, 79, 113, 149, 197], rt60: 1.8, wet: 0.28 }) +
      ',' +
      eq(highShelf(8000, -2.5, 0.7)),
    speedFactor: 1.0,
    cpuLoad: 'Medium'
  },

  slowed_reverb: {
    name: 'Slowed + Reverb',
    emoji: '🌙',
    description: `${RATE.slowedReverb}x speed (${st(RATE.slowedReverb)}) with a lush 2.4 s reverb`,
    ffmpeg:
      tape(RATE.slowedReverb) +
      ',' +
      reverb({ delays: [41, 67, 97, 139, 191, 251, 331, 433, 577], rt60: 2.4, wet: 0.28 }) +
      ',' +
      eq(highShelf(7000, -2, 0.7)),
    speedFactor: RATE.slowedReverb,
    cpuLoad: 'Medium'
  },

  vaporwave: {
    name: 'Vaporwave',
    emoji: '🌆',
    description: `${RATE.vaporwave}x speed (${st(RATE.vaporwave)}), softened highs, hazy reverb`,
    ffmpeg:
      tape(RATE.vaporwave) +
      ',' +
      eq(lowPass(9000, 2)) +
      ',' +
      reverb({ delays: [37, 61, 89, 131, 179, 239], rt60: 1.6, wet: 0.25 }),
    speedFactor: RATE.vaporwave,
    cpuLoad: 'Medium'
  },

  nightcore: {
    name: 'Nightcore',
    emoji: '⚡',
    description: `${RATE.nightcore}x speed and pitch (${st(RATE.nightcore)})`,
    ffmpeg: tape(RATE.nightcore),
    speedFactor: RATE.nightcore,
    cpuLoad: 'Low'
  },

  daycore: {
    name: 'Daycore',
    emoji: '🌊',
    description: `${RATE.daycore}x speed (${st(RATE.daycore)}), deeper and heavier, no echo`,
    ffmpeg: tape(RATE.daycore),
    speedFactor: RATE.daycore,
    cpuLoad: 'Low'
  },

  lofi: {
    name: 'Lo-Fi Chill & Warmth',
    emoji: '☕',
    description: 'Band-limited 120 Hz – 4 kHz, warm low-mids, slow tape wobble',
    ffmpeg:
      eq(highPass(120, 2), lowPass(4000, 2), peak(250, 2, 0.8)) +
      ',vibrato=f=0.6:d=0.1',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  soft: {
    name: 'Soft / Late Night',
    emoji: '🕯️',
    description: '3:1 compression above -26 dB with soft highs, so quiet parts rise and loud parts fall',
    ffmpeg:
      eq(highShelf(6000, -3, 0.7)) +
      ',' +
      compressor({ thresholdDb: -26, ratio: 3, makeupDb: 6 }),
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  vibrato: {
    name: 'Dreamy Vibrato',
    emoji: '✨',
    description: 'Smooth 5 Hz pitch modulation',
    ffmpeg: 'vibrato=f=5.0:d=0.4',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  outside_club: {
    name: 'Outside the Club',
    emoji: '🚪',
    description: 'Muffled wall occlusion with heavy sub-bass and distant hall decay',
    ffmpeg:
      eq(lowPass(260, 4), lowShelf(75, 8, 0.6)) +
      ',' +
      reverb({ delays: [43, 73, 113, 167], rt60: 2.0, wet: 0.35 }),
    speedFactor: 1.0,
    cpuLoad: 'Medium'
  },

  car_cabin: {
    name: 'Car Cabin Audio',
    emoji: '🚘',
    description: 'Tight car interior acoustics with punchy dashboard bass',
    ffmpeg:
      eq(highPass(30, 2), lowShelf(85, 6, 0.6), peak(220, -2, 1.0), peak(3000, 1.5, 0.9)) +
      ',' +
      reverb({ delays: [11, 19, 29], rt60: 0.35, wet: 0.12 }),
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },

  next_room: {
    name: 'Next Room / Hallway',
    emoji: '🏠',
    description: 'Sounds like the music is playing from another room down the hall',
    ffmpeg:
      eq(highPass(90, 2), lowPass(550, 2)) +
      ',' +
      reverb({ delays: [37, 67, 109], rt60: 1.4, wet: 0.3 }),
    speedFactor: 1.0,
    cpuLoad: 'Medium'
  }
};

module.exports = { AUDIO_FILTERS };
