import type { AudioFeatures } from '../types';
import {
  BAND_MAX_HZ,
  BAND_MIN_HZ,
  BeatDetector,
  averageAmplitude,
  averageRange,
  bandBinRanges,
  clamp01,
  dampAttackRelease,
  logBandEdges,
  rms,
} from './dsp';
import type { BinRanges } from './dsp';

/**
 * Frequency ranges behind `bass`, `mid` and `treble`. These are rough
 * conventions, not standards: bass is kick drums and bass lines, mid is most
 * voices and instruments, treble is cymbals, hats and "air".
 */
export const RANGE_EDGES_HZ = [20, 250, 4000, 16000] as const;

/**
 * Turns the analyser's raw output into AudioFeatures, once per frame.
 *
 * Every frame it reads ~1000 noisy bins and a waveform, then reduces them to a
 * few smooth numbers: N log-spaced bands, bass/mid/treble, overall level, and
 * beats. It owns the one `features` object and fills it in place; it only
 * allocates when the layout changes (fftSize, band count or sample rate).
 *
 * The public settings below are plain fields, so the GUI binds to them directly.
 */
export class FeatureExtractor {
  readonly features: AudioFeatures;
  /** Its threshold / floor / cooldown are GUI settings too. */
  readonly beatDetector = new BeatDetector();

  /** Number of log bands (the GUI offers 16–128). Changing it rebuilds the band mapping on the next update. */
  bandCount = 64;
  /**
   * Input gain for everything derived from the spectrum (bands, bass/mid/treble,
   * and so the beat detector's input). Each bin is scaled from 0–255 to 0..1,
   * multiplied by this, then clamped. Raise it for quiet sources like a mic.
   */
  sensitivity = 1;
  /**
   * `level` = RMS × levelGain, clamped to 0..1. Music RMS is typically
   * 0.05–0.3, so a gain of 3 maps that to roughly 0.15–0.9 and leaves a little
   * headroom before it clips at 1.
   */
  levelGain = 3;
  /** Smoothing speeds (λ, per second) for bands, bass/mid/treble and level. See dampAttackRelease. */
  attack = 30; // rises ~63% in 33 ms (about 2 frames at 60 fps): hits show up immediately
  release = 6; // falls ~63% in 170 ms: smooth decay without lagging the music

  private readonly analyser: AnalyserNode;
  /** The same spectrum as `features.spectrum`, but as unclipped float dB (for the beat detector). */
  private spectrumDb: Float32Array<ArrayBuffer> = new Float32Array(0);

  // Band layout, rebuilt by syncLayout() when it changes.
  private builtFftSize = 0;
  private builtBandCount = 0;
  private builtSampleRate = 0;
  private bandBins: BinRanges = { start: new Uint32Array(0), end: new Uint32Array(0) };
  private rangeBins: BinRanges = { start: new Uint32Array(0), end: new Uint32Array(0) };

  constructor(analyser: AnalyserNode) {
    this.analyser = analyser;
    this.features = {
      spectrum: new Uint8Array(0),
      waveform: new Float32Array(0),
      bands: new Float32Array(0),
      bass: 0,
      mid: 0,
      treble: 0,
      level: 0,
      beat: false,
      beatPulse: 0,
      beatCount: 0,
      sampleRate: 0,
      binHz: 0,
      fftSize: 0,
      beatEnergy: 0,
      beatTrigger: 0,
    };
    this.syncLayout(); // so the arrays have their real sizes before the first update
  }

  /** Call once per frame with the seconds since the previous frame. */
  update(dt: number): void {
    this.syncLayout();
    const f = this.features;

    // Note: the analyser applies its own smoothingTimeConstant once per READ
    // (blending with what it returned last call), not per second. So it
    // smooths more per second at 120 fps than at 60 fps, and a read after a
    // pause shows a stale "ghost". That's one reason we do our own time-based
    // smoothing below with dt.
    this.analyser.getByteFrequencyData(f.spectrum);
    // The same FFT as float dB, not clipped to the byte range. A second read in
    // the same audio block doesn't redo the FFT or apply smoothing again.
    this.analyser.getFloatFrequencyData(this.spectrumDb);
    this.analyser.getFloatTimeDomainData(f.waveform);

    // Bytes are the analyser's dB window [minDecibels, maxDecibels] mapped to
    // 0–255, so /255 gives 0..1 and sensitivity acts as an input gain.
    const scale = this.sensitivity / 255;
    const { attack, release } = this;

    const bands = f.bands;
    const { start, end } = this.bandBins;
    for (let i = 0; i < bands.length; i++) {
      const target = clamp01(averageRange(f.spectrum, start[i], end[i]) * scale);
      bands[i] = dampAttackRelease(bands[i], target, attack, release, dt);
    }

    const r = this.rangeBins;
    const bassRaw = averageRange(f.spectrum, r.start[0], r.end[0]) * scale;
    const midRaw = averageRange(f.spectrum, r.start[1], r.end[1]) * scale;
    const trebleRaw = averageRange(f.spectrum, r.start[2], r.end[2]) * scale;
    f.bass = dampAttackRelease(f.bass, clamp01(bassRaw), attack, release, dt);
    f.mid = dampAttackRelease(f.mid, clamp01(midRaw), attack, release, dt);
    f.treble = dampAttackRelease(f.treble, clamp01(trebleRaw), attack, release, dt);

    f.level = dampAttackRelease(f.level, clamp01(rms(f.waveform) * this.levelGain), attack, release, dt);

    // The beat detector gets the RAW bass (no damp, no clamp): smoothing would
    // blunt and delay the kick's spike. And it gets LINEAR amplitude, not the
    // bytes: bytes are dB, where a kick barely registers as a ratio. With the
    // test signal the bass voice alone already sits at ~0.88 in bytes and a
    // kick only lifts it to ~0.97 (×1.1, never ×1.35), while in linear
    // amplitude each kick peaks at ~1.6–2.1× the running average. Relative to
    // maxDecibels, so 1 = the top of the byte range, and scaled by the same
    // sensitivity as everything else.
    const beatEnergy =
      averageAmplitude(this.spectrumDb, r.start[0], r.end[0], this.analyser.maxDecibels) * this.sensitivity;
    const det = this.beatDetector;
    f.beatTrigger = det.triggerLevel; // the level this frame is judged against
    f.beatEnergy = beatEnergy;
    f.beat = det.update(beatEnergy, dt);
    f.beatPulse = det.pulse;
    f.beatCount = det.count;
  }

  /** Reallocates arrays and recomputes bin ranges, only when fftSize, band count or sample rate changed. */
  private syncLayout(): void {
    const fftSize = this.analyser.fftSize;
    const sampleRate = this.analyser.context.sampleRate;
    const bandCount = Math.max(1, Math.round(this.bandCount));
    if (fftSize === this.builtFftSize && bandCount === this.builtBandCount && sampleRate === this.builtSampleRate) {
      return;
    }

    const f = this.features;
    if (fftSize !== this.builtFftSize) {
      f.spectrum = new Uint8Array(fftSize / 2);
      f.waveform = new Float32Array(fftSize);
      this.spectrumDb = new Float32Array(fftSize / 2);
    }
    if (bandCount !== this.builtBandCount) f.bands = new Float32Array(bandCount);

    this.bandBins = bandBinRanges(logBandEdges(bandCount, BAND_MIN_HZ, BAND_MAX_HZ), sampleRate, fftSize);
    this.rangeBins = bandBinRanges(RANGE_EDGES_HZ, sampleRate, fftSize);

    f.fftSize = fftSize;
    f.sampleRate = sampleRate;
    f.binHz = sampleRate / fftSize;
    this.builtFftSize = fftSize;
    this.builtBandCount = bandCount;
    this.builtSampleRate = sampleRate;
  }
}
