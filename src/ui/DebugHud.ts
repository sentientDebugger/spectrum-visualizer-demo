import type { AudioEngine, SourceKind } from '../audio/AudioEngine';

// Canvas size in CSS pixels. The backing store is multiplied by devicePixelRatio
// so lines and text stay crisp on HiDPI ("Retina") screens.
const W = 440;
const H = 200;
const PAD = 8;
const PLOT_L = PAD;
const PLOT_R = W - PAD;
const PLOT_W = PLOT_R - PLOT_L;
const SPEC_TOP = 24;
const SPEC_BOTTOM = 128;
const SPEC_H = SPEC_BOTTOM - SPEC_TOP;
const AXIS_Y = 132;
const WAVE_LABEL_Y = 147;
const WAVE_TOP = 160;
const WAVE_BOTTOM = H - PAD;
const WAVE_MID = (WAVE_TOP + WAVE_BOTTOM) / 2;
const WAVE_HALF = (WAVE_BOTTOM - WAVE_TOP) / 2;

const BASS_EDGE_HZ = 250;
const LABEL_STEP_HZ = 4000;

const COLOR_BG = 'rgba(8, 10, 18, 0.82)';
const COLOR_GRID = 'rgba(255, 255, 255, 0.08)';
const COLOR_TEXT = '#aeb4c8';
const COLOR_DIM = '#6b7186';
const COLOR_BASS = 'rgba(255, 170, 60, 0.22)';
const COLOR_BASS_TEXT = '#ffb347';
const COLOR_WAVE = '#9cff8a';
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

/**
 * A 2D canvas overlay showing the analyser's raw output.
 *
 * The spectrum is drawn on a LINEAR frequency axis on purpose. FFT bins are
 * evenly spaced in Hz (binHz apart), but we hear pitch logarithmically: every
 * octave doubles the frequency. So on a linear axis the whole bass region
 * (20–250 Hz, over 3 octaves) gets about 1% of the width, while the top octave
 * alone (12–24 kHz at 48 kHz) takes half. The orange strip on the left marks
 * that squeezed bass. Phase 2 fixes this with log-spaced bands.
 *
 * For now it reads the analyser directly; Phase 2 switches it to AudioFeatures.
 */
export class DebugHud {
  private readonly engine: AudioEngine;
  private readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  private _visible = true;
  private dpr = 0;
  private gradient: CanvasGradient | null = null;

  // Reused every frame; reallocated only when fftSize changes. Typed as
  // <ArrayBuffer> because the analyser methods only accept arrays backed by a
  // plain ArrayBuffer (not a SharedArrayBuffer).
  private freq: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private wave: Float32Array<ArrayBuffer> = new Float32Array(0);

  // Text is rebuilt only when what it shows changes, not every frame.
  private readonly axisLabels: AxisLabel[] = [];
  private readonly bassEdgeX: number;
  private infoText = '';
  private waveText = '';
  private statusText = '';
  private shownFftSize = 0;
  private shownSource: SourceKind | null = null;
  private shownState: AudioContextState | null = null;

  constructor(engine: AudioEngine) {
    this.engine = engine;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'debug-hud';
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    const g = this.canvas.getContext('2d');
    if (g === null) throw new Error('2D canvas not supported');
    this.g = g;
    document.body.append(this.canvas);

    // The sample rate is fixed for the context's lifetime, so the axis is too.
    const nyquist = engine.sampleRate / 2;
    for (let hz = 0; hz <= nyquist; hz += LABEL_STEP_HZ) {
      const align: CanvasTextAlign = hz === 0 ? 'left' : hz + LABEL_STEP_HZ > nyquist ? 'right' : 'center';
      this.axisLabels.push({ x: hzToX(hz, nyquist), text: hz === 0 ? '0' : `${hz / 1000}k`, align });
    }
    this.bassEdgeX = hzToX(BASS_EDGE_HZ, nyquist);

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

  /** Call once per frame. */
  draw(): void {
    if (!this._visible) return;
    this.syncCanvasSize();
    this.syncBuffers();
    this.syncText();

    const analyser = this.engine.analyser;
    // Magnitudes are converted to dB, then [minDecibels, maxDecibels] is mapped
    // to 0..255 (and clamped). That's why loud sounds pin bars to the top.
    analyser.getByteFrequencyData(this.freq);
    // The raw samples of the same window, -1..1.
    analyser.getFloatTimeDomainData(this.wave);

    const g = this.g;
    g.clearRect(0, 0, W, H);
    g.fillStyle = COLOR_BG;
    g.fillRect(0, 0, W, H);

    this.drawBackground();
    this.drawSpectrum();
    this.drawWaveform();
    this.drawLabels(); // last, so text stays readable on top of the spectrum
  }

  private drawBackground(): void {
    const g = this.g;
    g.fillStyle = COLOR_GRID;
    for (const label of this.axisLabels) g.fillRect(Math.round(label.x), SPEC_TOP, 1, SPEC_H);
    g.fillRect(PLOT_L, WAVE_MID, PLOT_W, 1);

    // The squeezed bass region.
    g.fillStyle = COLOR_BASS;
    g.fillRect(PLOT_L, SPEC_TOP, Math.max(1, this.bassEdgeX - PLOT_L), SPEC_H);
  }

  private drawLabels(): void {
    const g = this.g;

    g.fillStyle = COLOR_TEXT;
    g.textAlign = 'left';
    g.fillText(this.infoText, PAD, 6);
    g.fillStyle = COLOR_DIM;
    g.textAlign = 'right';
    g.fillText(this.statusText, W - PAD, 6);

    g.fillStyle = COLOR_BASS_TEXT;
    g.textAlign = 'left';
    g.fillText('← bass ≤250 Hz', this.bassEdgeX + 3, SPEC_TOP + 2);

    g.fillStyle = COLOR_DIM;
    for (const label of this.axisLabels) {
      g.textAlign = label.align;
      g.fillText(label.text, label.x, AXIS_Y);
    }
    g.textAlign = 'left';
    g.fillText(this.waveText, PLOT_L, WAVE_LABEL_Y);
  }

  private drawSpectrum(): void {
    const g = this.g;
    const freq = this.freq;
    const bins = freq.length;

    // One x position per pixel column. Usually several bins share a column, so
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
    if (this.gradient !== null) g.fillStyle = this.gradient;
    g.fill();
  }

  private drawWaveform(): void {
    const g = this.g;
    const wave = this.wave;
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
    this.gradient = g.createLinearGradient(0, SPEC_BOTTOM, 0, SPEC_TOP);
    this.gradient.addColorStop(0, '#1e5bff');
    this.gradient.addColorStop(0.6, '#00d5ff');
    this.gradient.addColorStop(1, '#ff4fd8');
  }

  private syncBuffers(): void {
    const analyser = this.engine.analyser;
    if (this.freq.length !== analyser.frequencyBinCount) {
      // frequencyBinCount = fftSize / 2: frequencies above Nyquist (sampleRate / 2)
      // can't be represented, so only half the FFT output is useful.
      this.freq = new Uint8Array(analyser.frequencyBinCount);
      this.wave = new Float32Array(analyser.fftSize);
    }
  }

  private syncText(): void {
    const engine = this.engine;
    const fftSize = engine.analyser.fftSize;
    if (fftSize !== this.shownFftSize) {
      this.shownFftSize = fftSize;
      const windowMs = (fftSize / engine.sampleRate) * 1000;
      this.infoText = `${engine.sampleRate} Hz · fft ${fftSize} · ${fftSize / 2} bins · bin ${engine.binHz.toFixed(2)} Hz`;
      // The FFT looks at the last fftSize samples, so that's also the stretch of
      // time the waveform shows (and roughly how far the analysis lags behind).
      this.waveText = `waveform · last ${windowMs.toFixed(1)} ms (fftSize samples)`;
    }
    const state = engine.context.state;
    if (engine.source !== this.shownSource || state !== this.shownState) {
      this.shownSource = engine.source;
      this.shownState = state;
      this.statusText = state === 'running' ? SOURCE_LABEL[engine.source] : `${SOURCE_LABEL[engine.source]} (${state})`;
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
