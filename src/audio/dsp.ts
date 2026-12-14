/**
 * Pure audio-analysis math: plain numbers and typed arrays in, numbers out.
 * No Web Audio, no DOM, no Three.js, so every function here can be unit-tested
 * in Node (see dsp.test.ts).
 */

/** Default range of the log bands: about the lowest note of a kick drum up to where most MP3s cut off. */
export const BAND_MIN_HZ = 30;
export const BAND_MAX_HZ = 16000;

// ── Bins ↔ Hz ────────────────────────────────────────────────────────────────

/**
 * Centre frequency of FFT bin `bin`. Bins are evenly spaced: bin k sits at
 * k × binHz, where binHz = sampleRate / fftSize. Bin 0 is "0 Hz" (the DC
 * offset: the signal's average value, not a pitch).
 */
export function binToFrequency(bin: number, sampleRate: number, fftSize: number): number {
  return (bin * sampleRate) / fftSize;
}

/**
 * The bin whose centre is nearest to `hz`, clamped to the usable bins
 * 1 … fftSize/2 − 1. We skip bin 0 (DC): it says nothing about sound you can
 * hear, and some sources (a microphone, a badly-mastered file) put a constant
 * offset there that would look like permanent bass.
 */
export function frequencyToBin(hz: number, sampleRate: number, fftSize: number): number {
  const bin = Math.round((hz * fftSize) / sampleRate);
  return Math.min(fftSize / 2 - 1, Math.max(1, bin));
}

// ── Log-spaced bands ─────────────────────────────────────────────────────────

/**
 * `count + 1` band edges from fMin to fMax, spaced by a constant RATIO:
 * f_k = fMin · (fMax / fMin)^(k / count).
 *
 * Why log spacing: we hear pitch as ratios. Every octave doubles the
 * frequency (55 → 110 → 220 Hz), so 20–40 Hz is as wide musically as
 * 8–16 kHz. Equal-ratio bands give each band the same musical interval
 * (30 Hz–16 kHz is ~9 octaves; 64 bands ≈ 1.7 semitones each), so the bass
 * gets about a third of the bands instead of the ~1% of bins it gets on a
 * linear axis.
 *
 * Allocates: call it when the layout changes, not every frame.
 */
export function logBandEdges(count: number, fMin = BAND_MIN_HZ, fMax = BAND_MAX_HZ): Float64Array {
  if (!Number.isInteger(count) || count < 1) throw new RangeError(`band count must be a positive integer, got ${count}`);
  if (!(fMin > 0 && fMax > fMin)) throw new RangeError(`need 0 < fMin < fMax, got ${fMin}, ${fMax}`);
  const edges = new Float64Array(count + 1);
  const ratio = fMax / fMin;
  for (let k = 0; k <= count; k++) edges[k] = fMin * ratio ** (k / count);
  edges[count] = fMax; // exact, despite floating-point rounding in the power
  return edges;
}

/** Bin ranges for N bands: band i reads bins start[i] ≤ b < end[i]. */
export interface BinRanges {
  readonly start: Uint32Array;
  readonly end: Uint32Array;
}

/**
 * Maps band edges (in Hz) to FFT bin ranges. Each bin goes to the band whose
 * edges contain its centre, and every band gets at least one bin.
 *
 * The frequency-resolution trade-off: bins are binHz wide (21.5 Hz at
 * fftSize 2048 and 44.1 kHz), but the lowest log bands are only a few Hz wide
 * (30–33 Hz for 64 bands). A band narrower than a bin has no bin of its own,
 * so this function hands neighbouring narrow bands the SAME bin (the range
 * is only guaranteed to be non-empty). To tell them apart, bandSamplers()
 * also reports the band centre as a fractional bin, which sampleBand() can
 * interpolate. A larger fftSize makes bins narrower and fixes this properly,
 * at the cost of latency: the FFT needs fftSize samples, so 8192 at 44.1 kHz
 * analyses the last 186 ms and smears quick hits over that window.
 *
 * Allocates: call it when the layout changes, not every frame.
 */
export function bandBinRanges(edges: ArrayLike<number>, sampleRate: number, fftSize: number): BinRanges {
  const count = Math.max(0, edges.length - 1);
  const binCount = fftSize / 2;
  const start = new Uint32Array(count);
  const end = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const s = frequencyToBin(edges[i], sampleRate, fftSize);
    // Exclusive end: the bin nearest the upper edge belongs to the next band.
    const e = Math.max(s + 1, frequencyToBin(edges[i + 1], sampleRate, fftSize));
    start[i] = s;
    end[i] = Math.min(e, binCount);
  }
  return { start, end };
}

/** How a band that spans several bins is reduced to one number. */
export type BandSampling = 'mean' | 'max';

/** Per-band sampling plan: bin ranges plus a fractional centre and a narrow flag. */
export interface BandSamplers extends BinRanges {
  /** Band centre as a fractional bin index (geometric mean of the edges ÷ binHz), within [1, fftSize/2 − 1]. */
  readonly center: Float64Array;
  /** 1 if the band is narrower than two bins, so it is interpolated instead of averaged. */
  readonly narrow: Uint8Array;
}

/**
 * Plans how to read each band out of a spectrum. Wide bands (two or more bins)
 * reduce their bin range with mean or max. Narrow bands (< 2 bins wide) have
 * too little data for that, so they linearly interpolate at their centre: two
 * adjacent narrow bands then read slightly different points on the curve
 * instead of copying one shared bin. The centre uses the geometric mean of
 * the edges, the midpoint of a band on a log axis, and never lands on DC.
 *
 * Allocates: call it when the layout changes, not every frame.
 */
export function bandSamplers(edges: ArrayLike<number>, sampleRate: number, fftSize: number): BandSamplers {
  const { start, end } = bandBinRanges(edges, sampleRate, fftSize);
  const count = start.length;
  const binHz = sampleRate / fftSize;
  const center = new Float64Array(count);
  const narrow = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const lo = edges[i];
    const hi = edges[i + 1];
    center[i] = Math.min(fftSize / 2 - 1, Math.max(1, Math.sqrt(lo * hi) / binHz));
    narrow[i] = hi - lo < 2 * binHz ? 1 : 0;
  }
  return { start, end, center, narrow };
}

/** `data` at a fractional index, blending the two nearest entries (index clamped to the array). */
export function interpolate(data: ArrayLike<number>, index: number): number {
  const last = data.length - 1;
  if (last < 0) return 0;
  const i = Math.min(last, Math.max(0, index));
  const i0 = Math.floor(i);
  const i1 = Math.min(last, i0 + 1);
  const t = i - i0;
  return data[i0] * (1 - t) + data[i1] * t;
}

/**
 * Reads band `i` out of `data` (a byte or dB spectrum). Narrow bands are
 * interpolated at their centre. Wide bands use `mode`: 'mean' averages the
 * bins, 'max' takes the loudest. Max is how classic analyzers draw wide
 * bands: a single tone reaches its full height instead of being averaged
 * down with the quiet bins around it. No allocation.
 */
export function sampleBand(data: ArrayLike<number>, s: BandSamplers, i: number, mode: BandSampling): number {
  if (s.narrow[i] === 1) return interpolate(data, s.center[i]);
  return mode === 'max' ? maxRange(data, s.start[i], s.end[i]) : averageRange(data, s.start[i], s.end[i]);
}

// ── Reducing arrays to numbers ───────────────────────────────────────────────

/** Mean of data[start … end − 1]; 0 for an empty range. */
export function averageRange(data: ArrayLike<number>, start: number, end: number): number {
  if (end <= start) return 0;
  let sum = 0;
  for (let i = start; i < end; i++) sum += data[i];
  return sum / (end - start);
}

/** Largest value in data[start … end − 1]; 0 for an empty range. */
export function maxRange(data: ArrayLike<number>, start: number, end: number): number {
  if (end <= start) return 0;
  let max = data[start];
  for (let i = start + 1; i < end; i++) if (data[i] > max) max = data[i];
  return max;
}

/** Decibels → linear amplitude: 0 dB = 1, −6 dB ≈ 0.5, −20 dB = 0.1, −Infinity dB = 0. */
export function dbToAmplitude(db: number): number {
  return 10 ** (db / 20);
}

/**
 * Mean LINEAR amplitude of the dB values db[start … end − 1], relative to
 * `refDb` (a bin at refDb counts as 1). Use it on getFloatFrequencyData output.
 *
 * Why convert back from dB: decibels are a log scale, where a big jump in
 * loudness is only a small shift (a kick doubling the bass amplitude adds
 * 6 dB, which moves a 0–255 byte by only ~9%). Ratios like "35% above average"
 * only mean something on a linear scale.
 */
export function averageAmplitude(db: ArrayLike<number>, start: number, end: number, refDb = 0): number {
  if (end <= start) return 0;
  let sum = 0;
  for (let i = start; i < end; i++) sum += dbToAmplitude(db[i] - refDb);
  return sum / (end - start);
}

/**
 * Root mean square: the "average size" of a waveform, ignoring sign (a plain
 * mean of a wave that swings ±1 would be ~0). A sine of amplitude A has
 * RMS A/√2. Music usually sits around 0.05–0.3.
 */
export function rms(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / n);
}

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/**
 * Where `value` sits between `floor` (→ 0) and `full` (→ 1), clamped to 0..1.
 * Use it to stretch the part of a range you care about over the whole 0..1:
 * if a signal only ever wanders between 0.3 and 0.6, remap01(x, 0.3, 0.6)
 * turns that into 0..1 and ignores everything below and above.
 *
 * If `full` ≤ `floor` there is no range to stretch over, so it becomes a step
 * (1 at or above `full`, else 0) instead of dividing by zero.
 */
export function remap01(value: number, floor: number, full: number): number {
  if (full <= floor) return value >= full ? 1 : 0;
  return clamp01((value - floor) / (full - floor));
}

// ── Smoothing over time ──────────────────────────────────────────────────────

/**
 * Moves `current` toward `target`, frame-rate independently.
 *
 * The common per-frame version, `current += (target − current) · 0.1`,
 * converges twice as fast at 120 fps as at 60 fps, because it runs twice as
 * often. Exponential decay is defined over TIME instead: after t seconds the
 * remaining gap has shrunk by e^(−λ·t). So in a frame of dt seconds we close
 * the fraction 1 − e^(−λ·dt). Because e^(−λa)·e^(−λb) = e^(−λ(a+b)), any split
 * of the same time into frames lands in the same place.
 *
 * λ (lambda, per second) sets the speed: after 1/λ s it is 63% of the way
 * there, and its half-life is ln 2 / λ (λ = 6 → about 0.12 s).
 */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/**
 * `damp` with separate speeds for rising (attack) and falling (release), like
 * a VU meter. A fast attack shows a hit the moment it lands (the eye notices
 * a late onset); a slower release lets bars fall smoothly instead of
 * flickering with every bit of noise.
 */
export function dampAttackRelease(current: number, target: number, attack: number, release: number, dt: number): number {
  return damp(current, target, target > current ? attack : release, dt);
}

// ── Beat detection ───────────────────────────────────────────────────────────

export interface BeatDetectorOptions {
  /** A beat needs energy > average × threshold. */
  threshold: number;
  /** …and energy > floor (same units as the energy you feed in). */
  floor: number;
  /** …and at least this many seconds since the previous beat. */
  cooldown: number;
  /** Speed (λ, per second) of the running average. 1 → it remembers about the last second. */
  averageLambda: number;
  /** Speed (λ, per second) at which `pulse` decays from 1 toward 0. */
  pulseLambda: number;
}

export const BEAT_DEFAULTS: Readonly<BeatDetectorOptions> = {
  // A kick roughly doubles the bass amplitude for a moment; 1.35 (+2.6 dB)
  // catches that but ignores the smaller wobble of sustained bass notes.
  threshold: 1.35,
  // FeatureExtractor feeds amplitude relative to the fast analyser's maxDecibels,
  // so 0.15 is ~16 dB below the top of the HUD's spectrum. The faint leak of
  // hi-hat clicks into the low bins (~−80 dB → ~0.003) is far below it, so
  // near-silence plus hats can't fire beats.
  floor: 0.15,
  // At most 4 beats/s (240 BPM): fast enough not to swallow real beats
  // (0.5 s apart at 120 BPM), slow enough to ignore a kick's own wobble.
  cooldown: 0.25,
  averageLambda: 1,
  // Half-life ≈ 0.12 s: a clear flash that is ~5% by the next beat at 120 BPM.
  pulseLambda: 6,
};

/**
 * Energy-based onset detector, meant for the bass energy of each frame.
 *
 * - It compares against a running AVERAGE, not a fixed level, because "loud"
 *   is relative: a kick in a quiet intro and one in a loud chorus differ a
 *   lot in absolute energy, but both jump well above what came just before.
 * - The FLOOR stops it from firing in near-silence, where any tiny noise is
 *   "35% above an average of almost nothing".
 * - It fires on the RISING EDGE (the frame the energy first crosses the
 *   trigger level), so a spike lasting several frames counts once, and a
 *   sudden step up to a louder section counts once rather than repeatedly
 *   until the average catches up.
 * - The COOLDOWN caps the rate, so a kick's decay wobbling back across the
 *   trigger level doesn't fire a second beat.
 *
 * Feed it RAW energy, before any smoothing: smoothing flattens and delays the
 * spike, which both shrinks the jump above the average and makes beats late.
 * And feed it a LINEAR quantity (amplitude or power), not decibels: on a log
 * scale "× threshold" doesn't mean a fixed jump in loudness (see averageAmplitude).
 */
export class BeatDetector implements BeatDetectorOptions {
  threshold: number;
  floor: number;
  cooldown: number;
  averageLambda: number;
  pulseLambda: number;

  /** Slow running average of the input. */
  average = 0;
  /** 1 on a beat, then decays toward 0. Easier to animate with than a boolean. */
  pulse = 0;
  /** Beats detected since construction or reset(). */
  count = 0;

  private sinceBeat = Infinity;
  private wasAbove = false;
  private primed = false;

  constructor(options: Partial<BeatDetectorOptions> = {}) {
    const o = { ...BEAT_DEFAULTS, ...options };
    this.threshold = o.threshold;
    this.floor = o.floor;
    this.cooldown = o.cooldown;
    this.averageLambda = o.averageLambda;
    this.pulseLambda = o.pulseLambda;
  }

  /** The energy needed for a beat right now: above the floor AND above average × threshold. */
  get triggerLevel(): number {
    return Math.max(this.floor, this.average * this.threshold);
  }

  /** Call once per frame with this frame's raw energy. Returns true on the frame a beat is detected. */
  update(energy: number, dt: number): boolean {
    // Start the average at the first value instead of 0, so a steady signal
    // isn't mistaken for a jump above "nothing" on the first frame.
    if (!this.primed) {
      this.average = energy;
      this.primed = true;
    }
    this.sinceBeat += dt;
    this.pulse = damp(this.pulse, 0, this.pulseLambda, dt);

    // Compare against the average from BEFORE this frame, so a spike doesn't
    // raise its own bar.
    const above = energy > this.triggerLevel;
    const beat = above && !this.wasAbove && this.sinceBeat >= this.cooldown;
    this.wasAbove = above;
    this.average = damp(this.average, energy, this.averageLambda, dt);

    if (beat) {
      this.sinceBeat = 0;
      this.pulse = 1;
      this.count++;
    }
    return beat;
  }

  reset(): void {
    this.average = 0;
    this.pulse = 0;
    this.count = 0;
    this.sinceBeat = Infinity;
    this.wasAbove = false;
    this.primed = false;
  }
}

// ── Range following ──────────────────────────────────────────────────────────

export interface RangeFollowerOptions {
  /** Speed (λ, per second) at which an old extreme fades back toward the current value. */
  lambda: number;
  /** Narrowest floor..full range; a narrower one is widened to this, around its midpoint. */
  minSpan: number;
}

// Tuned for the orb's swell, the only user.
export const RANGE_DEFAULTS: Readonly<RangeFollowerOptions> = {
  // An old peak or dip fades ~63% of the way back in 1 / 1.87 ≈ 0.53 s, so the
  // range tracks only the last half second or so. Then the remap follows
  // CHANGES rather than levels: anything fuller than a moment ago maps above
  // the middle, anything thinner below it. (A slow λ like 0.15, ~6.7 s,
  // remembers several bars instead, and the remap shows how loud this part of
  // the song is compared with the last few bars.)
  lambda: 1.87,
  // Small on purpose (4% of a 0..1 signal). On a dense song, with the short
  // memory above, the real low and high of the last half second are wider
  // than this about half the time, and then they ARE floor and full: the
  // remap swings across nearly all of 0..1, saying where the signal sits
  // within its own recent range. Min span only takes over in steadier
  // moments, where it stops tiny wobbles being blown up to full swings, and
  // only there does it set the sensitivity (a change of minSpan is a full
  // 0 → 1 swing). Smaller = wider, twitchier swings; larger = calmer.
  minSpan: 0.04,
};

/**
 * Follows the recent low and high of a signal, like a meter's peak hold done
 * both ways. Its `floor` and `full` go straight into remap01, which then
 * stretches whatever range the signal has been using lately over 0..1, so a
 * dense mix and a quiet one are judged against themselves, not a fixed scale.
 *
 * How "lately" is set by `lambda`. A long memory (seconds) gives the remap a
 * sense of the song's loud and quiet parts. A short one (the default, about
 * half a second) keeps the range hugging the signal, so the remap says where
 * the signal sits within its own last half second: near 1 at a fresh high,
 * near 0 at a fresh low, around 0.5 in between or when it holds steady.
 *
 * - It SNAPS to a new extreme: a value above `high` (or below `low`) moves it
 *   there at once, so the range widens the moment the signal leaves it, and
 *   the remapped value doesn't sit pinned at 0 or 1 while it catches up.
 * - Otherwise each edge DECAYS toward the current value (with `damp`, so
 *   frame-rate independent). The range narrows again when the signal gets
 *   more even, and an old extreme is forgotten after a few multiples of 1/λ.
 * - A MIN SPAN stops a steady sound from collapsing the range to nothing:
 *   then the tiniest wobble would be blown up to a full 0 → 1 swing. Widened
 *   around its midpoint, a steady sound remaps to about 0.5 instead. While
 *   the range sits at this width (steady moments), minSpan sets the
 *   sensitivity; when the signal moves more than that, the real low and
 *   high take over.
 * - The widened FLOOR is clamped at 0, so silence (low = high = 0) gives
 *   floor 0 and full minSpan, which remaps silence to 0.
 *
 * After every update, low ≤ value ≤ high.
 */
export class RangeFollower implements RangeFollowerOptions {
  lambda: number;
  minSpan: number;

  /** Recent low: snaps down to a lower value, drifts up toward the signal otherwise. */
  low = 0;
  /** Recent high: snaps up to a higher value, drifts down toward the signal otherwise. */
  high = 0;

  private primed = false;

  constructor(options: Partial<RangeFollowerOptions> = {}) {
    const o = { ...RANGE_DEFAULTS, ...options };
    this.lambda = o.lambda;
    this.minSpan = o.minSpan;
  }

  /** The value that should map to 0: `low`, or the bottom of the widened range if it is narrower than minSpan. */
  get floor(): number {
    if (this.high - this.low >= this.minSpan) return this.low;
    return Math.max(0, (this.low + this.high) / 2 - this.minSpan / 2);
  }

  /** The value that should map to 1: `high`, or floor + minSpan if the range is narrower than minSpan. */
  get full(): number {
    if (this.high - this.low >= this.minSpan) return this.high;
    return this.floor + this.minSpan;
  }

  /** Call once per frame with this frame's value. */
  update(value: number, dt: number): void {
    // Start both edges at the first value instead of 0, like BeatDetector's
    // average. That matters when the follower is created while a sound is
    // already playing (and in tests): the range starts at the current level
    // instead of a fake 0..value.
    //
    // In this app it rarely helps, honestly. The swell's follower sees its
    // first value when the bands are still at 0 (they ramp up from there,
    // and the first dt can be 0), so it primes at about 0. Every return from
    // silence (a pause, a file switch, a new band count reallocating the
    // bands) leaves `low` near 0 the same way. Then, while `low` catches up
    // at λ (about half a second at the default 1.87), the level sits near
    // the top of the range and the swell reads high, near full. That's
    // bounded and reads as an entrance swell, so it's left as is.
    if (!this.primed) {
      this.low = value;
      this.high = value;
      this.primed = true;
      return;
    }
    this.high = value > this.high ? value : damp(this.high, value, this.lambda, dt);
    this.low = value < this.low ? value : damp(this.low, value, this.lambda, dt);
  }

  reset(): void {
    this.low = 0;
    this.high = 0;
    this.primed = false;
  }
}
