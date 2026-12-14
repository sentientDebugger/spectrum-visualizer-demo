import type { AudioEngine, SourceKind } from '../audio/AudioEngine';
import { BAND_MAX_HZ, BAND_MIN_HZ } from '../audio/dsp';
import { RANGE_EDGES_HZ } from '../audio/FeatureExtractor';
import type { AudioFeatures } from '../types';

// Canvas size in CSS pixels. The backing store is multiplied by devicePixelRatio
// so lines and text stay crisp on HiDPI ("Retina") screens.
const W = 440;
const H = 364;
const PAD = 8;
const PLOT_L = PAD;
const PLOT_R = W - PAD;
const PLOT_W = PLOT_R - PLOT_L;

// Linear raw spectrum + waveform (top half).
const SPEC_TOP = 24;
const SPEC_BOTTOM = 128;
const SPEC_H = SPEC_BOTTOM - SPEC_TOP;
const AXIS_Y = 132;
const WAVE_LABEL_Y = 147;
const WAVE_TOP = 160;
const WAVE_BOTTOM = 192;
const WAVE_MID = (WAVE_TOP + WAVE_BOTTOM) / 2;
const WAVE_HALF = (WAVE_BOTTOM - WAVE_TOP) / 2;

// Log bands (bottom left) and meters (bottom right).
const LOG_LABEL_Y = 204;
const LOG_TOP = 218;
const LOG_BOTTOM = 288;
const LOG_H = LOG_BOTTOM - LOG_TOP;
const LOG_L = PLOT_L;
const LOG_R = 300;
const LOG_W = LOG_R - LOG_L;
const LOG_AXIS_Y = 292;
const METER_L = 316;
const METER_SLOT = 30;
const METER_W = 16;

// Beat row.
const BEAT_Y = 314;
const BEAT_H = 12;
const BEAT_BAR_L = 44;
const BEAT_BAR_R = LOG_R;
const BEAT_BAR_W = BEAT_BAR_R - BEAT_BAR_L;
const BEAT_VIEW_MAX = 2; // beat energy shown at the right end of the bar
const LAMP_X = METER_L + 8;
const LAMP_R = 8;

// Swell row (bottom): same bar and lamp positions as the beat row, one row down.
const SWELL_Y = BEAT_Y + 24;
const SWELL_H = BEAT_H;

const LABEL_STEP_HZ = 4000;
const LOG_LABELS_HZ = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
const BASS_EDGE_HZ = RANGE_EDGES_HZ[1];
const BASS_LABEL = `← bass ≤${BASS_EDGE_HZ} Hz`;

const COLOR_BG = 'rgba(8, 10, 18, 0.82)';
const COLOR_GRID = 'rgba(255, 255, 255, 0.08)';
const COLOR_TRACK = 'rgba(255, 255, 255, 0.06)';
const COLOR_TEXT = '#aeb4c8';
const COLOR_DIM = '#6b7186';
const COLOR_BASS = 'rgba(255, 170, 60, 0.22)';
const COLOR_BASS_TEXT = '#ffb347';
const COLOR_WAVE = '#9cff8a';
const COLOR_TRIGGER = '#ffffff';
const COLOR_SWELL = '#00d5ff';
const FONT = '10px ui-monospace, SFMono-Regular, Menlo, monospace';

const SOURCE_LABEL: Record<SourceKind, string> = {
  test: 'test signal',
  file: 'file',
  mic: 'microphone',
};

interface AxisLabel {
  x: number;
  text: string;
  align: CanvasTextAlign;
}

type MeterKey = 'bass' | 'mid' | 'treble' | 'level';
interface Meter {
  key: MeterKey;
  label: string;
  color: string;
}
const METERS: readonly Meter[] = [
  { key: 'bass', label: 'bass', color: COLOR_BASS_TEXT },
  { key: 'mid', label: 'mid', color: '#00d5ff' },
  { key: 'treble', label: 'treb', color: '#ff4fd8' },
  { key: 'level', label: 'lvl', color: COLOR_WAVE },
];

/** The HUD only needs to know which source is playing and whether audio is running. */
type HudStatusSource = Pick<AudioEngine, 'source' | 'context'>;

/**
 * A 2D canvas overlay showing what FeatureExtractor sees. It reads only
 * AudioFeatures (plus the source name for the status line), never the analysers.
 *
 * Top: the raw spectrum on a LINEAR frequency axis, on purpose. FFT bins are
 * evenly spaced in Hz (binHz apart), but we hear pitch logarithmically: every
 * octave doubles the frequency. So on a linear axis the whole bass region
 * (20–250 Hz, over 3 octaves) gets about 1% of the width, while the top octave
 * alone (11–22 kHz at 44.1 kHz) takes half. The orange strip marks that
 * squeezed bass.
 *
 * Bottom: the same audio as LOG-spaced bands. Now the bass (orange) gets about
 * a third of the width. Then the bass/mid/treble/level meters, and the beat
 * detector: its raw bass input (linear amplitude), the trigger level it must
 * cross (white tick), a lamp that flashes with beatPulse, and the beat count.
 * Last, the swell: its input, the mean of the log bands (spectrumLevel), with
 * white ticks at the floor (→ 0) and full (→ 1) levels, and a cyan lamp that
 * glows with the swell. In auto range mode the ticks chase the bar, marking
 * its low and high over the last half second (never closer than min span),
 * so the lamp shows where the bar sits between them: bright at a fresh high,
 * dark at a fresh low, about half lit when the bar holds steady.
 */
export class DebugHud {
  private readonly features: Readonly<AudioFeatures>;
  private readonly status: HudStatusSource;
  private readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  private _visible = true;
  private dpr = 0;
  private specGradient: CanvasGradient | null = null;
  private logGradient: CanvasGradient | null = null;

  // Text and axes are rebuilt only when what they show changes, not every frame.
  private readonly axisLabels: AxisLabel[] = [];
  private readonly logAxisLabels: AxisLabel[] = [];
  private readonly logBassEdgeX = hzToLogX(BASS_EDGE_HZ);
  private bassEdgeX = PLOT_L;
  private infoText = '';
  private fastText = '';
  private waveText = '';
  private statusText = '';
  private logText = '';
  private beatText = '';
  private shownFftSize = 0;
  private shownFastFftSize = 0;
  private shownSampleRate = 0;
  private shownBandCount = 0;
  private shownBeatCount = -1;
  private shownSource: SourceKind | null = null;
  private shownState: AudioContextState | null = null;

  /** `parent` places it: main.ts passes the bottom-left dock (see `.corner-dock` in style.css). */
  constructor(features: Readonly<AudioFeatures>, status: HudStatusSource, parent: HTMLElement) {
    this.features = features;
    this.status = status;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'debug-hud';
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    const g = this.canvas.getContext('2d');
    if (g === null) throw new Error('2D canvas not supported');
    this.g = g;
    parent.append(this.canvas);

    for (const hz of LOG_LABELS_HZ) {
      this.logAxisLabels.push({ x: hzToLogX(hz), text: hz >= 1000 ? `${hz / 1000}k` : `${hz}`, align: 'center' });
    }

    window.addEventListener('keydown', this.onKeyDown);
  }

  get visible(): boolean {
    return this._visible;
  }

  set visible(v: boolean) {
    this._visible = v;
    this.canvas.style.display = v ? '' : 'none';
  }

  toggle(): void {
    this.visible = !this._visible;
  }

  /** Call once per frame, after FeatureExtractor.update(). */
  draw(): void {
    if (!this._visible) return;
    this.syncCanvasSize();
    this.syncText();

    const g = this.g;
    g.clearRect(0, 0, W, H);
    g.fillStyle = COLOR_BG;
    g.fillRect(0, 0, W, H);

    this.drawBackground();
    this.drawSpectrum();
    this.drawWaveform();
    this.drawBands();
    this.drawMeters();
    this.drawBeat();
    this.drawSwell();
    this.drawLabels(); // last, so text stays readable on top of the plots
  }

  private drawBackground(): void {
    const g = this.g;
    g.fillStyle = COLOR_GRID;
    for (const label of this.axisLabels) g.fillRect(Math.round(label.x), SPEC_TOP, 1, SPEC_H);
    for (const label of this.logAxisLabels) g.fillRect(Math.round(label.x), LOG_TOP, 1, LOG_H);
    g.fillRect(PLOT_L, WAVE_MID, PLOT_W, 1);

    // The bass region: squeezed on the linear axis, roomy on the log axis.
    g.fillStyle = COLOR_BASS;
    g.fillRect(PLOT_L, SPEC_TOP, Math.max(1, this.bassEdgeX - PLOT_L), SPEC_H);
    g.fillRect(LOG_L, LOG_TOP, this.logBassEdgeX - LOG_L, LOG_H);
  }

  private drawLabels(): void {
    const g = this.g;

    g.fillStyle = COLOR_TEXT;
    g.textAlign = 'left';
    g.fillText(this.infoText, PAD, 3);
    g.fillText(this.fastText, PAD, 13);
    g.fillText(this.logText, LOG_L, LOG_LABEL_Y);
    g.fillText('beat', PAD, BEAT_Y + 1);
    g.fillText('swell', PAD, SWELL_Y + 1);
    g.fillText(this.beatText, LAMP_X + LAMP_R + 8, BEAT_Y + 1);
    g.fillStyle = COLOR_DIM;
    g.textAlign = 'right';
    g.fillText(this.statusText, W - PAD, 3);
    g.fillText('linear · raw bins', PLOT_R, SPEC_TOP + 2);

    g.fillStyle = COLOR_BASS_TEXT;
    g.textAlign = 'left';
    g.fillText(BASS_LABEL, this.bassEdgeX + 3, SPEC_TOP + 2);
    g.fillStyle = COLOR_BG; // a backdrop: this label sits on top of the tallest bars
    g.fillRect(LOG_L, LOG_TOP, 30, 13);
    g.fillStyle = COLOR_BASS_TEXT;
    g.fillText('bass', LOG_L + 3, LOG_TOP + 2);

    g.fillStyle = COLOR_DIM;
    for (const label of this.axisLabels) {
      g.textAlign = label.align;
      g.fillText(label.text, label.x, AXIS_Y);
    }
    for (const label of this.logAxisLabels) {
      g.textAlign = label.align;
      g.fillText(label.text, label.x, LOG_AXIS_Y);
    }
    g.textAlign = 'center';
    for (let i = 0; i < METERS.length; i++) {
      g.fillText(METERS[i].label, METER_L + i * METER_SLOT + METER_W / 2, LOG_AXIS_Y);
    }
    g.textAlign = 'left';
    g.fillText(this.waveText, PLOT_L, WAVE_LABEL_Y);
  }

  private drawSpectrum(): void {
    const g = this.g;
    const freq = this.features.spectrum;
    const bins = freq.length;

    // The spectrum analyser's output (the long window). One x position per
    // pixel column. Usually several bins share a column, so
    // take their max (averaging would hide narrow peaks like the pad's sines).
    // At small fftSizes there are fewer bins than pixels, and the stair-steps
    // you see are the actual frequency resolution.
    g.beginPath();
    g.moveTo(PLOT_L, SPEC_BOTTOM);
    for (let x = 0; x < PLOT_W; x++) {
      const b0 = Math.floor((x * bins) / PLOT_W);
      const b1 = Math.max(b0 + 1, Math.floor(((x + 1) * bins) / PLOT_W));
      let peak = 0;
      for (let b = b0; b < b1; b++) if (freq[b] > peak) peak = freq[b];
      g.lineTo(PLOT_L + x + 0.5, SPEC_BOTTOM - (peak / 255) * SPEC_H);
    }
    g.lineTo(PLOT_R, SPEC_BOTTOM);
    g.closePath();
    if (this.specGradient !== null) g.fillStyle = this.specGradient;
    g.fill();
  }

  private drawWaveform(): void {
    const g = this.g;
    const wave = this.features.waveform;
    const n = wave.length;

    g.beginPath();
    for (let x = 0; x < PLOT_W; x++) {
      const s = wave[Math.floor((x * n) / PLOT_W)];
      const y = WAVE_MID - Math.max(-1, Math.min(1, s)) * WAVE_HALF;
      if (x === 0) g.moveTo(PLOT_L, y);
      else g.lineTo(PLOT_L + x, y);
    }
    g.strokeStyle = COLOR_WAVE;
    g.lineWidth = 1;
    g.stroke();
  }

  /**
   * One bar per log band, equally wide. Because the bands are log-spaced, equal
   * widths ARE a log frequency axis. At small fftSizes the leftmost bands are
   * narrower than a bin, so they interpolate between bins instead of reading
   * their own (see bandSamplers); a larger spectrum fftSize separates them.
   */
  private drawBands(): void {
    const g = this.g;
    const bands = this.features.bands;
    const n = bands.length;
    const step = LOG_W / n;
    const gap = step >= 3 ? 1 : 0;
    if (this.logGradient !== null) g.fillStyle = this.logGradient;
    for (let i = 0; i < n; i++) {
      const h = bands[i] * LOG_H;
      const x0 = LOG_L + i * step;
      g.fillRect(x0, LOG_BOTTOM - h, Math.max(1, step - gap), h);
    }
  }

  private drawMeters(): void {
    const g = this.g;
    const f = this.features;
    for (let i = 0; i < METERS.length; i++) {
      const m = METERS[i];
      const x = METER_L + i * METER_SLOT;
      const h = f[m.key] * LOG_H;
      g.fillStyle = COLOR_TRACK;
      g.fillRect(x, LOG_TOP, METER_W, LOG_H);
      g.fillStyle = m.color;
      g.fillRect(x, LOG_BOTTOM - h, METER_W, h);
    }
  }

  /**
   * The beat detector's raw input vs. its trigger level: a beat fires when the
   * bar first pokes past the white tick. The faint mark is 1.0 (a bass bin at
   * the analyser's maxDecibels); loud kicks can go past it.
   */
  private drawBeat(): void {
    const g = this.g;
    const f = this.features;
    g.fillStyle = COLOR_TRACK;
    g.fillRect(BEAT_BAR_L, BEAT_Y, BEAT_BAR_W, BEAT_H);
    g.fillStyle = COLOR_GRID;
    g.fillRect(beatX(1), BEAT_Y, 1, BEAT_H);
    g.fillStyle = COLOR_BASS_TEXT;
    g.fillRect(BEAT_BAR_L, BEAT_Y, beatX(f.beatEnergy) - BEAT_BAR_L, BEAT_H);
    g.fillStyle = COLOR_TRIGGER;
    g.fillRect(beatX(f.beatTrigger) - 1, BEAT_Y - 3, 2, BEAT_H + 6);

    // The lamp: beatPulse is 1 on a beat and decays, so the flash fades out smoothly.
    const cy = BEAT_Y + BEAT_H / 2;
    g.beginPath();
    g.arc(LAMP_X, cy, LAMP_R, 0, Math.PI * 2);
    g.fillStyle = COLOR_TRACK;
    g.fill();
    if (f.beatPulse > 0.01) {
      g.globalAlpha = f.beatPulse;
      g.fillStyle = '#ff3d6e';
      g.fill();
      g.globalAlpha = 1;
    }
  }

  /**
   * The swell's input vs. its range: the bar is the band mean (0..1 across the
   * bar), the white ticks are the effective floor and full levels. Below the
   * floor the swell heads for 0, past full for 1, and in between it follows
   * the bar's position between the ticks. In auto range mode the ticks move:
   * they snap outward when the bar passes them and close back in around it
   * within about half a second. The lamp shows the swell itself; its quick
   * attack/release (~40–60 ms) only smooths it a little, so it follows the
   * bar closely.
   */
  private drawSwell(): void {
    const g = this.g;
    const f = this.features;
    g.fillStyle = COLOR_TRACK;
    g.fillRect(BEAT_BAR_L, SWELL_Y, BEAT_BAR_W, SWELL_H);
    g.fillStyle = COLOR_SWELL;
    g.fillRect(BEAT_BAR_L, SWELL_Y, swellX(f.spectrumLevel) - BEAT_BAR_L, SWELL_H);
    g.fillStyle = COLOR_TRIGGER;
    g.fillRect(swellX(f.swellFloor) - 1, SWELL_Y - 3, 2, SWELL_H + 6);
    g.fillRect(swellX(f.swellFull) - 1, SWELL_Y - 3, 2, SWELL_H + 6);

    const cy = SWELL_Y + SWELL_H / 2;
    g.beginPath();
    g.arc(LAMP_X, cy, LAMP_R, 0, Math.PI * 2);
    g.fillStyle = COLOR_TRACK;
    g.fill();
    if (f.swell > 0.01) {
      g.globalAlpha = f.swell;
      g.fillStyle = COLOR_SWELL;
      g.fill();
      g.globalAlpha = 1;
    }
  }

  /** Matches the backing store to devicePixelRatio, which changes when the window moves to another screen. */
  private syncCanvasSize(): void {
    const dpr = window.devicePixelRatio || 1;
    if (dpr === this.dpr) return;
    this.dpr = dpr;
    this.canvas.width = Math.round(W * dpr);
    this.canvas.height = Math.round(H * dpr);

    // Resizing a canvas resets all context state, so set it up again here.
    // After this transform we can draw in CSS pixels.
    const g = this.g;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.font = FONT;
    g.textBaseline = 'top';
    this.specGradient = verticalGradient(g, SPEC_BOTTOM, SPEC_TOP);
    this.logGradient = verticalGradient(g, LOG_BOTTOM, LOG_TOP);
  }

  private syncText(): void {
    const f = this.features;
    if (f.sampleRate !== this.shownSampleRate) {
      // The linear axis depends on the sample rate (it ends at Nyquist = sampleRate / 2).
      this.shownSampleRate = f.sampleRate;
      const nyquist = f.sampleRate / 2;
      this.axisLabels.length = 0;
      for (let hz = 0; hz <= nyquist; hz += LABEL_STEP_HZ) {
        const align: CanvasTextAlign = hz === 0 ? 'left' : hz + LABEL_STEP_HZ > nyquist ? 'right' : 'center';
        this.axisLabels.push({ x: hzToX(hz, nyquist), text: hz === 0 ? '0' : `${hz / 1000}k`, align });
      }
      this.bassEdgeX = hzToX(BASS_EDGE_HZ, nyquist);
      this.shownFftSize = 0; // force the info text to refresh too
    }
    if (f.fftSize !== this.shownFftSize || f.fastFftSize !== this.shownFastFftSize) {
      this.shownFftSize = f.fftSize;
      this.shownFastFftSize = f.fastFftSize;
      // An FFT looks at the last fftSize samples, so that's also roughly how
      // far the analysis lags behind (and how long it smears a quick hit).
      const spectrumMs = (f.fftSize / f.sampleRate) * 1000;
      const fastMs = (f.fastFftSize / f.sampleRate) * 1000;
      this.infoText = `spectrum fft ${f.fftSize} · ${f.binHz.toFixed(2)} Hz bins · ${spectrumMs.toFixed(0)} ms`;
      this.fastText = `fast fft ${f.fastFftSize} (meters, beats) · ${fastMs.toFixed(0)} ms · ${f.sampleRate} Hz`;
      // The waveform is the fast analyser's window.
      this.waveText = `waveform · last ${fastMs.toFixed(1)} ms (${f.fastFftSize} samples)`;
    }
    if (f.bands.length !== this.shownBandCount) {
      this.shownBandCount = f.bands.length;
      this.logText = `log bands · ${f.bands.length} · ${BAND_MIN_HZ} Hz–${BAND_MAX_HZ / 1000} kHz`;
    }
    if (f.beatCount !== this.shownBeatCount) {
      this.shownBeatCount = f.beatCount;
      this.beatText = `beats ${f.beatCount}`;
    }
    const state = this.status.context.state;
    const source = this.status.source;
    if (source !== this.shownSource || state !== this.shownState) {
      this.shownSource = source;
      this.shownState = state;
      this.statusText = state === 'running' ? SOURCE_LABEL[source] : `${SOURCE_LABEL[source]} (${state})`;
    }
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    // Don't steal the key while the user is typing into a GUI field.
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
    if (e.key === 'h' || e.key === 'H') this.toggle();
  };
}

function hzToX(hz: number, nyquist: number): number {
  return PLOT_L + (hz / nyquist) * PLOT_W;
}

/** x of a beat-energy value on the beat row, clamped to the bar. */
function beatX(value: number): number {
  return BEAT_BAR_L + Math.min(1, Math.max(0, value / BEAT_VIEW_MAX)) * BEAT_BAR_W;
}

/** x of a 0..1 value on the swell row, clamped to the bar. */
function swellX(value: number): number {
  return BEAT_BAR_L + Math.min(1, Math.max(0, value)) * BEAT_BAR_W;
}

/** x of a frequency on the log-bands axis: equal ratios → equal distances. */
function hzToLogX(hz: number): number {
  return LOG_L + (Math.log(hz / BAND_MIN_HZ) / Math.log(BAND_MAX_HZ / BAND_MIN_HZ)) * LOG_W;
}

function verticalGradient(g: CanvasRenderingContext2D, bottom: number, top: number): CanvasGradient {
  const gradient = g.createLinearGradient(0, bottom, 0, top);
  gradient.addColorStop(0, '#1e5bff');
  gradient.addColorStop(0.6, '#00d5ff');
  gradient.addColorStop(1, '#ff4fd8');
  return gradient;
}
