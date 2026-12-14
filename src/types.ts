import type { Object3D } from 'three';

/**
 * Everything visuals know about the audio, refreshed once per frame by
 * FeatureExtractor. One object, mutated in place. The arrays are replaced
 * (new length) when fftSize or the band count changes, so read the field each
 * frame instead of keeping a reference to the array.
 */
export interface AudioFeatures {
  // <ArrayBuffer>: the analyser's get*Data methods only accept arrays backed by a
  // plain ArrayBuffer, so these can be filled in place every frame.
  spectrum: Uint8Array<ArrayBuffer>;   // spectrum analyser bins, 0–255 (length = fftSize / 2)
  waveform: Float32Array<ArrayBuffer>; // fast analyser time-domain samples, -1..1 (length = fastFftSize)
  bands: Float32Array;      // N log-spaced bands from the spectrum analyser, 0..1, smoothed
  bass: number;             // 0..1 smoothed, ~20–250 Hz
  mid: number;              // 0..1 smoothed, ~250–4000 Hz
  treble: number;           // 0..1 smoothed, ~4–16 kHz
  level: number;            // overall loudness (scaled RMS of waveform), 0..1, smoothed
  spectrumLevel: number;    // mean of `bands`, 0..1 (after band smoothing): the swell's input
  swell: number;            // 0..1: spectrumLevel remapped between the floor and full level, then eased (quickly). Centres near 0.5 in auto mode
  beat: boolean;            // true only on the frame a beat is detected
  beatPulse: number;        // 1 on a beat, decays toward 0 (easier to animate than a boolean)
  beatCount: number;        // total beats since start (debugging)
  sampleRate: number;
  binHz: number;            // width of one spectrum bin in Hz = sampleRate / fftSize
  fftSize: number;          // spectrum analyser window in samples (bins = fftSize / 2)
  fastFftSize: number;      // fast analyser window in samples (= waveform.length); drives bass/mid/treble, level, beats
  // Debug view of the beat detector (the HUD's "beat" row):
  beatEnergy: number;       // its input: raw bass amplitude from the fast analyser, linear, 1 = maxDecibels (≥ 0, can exceed 1)
  beatTrigger: number;      // beatEnergy must cross this for a beat: max(floor, running average × threshold)
  // Debug view of the swell (the HUD's "swell" row): the EFFECTIVE floor and full
  // level, adaptive in auto mode (they follow the source), the manual settings otherwise.
  swellFloor: number;       // spectrumLevel at or below this gives swell 0
  swellFull: number;        // spectrumLevel at or above this gives swell 1
}

export interface Visual {
  readonly object: Object3D;
  update(features: Readonly<AudioFeatures>, dt: number, elapsed: number): void;
  dispose(): void;
}
