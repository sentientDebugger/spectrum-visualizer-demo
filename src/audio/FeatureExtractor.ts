import type { AudioFeatures } from '../types';
import {
  BAND_MAX_HZ,
  BAND_MIN_HZ,
  BeatDetector,
  RangeFollower,
  averageAmplitude,
  averageRange,
  bandBinRanges,
  bandSamplers,
  clamp01,
  dampAttackRelease,
  logBandEdges,
  remap01,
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
 *   that separate nearby bass notes. Feeds `spectrum`, the log `bands`, and
 *   through their mean the orb's `swell`.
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

  // The swell: the whole orb grows and shrinks with CHANGES in the overall
  // spectrum level. spectrumLevel (the band mean) is stretched so a floor → 0
  // and a full level → 1, then eased with its own quick speeds.
  //
  // In auto range mode (the default) floor and full follow the low and high
  // of spectrumLevel over the last half second or so. So the swell says where
  // the level sits within its own recent range, and swings both ways around
  // the middle: up when the spectrum gets fuller than it just was (a snare, a
  // vocal entry, a synth stab, a kick), down when it thins out. On a dense
  // song it crosses nearly all of 0..1. In steadier moments the range shrinks
  // to its minimum width (swellRange.minSpan), which keeps small wobbles
  // small. Unlike the beat kick it isn't all-or-nothing, and any part of the
  // spectrum can move it, not just the bass.
  //
  // The cost: song-level loudness doesn't show, because a quiet section is
  // only compared with itself. To get that back, give swellRange a long
  // memory (λ ≈ 0.15: several seconds) and slow the attack/release down, or
  // switch auto off and use the manual floor and full.
  /**
   * When on, floor and full follow the source: swellRange tracks the low and
   * high of spectrumLevel over roughly the last half second, so the swell
   * says where the level sits within that recent range, on any source, loud
   * or quiet.
   * When off, the fixed manual `swellFloor` / `swellFull` are used and the
   * swell follows the absolute level instead.
   */
  swellAuto = true;
  /**
   * Tracks spectrumLevel's recent low and high (auto mode). Its memory λ
   * (default 1.87) sets how quickly it forgets. Its minSpan (default 0.04)
   * only matters in steadier moments, when the real range is narrower: there
   * it stops tiny wobbles being blown up, and a change of minSpan is a full
   * 0 → 1 swing. Smaller = wider, twitchier swings; larger = calmer. The GUI
   * binds to both, like beatDetector's settings. It runs every frame even in
   * manual mode, so switching auto on needs no warm-up.
   */
  readonly swellRange = new RangeFollower();
  // The manual fallback, measured on the test signal: with all four voices the
  // band mean wanders between about 0.32 and 0.50, with only pad and hat it
  // stays under 0.17, and silence is 0. So floor and full bracket the full
  // mix. Music files and the mic land elsewhere (so do other sensitivity,
  // dB-window and band-sampling settings): watch the HUD's swell row and move
  // the ticks to either side of where the bar spends its time.
  /**
   * Manual mode: spectrumLevel at or below this gives swell 0. Above silence
   * (and the quiet pad + hat), so a quiet orb rests at its normal size. If the
   * sliders cross (floor above full), update() sorts the pair, so the lower
   * one is always the floor.
   */
  swellFloor = 0.35;
  /**
   * Manual mode: spectrumLevel at or above this gives swell 1 (fully swollen).
   * About the loudest moment of the test signal. Sorted with swellFloor, so
   * the higher of the two is always full.
   */
  swellFull = 0.5;
  /** Rise speed of the swell: ~63% in 42 ms, close to the meters' attack (30), so a rise shows almost at once. */
  swellAttack = 24;
  /**
   * Fall speed of the swell: ~63% in 62 ms. Much faster than the meters'
   * release (6), so the orb dips as soon as the spectrum thins out and the
   * swell swings both ways, instead of only puffing up and slowly settling.
   */
  swellRelease = 16.25;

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
      spectrumLevel: 0,
      swell: 0,
      beat: false,
      beatPulse: 0,
      beatCount: 0,
      sampleRate: 0,
      binHz: 0,
      fftSize: 0,
      fastFftSize: 0,
      beatEnergy: 0,
      beatTrigger: 0,
      swellFloor: this.swellFloor,
      swellFull: this.swellFull,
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
    let bandSum = 0;
    for (let i = 0; i < bands.length; i++) {
      const target = clamp01(sampleBand(f.spectrum, plan, i, bandSampling) * scale);
      bands[i] = dampAttackRelease(bands[i], target, attack, bandRelease, dt);
      bandSum += bands[i];
    }

    // The swell: how "full" the whole spectrum is right now, as one number.
    // The mean of the (already smoothed) bands, not `level`: level is the
    // waveform's RMS, dominated by whatever is loudest (usually the bass),
    // while the band mean gives every octave the same say, so hats and pads
    // swell the orb too. bands.length is always ≥ 1 (see syncLayout).
    f.spectrumLevel = bandSum / bands.length;
    // Music rarely uses the whole 0..1 (the band mean of a loud mix may sit
    // around 0.5), so stretch a slice of it, floor..full, over 0..1. In auto
    // mode that slice is where spectrumLevel has been over the last half
    // second or so, so the result means "where in its recent range the level
    // is now"; in manual mode it's the fixed pair. Then ease it with its own
    // quick attack/release, just enough to take the frame-to-frame edge off.
    const range = this.swellRange;
    range.update(f.spectrumLevel, dt); // every frame, so turning auto on is instant
    // The manual pair is sorted: two sliders can cross, and remap01 with
    // floor > full would turn the swell upside down (full swell below the
    // floor). Sorted, crossed sliders simply swap roles.
    const floor = this.swellAuto ? range.floor : Math.min(this.swellFloor, this.swellFull);
    const full = this.swellAuto ? range.full : Math.max(this.swellFloor, this.swellFull);
    f.swell = dampAttackRelease(f.swell, remap01(f.spectrumLevel, floor, full), this.swellAttack, this.swellRelease, dt);
    f.swellFloor = floor; // the effective values, for the HUD's ticks (like beatTrigger)
    f.swellFull = full;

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
