import { describe, expect, it } from 'vitest';
import {
  BAND_MAX_HZ,
  BAND_MIN_HZ,
  BeatDetector,
  RangeFollower,
  averageAmplitude,
  averageRange,
  bandBinRanges,
  bandSamplers,
  binToFrequency,
  clamp01,
  damp,
  dampAttackRelease,
  dbToAmplitude,
  frequencyToBin,
  interpolate,
  logBandEdges,
  maxRange,
  remap01,
  rms,
  sampleBand,
} from './dsp';

const SAMPLE_RATES = [44100, 48000];
const FFT_SIZES = [512, 2048, 8192];

describe('frequencyToBin / binToFrequency', () => {
  for (const sampleRate of SAMPLE_RATES) {
    for (const fftSize of FFT_SIZES) {
      const binHz = sampleRate / fftSize;

      it(`bin → Hz → bin is exact at ${sampleRate} Hz, fft ${fftSize}`, () => {
        for (let bin = 1; bin < fftSize / 2; bin++) {
          expect(frequencyToBin(binToFrequency(bin, sampleRate, fftSize), sampleRate, fftSize)).toBe(bin);
        }
      });

      it(`Hz → bin → Hz lands within half a bin at ${sampleRate} Hz, fft ${fftSize}`, () => {
        // Start above one bin: lower frequencies clamp to bin 1 (DC is skipped).
        for (let hz = binHz; hz < 20000; hz *= 1.07) {
          const back = binToFrequency(frequencyToBin(hz, sampleRate, fftSize), sampleRate, fftSize);
          expect(Math.abs(back - hz)).toBeLessThanOrEqual(binHz / 2 + 1e-9);
        }
      });
    }

    it(`skips bin 0 and clamps to the last usable bin at ${sampleRate} Hz`, () => {
      expect(frequencyToBin(0, sampleRate, 2048)).toBe(1);
      expect(frequencyToBin(sampleRate, sampleRate, 2048)).toBe(1023);
    });
  }

  it('bin 1 at fft 2048 and 44.1 kHz is 21.5 Hz wide', () => {
    expect(binToFrequency(1, 44100, 2048)).toBeCloseTo(21.533, 3);
  });
});

describe('logBandEdges', () => {
  for (const count of [1, 16, 64, 128]) {
    it(`${count} bands: count + 1 edges, increasing, from fMin to fMax`, () => {
      const edges = logBandEdges(count);
      expect(edges.length).toBe(count + 1);
      expect(edges[0]).toBe(BAND_MIN_HZ);
      expect(edges[count]).toBe(BAND_MAX_HZ);
      for (let k = 1; k <= count; k++) expect(edges[k]).toBeGreaterThan(edges[k - 1]);
    });
  }

  it('spaces edges by a constant ratio (equal musical intervals)', () => {
    const edges = logBandEdges(10, 20, 20480); // 10 octaves → each band is one octave
    for (let k = 1; k <= 10; k++) expect(edges[k] / edges[k - 1]).toBeCloseTo(2, 10);
  });

  it('rejects invalid arguments', () => {
    expect(() => logBandEdges(0)).toThrow(RangeError);
    expect(() => logBandEdges(2.5)).toThrow(RangeError);
    expect(() => logBandEdges(8, 100, 50)).toThrow(RangeError);
  });
});

describe('bandBinRanges', () => {
  for (const sampleRate of SAMPLE_RATES) {
    for (const fftSize of [512, 8192]) {
      for (const count of [16, 64, 128]) {
        it(`${count} bands at ${sampleRate} Hz, fft ${fftSize}: every band has ≥1 bin, all in range`, () => {
          const { start, end } = bandBinRanges(logBandEdges(count), sampleRate, fftSize);
          expect(start.length).toBe(count);
          for (let i = 0; i < count; i++) {
            expect(start[i]).toBeGreaterThanOrEqual(1); // DC skipped
            expect(end[i]).toBeGreaterThan(start[i]);
            expect(end[i]).toBeLessThanOrEqual(fftSize / 2);
            if (i > 0) expect(start[i]).toBeGreaterThanOrEqual(start[i - 1]);
          }
        });
      }
    }
  }

  it('a larger fftSize gives the low bands bins of their own (resolution trade-off)', () => {
    const edges = logBandEdges(64);
    const distinctStarts = (fftSize: number): number => new Set(bandBinRanges(edges, 44100, fftSize).start).size;
    // At 512 the lowest bands share bins; at 8192 most of them don't.
    expect(distinctStarts(512)).toBeLessThan(distinctStarts(8192));
    expect(distinctStarts(512)).toBeLessThan(64);
  });

  it('covers the bins between the edges without gaps when bands are wider than bins', () => {
    // 3 wide ranges like bass/mid/treble at fft 2048, 44.1 kHz.
    const { start, end } = bandBinRanges([20, 250, 4000, 16000], 44100, 2048);
    expect([start[0], end[0]]).toEqual([1, 12]); // 21.5–236.9 Hz
    expect(start[1]).toBe(end[0]);
    expect(start[2]).toBe(end[1]);
  });
});

describe('averageRange, rms, clamp01', () => {
  it('averages a half-open range', () => {
    const data = new Uint8Array([0, 10, 20, 30, 255]);
    expect(averageRange(data, 1, 4)).toBe(20);
    expect(averageRange(data, 2, 2)).toBe(0);
  });

  it('rms of a sine is amplitude / √2', () => {
    const n = 2048;
    const amplitude = 0.6;
    const wave = new Float32Array(n);
    // 8 whole cycles in the window, so the average isn't biased by a partial cycle.
    for (let i = 0; i < n; i++) wave[i] = amplitude * Math.sin((2 * Math.PI * 8 * i) / n);
    expect(rms(wave)).toBeCloseTo(amplitude / Math.SQRT2, 5);
    expect(rms(new Float32Array(0))).toBe(0);
  });

  it('dbToAmplitude: 0 dB = 1, −20 dB = 0.1, −6 dB ≈ ½, −∞ dB = 0', () => {
    expect(dbToAmplitude(0)).toBe(1);
    expect(dbToAmplitude(-20)).toBeCloseTo(0.1, 12);
    expect(dbToAmplitude(-6)).toBeCloseTo(0.5, 2);
    expect(dbToAmplitude(-Infinity)).toBe(0);
  });

  it('averageAmplitude averages linear amplitude relative to a reference dB', () => {
    const db = new Float32Array([-Infinity, -30, -30, -50, -Infinity]);
    expect(averageAmplitude(db, 1, 3, -30)).toBeCloseTo(1, 6); // two bins at the reference
    expect(averageAmplitude(db, 1, 5, -30)).toBeCloseTo((1 + 1 + 0.1 + 0) / 4, 6);
    expect(averageAmplitude(db, 2, 2, -30)).toBe(0);
  });

  it('(why linear) +6 dB doubles the amplitude but barely moves a dB-scaled value', () => {
    const toByte01 = (dB: number): number => (dB - -100) / (-30 - -100); // analyser default dB window
    expect(toByte01(-32) / toByte01(-38)).toBeLessThan(1.1);
    expect(dbToAmplitude(-32) / dbToAmplitude(-38)).toBeCloseTo(2, 1);
  });

  it('clamps to 0..1', () => {
    expect(clamp01(-0.5)).toBe(0);
    expect(clamp01(0.25)).toBe(0.25);
    expect(clamp01(3)).toBe(1);
  });
});

describe('remap01', () => {
  it('is 0 at or below the floor and 1 at or above full', () => {
    expect(remap01(0.1, 0.2, 0.7)).toBe(0);
    expect(remap01(0.2, 0.2, 0.7)).toBe(0);
    expect(remap01(-5, 0.2, 0.7)).toBe(0);
    expect(remap01(0.7, 0.2, 0.7)).toBe(1);
    expect(remap01(0.9, 0.2, 0.7)).toBe(1);
    expect(remap01(5, 0.2, 0.7)).toBe(1);
  });

  it('maps the midpoint to 0.5', () => {
    expect(remap01(0.45, 0.2, 0.7)).toBeCloseTo(0.5, 12);
  });

  it('is linear in between', () => {
    // Equal steps in the input give equal steps out.
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      expect(remap01(0.2 + t * 0.5, 0.2, 0.7)).toBeCloseTo(t, 12);
    }
  });

  it('becomes a step when floor == full (no division by zero)', () => {
    expect(remap01(0.49, 0.5, 0.5)).toBe(0);
    expect(remap01(0.5, 0.5, 0.5)).toBe(1);
    expect(remap01(0.51, 0.5, 0.5)).toBe(1);
    // full below floor: the same step, at `full`.
    expect(remap01(0.3, 0.6, 0.4)).toBe(0);
    expect(remap01(0.4, 0.6, 0.4)).toBe(1);
  });
});

/** Steps `damp` from `start` toward `target` for `seconds` at `fps`. */
function runDamp(start: number, target: number, lambda: number, seconds: number, fps: number): number {
  let x = start;
  const frames = Math.round(seconds * fps);
  for (let i = 0; i < frames; i++) x = damp(x, target, lambda, 1 / fps);
  return x;
}

describe('damp', () => {
  it('converges to the target', () => {
    expect(runDamp(0, 1, 6, 3, 60)).toBeCloseTo(1, 6);
    expect(runDamp(1, 0, 6, 3, 60)).toBeCloseTo(0, 6);
  });

  it('never overshoots, even with a huge dt', () => {
    expect(damp(0, 1, 6, 1000)).toBeLessThanOrEqual(1);
    expect(damp(0, 1, 6, 0)).toBe(0);
  });

  it('reaches 63% of the way after 1/λ seconds', () => {
    expect(runDamp(0, 1, 4, 0.25, 60)).toBeCloseTo(1 - Math.exp(-1), 6);
  });

  it('gives the same result at 30, 60, 120 and 144 fps over the same time', () => {
    const at60 = runDamp(0, 1, 5, 0.5, 60);
    for (const fps of [30, 120, 144]) expect(runDamp(0, 1, 5, 0.5, fps)).toBeCloseTo(at60, 9);
  });

  it('(contrast) a fixed per-frame factor is NOT frame-rate independent', () => {
    // 0.1 s of `x += (1 − x) · 0.1`: 6 steps at 60 fps (→ 0.47), 12 at 120 fps (→ 0.72).
    const naive = (fps: number): number => {
      let x = 0;
      for (let i = 0; i < fps * 0.1; i++) x += (1 - x) * 0.1;
      return x;
    };
    expect(naive(120) - naive(60)).toBeGreaterThan(0.2);
  });

  it('attack/release: rises fast, falls slowly', () => {
    const up = dampAttackRelease(0, 1, 30, 3, 1 / 60);
    const down = dampAttackRelease(1, 0, 30, 3, 1 / 60);
    expect(up).toBeGreaterThan(1 - down); // the rise covers more ground than the fall
    expect(up).toBeCloseTo(1 - Math.exp(-30 / 60), 9);
    expect(down).toBeCloseTo(Math.exp(-3 / 60), 9);
  });
});

/**
 * Feeds a BeatDetector `seconds` of frames at `fps`, with energy(t) from the
 * callback, and returns the times at which it fired.
 */
function runBeats(det: BeatDetector, energy: (t: number) => number, seconds: number, fps = 60): number[] {
  const beats: number[] = [];
  const dt = 1 / fps;
  const frames = Math.round(seconds * fps);
  for (let i = 0; i < frames; i++) {
    const t = i * dt;
    if (det.update(energy(t), dt)) beats.push(t);
  }
  return beats;
}

/** A spike train: `peak` for `width` seconds every `period` seconds (starting at `offset`), else `base`. */
function spikes(base: number, peak: number, period: number, width: number, offset = 0.25) {
  return (t: number): number => (t >= offset && (t - offset) % period < width ? peak : base);
}

describe('BeatDetector', () => {
  it('fires once per spike on a 120 BPM spike train (60 fps)', () => {
    const det = new BeatDetector();
    // 50 ms spikes (3 frames) every 0.5 s on a low baseline, for 10 s: 20 spikes.
    const beats = runBeats(det, spikes(0.1, 0.8, 0.5, 0.05), 10);
    expect(beats.length).toBe(20);
    expect(det.count).toBe(20);
    for (let i = 0; i < beats.length; i++) expect(beats[i]).toBeCloseTo(0.25 + i * 0.5, 6);
  });

  it('gives the same beats at 144 fps', () => {
    const beats = runBeats(new BeatDetector(), spikes(0.1, 0.8, 0.5, 0.05), 10, 144);
    expect(beats.length).toBe(20);
  });

  it('respects the cooldown when spikes come faster than it', () => {
    const det = new BeatDetector({ cooldown: 0.25 });
    // A spike every 0.1 s: without a cooldown that would be 10 beats per second.
    const beats = runBeats(det, spikes(0.1, 0.8, 0.1, 1 / 60), 5);
    expect(beats.length).toBeGreaterThan(0);
    for (let i = 1; i < beats.length; i++) expect(beats[i] - beats[i - 1]).toBeGreaterThanOrEqual(0.25 - 1e-9);
    expect(beats.length).toBeLessThanOrEqual(Math.floor(5 / 0.25) + 1);
  });

  it('does not fire on a constant level', () => {
    const det = new BeatDetector();
    expect(runBeats(det, () => 0.6, 5)).toEqual([]);
    expect(det.average).toBeCloseTo(0.6, 9);
  });

  it('does not fire below the floor, however big the relative jump', () => {
    const det = new BeatDetector({ floor: 0.15 });
    // 0.01 → 0.12 is a 12× jump, but the spikes never reach the floor.
    expect(runBeats(det, spikes(0.01, 0.12, 0.5, 0.05), 5)).toEqual([]);
  });

  it('fires once for a step up to a louder level, not repeatedly while the average catches up', () => {
    const det = new BeatDetector();
    const beats = runBeats(det, (t) => (t < 1 ? 0.3 : 0.7), 4);
    expect(beats.length).toBe(1);
    expect(beats[0]).toBeCloseTo(1, 6);
  });

  it('sets pulse to 1 on a beat and decays it toward 0', () => {
    const det = new BeatDetector();
    det.update(0.1, 1 / 60);
    expect(det.update(0.9, 1 / 60)).toBe(true);
    expect(det.pulse).toBe(1);
    for (let i = 0; i < 30; i++) det.update(0.1, 1 / 60);
    expect(det.pulse).toBeCloseTo(Math.exp(-det.pulseLambda * 0.5), 9);
    expect(det.pulse).toBeLessThan(0.1);
  });

  it('reset() clears the count and the average', () => {
    const det = new BeatDetector();
    runBeats(det, spikes(0.1, 0.8, 0.5, 0.05), 2);
    expect(det.count).toBeGreaterThan(0);
    det.reset();
    expect(det.count).toBe(0);
    expect(det.average).toBe(0);
    expect(det.pulse).toBe(0);
  });
});

/** Feeds `follower` the value `signal(t)` for `seconds` at `fps` (no priming frame of its own). */
function runRange(follower: RangeFollower, signal: (t: number) => number, seconds: number, fps = 60): void {
  const dt = 1 / fps;
  const frames = Math.round(seconds * fps);
  for (let i = 0; i < frames; i++) follower.update(signal(i * dt), dt);
}

describe('RangeFollower', () => {
  it('primes both edges on the first value', () => {
    const r = new RangeFollower();
    r.update(0.4, 1 / 60);
    expect(r.low).toBe(0.4);
    expect(r.high).toBe(0.4);
  });

  it('snaps up to a new high and down to a new low', () => {
    const r = new RangeFollower();
    r.update(0.4, 1 / 60);
    r.update(0.7, 1 / 60);
    expect(r.high).toBe(0.7);
    r.update(0.1, 1 / 60);
    expect(r.low).toBe(0.1);
  });

  it('decays each edge toward the value at the damp rate, the same at 60 and 120 fps', () => {
    // An explicit λ, slow enough that after 4 s the edge is still far from the
    // value (e^−2 ≈ 0.14), so the check measures the rate, not just "it got there".
    const lambda = 0.5;
    for (const fps of [60, 120]) {
      // A high of 1 left behind by a value that drops to 0 and stays there.
      const down = new RangeFollower({ lambda });
      down.update(1, 1 / fps);
      runRange(down, () => 0, 4, fps);
      expect(down.low).toBe(0);
      expect(down.high).toBeCloseTo(Math.exp(-lambda * 4), 9);

      // And a low of 0 left behind by a value that rises to 1.
      const up = new RangeFollower({ lambda });
      up.update(0, 1 / fps);
      runRange(up, () => 1, 4, fps);
      expect(up.high).toBe(1);
      expect(up.low).toBeCloseTo(1 - Math.exp(-lambda * 4), 9);
    }
  });

  it('keeps low ≤ value ≤ high after every update', () => {
    const r = new RangeFollower({ lambda: 2 }); // fast decay, so the edges often sit close to the value
    // A deterministic wobble with jumps, sampled at uneven frame times.
    for (let i = 0; i < 2000; i++) {
      const v = 0.5 + 0.3 * Math.sin(i * 0.37) * Math.sin(i * 0.011) + (i % 97 === 0 ? 0.2 : 0);
      r.update(v, (1 + (i % 3)) / 120);
      expect(r.low).toBeLessThanOrEqual(v);
      expect(r.high).toBeGreaterThanOrEqual(v);
    }
  });

  it('uses low and high as floor and full when they are at least minSpan apart', () => {
    const r = new RangeFollower({ minSpan: 0.1 });
    r.low = 0.2;
    r.high = 0.6;
    expect(r.floor).toBe(0.2);
    expect(r.full).toBe(0.6);
  });

  it('widens a collapsed range to minSpan around its midpoint, so a steady sound maps to 0.5', () => {
    const r = new RangeFollower({ minSpan: 0.1 });
    r.update(0.5, 1 / 60);
    runRange(r, () => 0.5, 2);
    expect(r.floor).toBeCloseTo(0.45, 12);
    expect(r.full).toBeCloseTo(0.55, 12);
    expect(remap01(0.5, r.floor, r.full)).toBeCloseTo(0.5, 12);

    // Narrower than minSpan but not collapsed: same rule, around the midpoint.
    r.low = 0.48;
    r.high = 0.52;
    expect(r.floor).toBeCloseTo(0.45, 12);
    expect(r.full).toBeCloseTo(0.55, 12);
  });

  it('never puts the floor below 0, and maps silence to 0', () => {
    const r = new RangeFollower({ minSpan: 0.1 });
    r.update(0.02, 1 / 60);
    expect(r.floor).toBe(0);
    expect(r.full).toBeCloseTo(0.1, 12);

    const silent = new RangeFollower({ minSpan: 0.1 });
    silent.update(0, 1 / 60);
    runRange(silent, () => 0, 2);
    expect(silent.floor).toBe(0);
    expect(silent.full).toBe(0.1);
    expect(remap01(0, silent.floor, silent.full)).toBe(0);
  });

  it('reset() clears the edges and primes again on the next value', () => {
    const r = new RangeFollower();
    r.update(0.2, 1 / 60);
    r.update(0.8, 1 / 60);
    r.reset();
    expect(r.low).toBe(0);
    expect(r.high).toBe(0);
    r.update(0.6, 1 / 60);
    expect(r.low).toBe(0.6);
    expect(r.high).toBe(0.6);
  });
});

describe('interpolate / maxRange', () => {
  const data = new Float32Array([0, 10, 20, 40]);
  it('returns the entry at an exact index, the average halfway', () => {
    expect(interpolate(data, 2)).toBe(20);
    expect(interpolate(data, 1.5)).toBe(15);
    expect(interpolate(data, 2.5)).toBe(30);
  });
  it('clamps the index to the array', () => {
    expect(interpolate(data, -3)).toBe(0);
    expect(interpolate(data, 99)).toBe(40);
    expect(interpolate(new Float32Array(0), 1)).toBe(0);
  });
  it('maxRange takes the largest of a half-open range, 0 when empty', () => {
    expect(maxRange(data, 0, 3)).toBe(20);
    expect(maxRange(data, 1, 4)).toBe(40);
    expect(maxRange(data, 2, 2)).toBe(0);
  });
});

describe('bandSamplers / sampleBand', () => {
  const edges = logBandEdges(64);
  const ramp = (fftSize: number): Float32Array => Float32Array.from({ length: fftSize / 2 }, (_, i) => i);

  it('centre is the geometric mean of the edges in bins, clamped away from DC and Nyquist', () => {
    const s = bandSamplers(edges, 44100, 8192);
    const binHz = 44100 / 8192;
    expect(s.center[10]).toBeCloseTo(Math.sqrt(edges[10] * edges[11]) / binHz, 9);
    // A band below one bin clamps up to bin 1; one at the top clamps below fftSize / 2.
    const low = bandSamplers([1, 2], 44100, 2048);
    expect(low.center[0]).toBe(1);
    const high = bandSamplers([30000, 40000], 44100, 2048);
    expect(high.center[0]).toBe(1023);
  });

  it('a narrow band interpolates at its centre; a wide band uses mean or max', () => {
    const s = bandSamplers(edges, 44100, 2048);
    expect(s.narrow[0]).toBe(1);
    expect(s.narrow[63]).toBe(0);
    const data = ramp(2048);
    expect(sampleBand(data, s, 0, 'max')).toBeCloseTo(s.center[0], 9); // ramp: value = index
    expect(sampleBand(data, s, 0, 'mean')).toBeCloseTo(s.center[0], 9); // narrow ignores the mode

    const i = 63;
    const lo = s.start[i];
    const hi = s.end[i];
    expect(hi - lo).toBeGreaterThan(2);
    expect(sampleBand(data, s, i, 'max')).toBe(hi - 1);
    expect(sampleBand(data, s, i, 'mean')).toBeCloseTo((lo + hi - 1) / 2, 9);
  });

  it('max keeps a lone tone at full height where mean dilutes it', () => {
    const s = bandSamplers(edges, 44100, 2048);
    const data = new Uint8Array(1024);
    const i = 63;
    data[s.start[i] + 1] = 200;
    expect(sampleBand(data, s, i, 'max')).toBe(200);
    expect(sampleBand(data, s, i, 'mean')).toBeLessThan(100);
  });

  it('adjacent narrow bands on a ramp read strictly increasing values (no shared-bin copies)', () => {
    for (const fftSize of [2048, 8192]) {
      const s = bandSamplers(edges, 44100, fftSize);
      const data = ramp(fftSize);
      let previous = -Infinity;
      for (let i = 0; i < 64 && s.narrow[i] === 1; i++) {
        const v = sampleBand(data, s, i, 'max');
        expect(v).toBeGreaterThan(previous);
        previous = v;
      }
    }
  });

  it('64 bands at 2048 / 44.1 kHz have narrow bands, and fewer at 8192', () => {
    const count = (fftSize: number): number => bandSamplers(edges, 44100, fftSize).narrow.reduce((a, b) => a + b, 0);
    expect(count(2048)).toBeGreaterThan(0);
    expect(count(8192)).toBeLessThan(count(2048));
  });
});
