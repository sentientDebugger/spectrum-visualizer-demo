import './style.css';
import { AudioEngine } from './audio/AudioEngine';
import { FeatureExtractor } from './audio/FeatureExtractor';
import type { AudioFeatures } from './types';
import { createControls } from './ui/controls';
import { DebugHud } from './ui/DebugHud';
import { showStartOverlay } from './ui/StartOverlay';

/** Dev-only handle for inspecting live state from the browser console (plan §5). */
interface VizDevHook {
  engine: AudioEngine;
  extractor: FeatureExtractor;
  /** The live object, updated in place every frame. */
  features: Readonly<AudioFeatures>;
  // Phase 3 adds `stage`.
}

declare global {
  interface Window {
    __viz?: VizDevHook;
  }
}

/**
 * Longest frame step we'll simulate. After a stall (a background tab, a
 * breakpoint) the next frame could report seconds of dt; clamping keeps
 * smoothing and decays from jumping.
 */
const MAX_DT = 0.1;

async function main(): Promise<void> {
  await showStartOverlay();

  // Browsers only let audio start in response to a user gesture (autoplay
  // policy). The promise above resolves inside the click handler, and this
  // continuation runs right after it in the same task, so we still count as
  // "inside the click". Don't put another `await` before this line.
  const engine = new AudioEngine();
  const extractor = new FeatureExtractor(engine.analyser);
  const hud = new DebugHud(extractor.features, engine);
  createControls(engine, extractor, hud);

  if (import.meta.env.DEV) {
    window.__viz = { engine, extractor, features: extractor.features };
  }

  // Temporary render loop, just for the HUD. Phase 3 replaces it with
  // renderer.setAnimationLoop. Nothing in here may allocate.
  let lastMs = -1;
  const frame = (nowMs: number): void => {
    // rAF passes a timestamp; dt is the real time since the previous frame, so
    // time-based smoothing behaves the same at 60, 120 or 144 Hz.
    const dt = lastMs < 0 ? 0 : Math.min(MAX_DT, (nowMs - lastMs) / 1000);
    lastMs = nowMs;
    extractor.update(dt);
    hud.draw();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

void main();
