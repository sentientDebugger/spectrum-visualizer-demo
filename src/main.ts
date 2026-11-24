import './style.css';
import { AudioEngine } from './audio/AudioEngine';
import { createControls } from './ui/controls';
import { DebugHud } from './ui/DebugHud';
import { showStartOverlay } from './ui/StartOverlay';

/** Dev-only handle for inspecting live state from the browser console (plan §5). */
interface VizDevHook {
  engine: AudioEngine;
  // Phase 2 adds `features`; Phase 3 adds `stage`.
}

declare global {
  interface Window {
    __viz?: VizDevHook;
  }
}

async function main(): Promise<void> {
  await showStartOverlay();

  // Browsers only let audio start in response to a user gesture (autoplay
  // policy). The promise above resolves inside the click handler, and this
  // continuation runs right after it in the same task, so we still count as
  // "inside the click". Don't put another `await` before this line.
  const engine = new AudioEngine();
  const hud = new DebugHud(engine);
  createControls(engine, hud);

  if (import.meta.env.DEV) {
    window.__viz = { engine };
  }

  // Temporary render loop, just for the HUD. Phase 3 replaces it with
  // renderer.setAnimationLoop. Nothing in here may allocate.
  const frame = (): void => {
    hud.draw();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

void main();
