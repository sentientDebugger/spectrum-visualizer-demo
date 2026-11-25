import type { AudioFeatures } from '../types';
import {
  BAND_MAX_HZ,
  BAND_MIN_HZ,
  BeatDetector,
  averageAmplitude,
  averageRange,
  bandBinRanges,
  bandSamplers,
  clamp01,
  dampAttackRelease,
  logBandEdges,
  rms,
  sampleBand,
} from './dsp';
import type { BandSampling, BandSamplers, BinRanges } from './dsp';

/**
 * Frequency ranges behind `bass`, `mid` and `treble`. These are rough
 * conventions, not standards: bass is kick drums and bass lines, mid is most
 * voices and instruments, treble is cymbals, hats and "air".
 */
export const RANGE_EDGES_HZ = [20, 250, 4000, 16000] as const;

/**
 * Turns the analysers' raw output into AudioFeatures, once per frame.
 *
 * It reads two analysers on the same signal, because one FFT window can't be
 * both sharp in frequency and quick in time:
 *
 * - spectrum analyser (long window, e.g. 8192 samples = 186 ms): narrow bins
 *   that separate nearby bass notes. Feeds `spectrum` and the log `bands`.
 * - fast analyser (2048 samples = 46 ms): reacts within a few frames but has
 *   coarse bins. Feeds bass/mid/treble, the beat detector, `waveform` and `level`.
 *
 * Each frame it reduces ~thousands of noisy bins to a few smooth numbers. It
 * owns the one `features` object and fills it in place; it only allocates when
 * the layout changes (either fftSize, band count or sample rate).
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
   * Input gain for everything derived from the spectra (bands, bass/mid/treble,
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
  /**
   * How a band spanning several bins becomes one number: 'max' (a lone tone
   * reaches full height, like classic analyzers) or 'mean' (diluted by quiet
   * neighbours). Bands narrower than two bins always interpolate. See sampleBand.
   */
  bandSampling: BandSampling = 'max';
  /** Smoothing speeds (λ, per second) for bands, bass/mid/treble and level. See dampAttackRelease. */
  attack = 30; // rises ~63% in 33 ms (about 2 frames at 60 fps): hits show up immediately
  /** Fall speed of bass/mid/treble/level: ~63% in 170 ms. Smooth, for things like the orb. */
  release = 6;
  /** Fall speed of the bands only: ~63% in 83 ms. Bars should drop quickly so each note reads as its own movement. */
  bandRelease = 12;

  private readonly spectrumAnalyser: AnalyserNode;
  private readonly fastAnalyser: AnalyserNode;
  /** The fast analyser's own spectrum, as bytes (for bass/mid/treble). Not exposed. */
  private fastSpectrum: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  /** The same fast spectrum as unclipped float dB (for the beat detector). */
  private fastDb: Float32Array<ArrayBuffer> = new Float32Array(0);

  // Layouts, rebuilt by syncLayout() when they change.
  private builtFftSize = 0;
  private builtFastFftSize = 0;
  private builtBandCount = 0;
  private builtSampleRate = 0;
  private bandPlan: BandSamplers = {
    start: new Uint32Array(0),
    end: new Uint32Array(0),
    center: new Float64Array(0),
    narrow: new Uint8Array(0),
  };
  private rangeBins: BinRanges = { start: new Uint32Array(0), end: new Uint32Array(0) };

  constructor(spectrumAnalyser: AnalyserNode, fastAnalyser: AnalyserNode) {
    this.spectrumAnalyser = spectrumAnalyser;
    this.fastAnalyser = fastAnalyser;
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
      fastFftSize: 0,
      beatEnergy: 0,
      beatTrigger: 0,
    };
    this.syncLayout(); // so the arrays have their real sizes before the first update
  }

  /** Call once per frame with the seconds since the previous frame. */
  update(dt: number): void {
    this.syncLayout();
    const f = this.features;

    // Note: an analyser applies its own smoothingTimeConstant once per READ
    // (blending with what it returned last call), not per second. So it
    // smooths more per second at 120 fps than at 60 fps, and a read after a
    // pause shows a stale "ghost". That's one reason we do our own time-based
    // smoothing below with dt.
    this.spectrumAnalyser.getByteFrequencyData(f.spectrum);
    this.fastAnalyser.getByteFrequencyData(this.fastSpectrum);
    // The fast spectrum again as float dB, not clipped to the byte range. A
    // second read in the same audio block doesn't redo the FFT or apply smoothing again.
    this.fastAnalyser.getFloatFrequencyData(this.fastDb);
    this.fastAnalyser.getFloatTimeDomainData(f.waveform);

    // Bytes are the analyser's dB window [minDecibels, maxDecibels] mapped to
    // 0–255, so /255 gives 0..1 and sensitivity acts as an input gain.
    const scale = this.sensitivity / 255;
    const { attack, release, bandRelease, bandSampling } = this;

    const bands = f.bands;
    const plan = this.bandPlan;
    for (let i = 0; i < bands.length; i++) {
      const target = clamp01(sampleBand(f.spectrum, plan, i, bandSampling) * scale);
      bands[i] = dampAttackRelease(bands[i], target, attack, bandRelease, dt);
    }

    // bass/mid/treble come from the FAST analyser: wide ranges need no fine
    // bins, and they should react at once (they drive beats and the orb).
    const r = this.rangeBins;
    const fast = this.fastSpectrum;
    const bassRaw = averageRange(fast, r.start[0], r.end[0]) * scale;
    const midRaw = averageRange(fast, r.start[1], r.end[1]) * scale;
    const trebleRaw = averageRange(fast, r.start[2], r.end[2]) * scale;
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
    // sensitivity as everything else. Always the fast analyser, so beats don't
    // depend on the spectrum fftSize.
    const beatEnergy =
      averageAmplitude(this.fastDb, r.start[0], r.end[0], this.fastAnalyser.maxDecibels) * this.sensitivity;
    const det = this.beatDetector;
    f.beatTrigger = det.triggerLevel; // the level this frame is judged against
    f.beatEnergy = beatEnergy;
    f.beat = det.update(beatEnergy, dt);
    f.beatPulse = det.pulse;
    f.beatCount = det.count;
  }

  /** Reallocates arrays and recomputes bin ranges, only when an fftSize, the band count or the sample rate changed. */
  private syncLayout(): void {
    const fftSize = this.spectrumAnalyser.fftSize;
    const fastFftSize = this.fastAnalyser.fftSize;
    const sampleRate = this.spectrumAnalyser.context.sampleRate;
    const bandCount = Math.max(1, Math.round(this.bandCount));
    if (
      fftSize === this.builtFftSize &&
      fastFftSize === this.builtFastFftSize &&
      bandCount === this.builtBandCount &&
      sampleRate === this.builtSampleRate
    ) {
      return;
    }

    const f = this.features;
    if (fftSize !== this.builtFftSize) f.spectrum = new Uint8Array(fftSize / 2);
    if (fastFftSize !== this.builtFastFftSize) {
      f.waveform = new Float32Array(fastFftSize);
      this.fastSpectrum = new Uint8Array(fastFftSize / 2);
      this.fastDb = new Float32Array(fastFftSize / 2);
    }
    if (bandCount !== this.builtBandCount) f.bands = new Float32Array(bandCount);

    // Bands map onto the spectrum analyser's bins, the ranges onto the fast one's.
    this.bandPlan = bandSamplers(logBandEdges(bandCount, BAND_MIN_HZ, BAND_MAX_HZ), sampleRate, fftSize);
    this.rangeBins = bandBinRanges(RANGE_EDGES_HZ, sampleRate, fastFftSize);

    f.fftSize = fftSize;
    f.fastFftSize = fastFftSize;
    f.sampleRate = sampleRate;
    f.binHz = sampleRate / fftSize;
    this.builtFftSize = fftSize;
    this.builtFastFftSize = fastFftSize;
    this.builtBandCount = bandCount;
    this.builtSampleRate = sampleRate;
  }
}
