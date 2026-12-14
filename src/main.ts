import './style.css';
import { AudioEngine } from './audio/AudioEngine';
import { FeatureExtractor } from './audio/FeatureExtractor';
import type { AudioFeatures } from './types';
import { createControls } from './ui/controls';
import { DebugHud } from './ui/DebugHud';
import { showStartOverlay } from './ui/StartOverlay';
import { Transport } from './ui/Transport';
import { ParticleField } from './visuals/ParticleField';
import { Palette } from './visuals/Palette';
import { PulsingOrb } from './visuals/PulsingOrb';
import { SpectrumRing } from './visuals/SpectrumRing';
import { Stage } from './visuals/Stage';

/** Dev-only handle for inspecting live state from the browser console (`window.__viz`). */
interface VizDevHook {
  engine: AudioEngine;
  extractor: FeatureExtractor;
  /** The live object, updated in place every frame. */
  features: Readonly<AudioFeatures>;
  stage: Stage;
}

declare global {
  interface Window {
    __viz?: VizDevHook;
  }
}

/** Viewport width (px) at or below which the panel and HUD start tucked away: phones and most tablets. */
const NARROW_MAX_WIDTH = 1024;

async function main(): Promise<void> {
  await showStartOverlay();

  // Browsers only let audio start in response to a user gesture (autoplay
  // policy). The promise above resolves inside the click handler, and this
  // continuation runs right after it in the same task, so we still count as
  // "inside the click". Don't put another `await` before this line.
  const engine = new AudioEngine();
  const extractor = new FeatureExtractor(engine.spectrumAnalyser, engine.fastAnalyser);
  // The bottom-left corner holds the debug HUD, with the transport bar (a
  // loaded file's position and seek slider) stacked on top. See style.css.
  const dock = document.createElement('div');
  dock.className = 'corner-dock';
  document.body.append(dock);
  const hud = new DebugHud(extractor.features, engine, dock);
  const transport = new Transport(engine, dock);

  // The Stage owns the renderer, camera and render loop. The canvas sits behind
  // the HUD and the GUI (see style.css).
  const stage = new Stage();
  // One shared hue offset that drifts over time; ring, orb and particles add it to their colours.
  const palette = new Palette();
  const ring = new SpectrumRing(palette);
  stage.add(ring);
  // The orb floats inside the ring; its shape and color come from its own shaders.
  const orb = new PulsingOrb(palette);
  stage.add(orb);
  const particles = new ParticleField(palette);
  stage.add(particles);
  const gui = createControls(engine, extractor, hud, stage, ring, orb, particles, palette);

  // Go by viewport width, checked once at startup: on a narrow screen (a phone,
  // a tablet, or just a narrow desktop window) the panel and HUD would cover the
  // visuals, so start with the panel collapsed and the HUD hidden. Both stay
  // close: tap the panel's title, then tick its "debug HUD (H)" checkbox (or
  // press H with a keyboard).
  if (window.matchMedia(`(max-width: ${NARROW_MAX_WIDTH}px)`).matches) {
    gui.close();
    hud.visible = false;
  }

  if (import.meta.env.DEV) {
    window.__viz = { engine, extractor, features: extractor.features, stage };
  }

  // The frame order matters: analysis first, so visuals read this frame's
  // features; then the visuals; then the Stage renders; then the 2D overlays.
  // dt (clamped to 0.1 s) and elapsed come from the Stage's Timer. Nothing in
  // these callbacks may allocate.
  stage.start(
    (dt, elapsed) => {
      extractor.update(dt);
      palette.update(dt);
      stage.update(extractor.features);
      for (let i = 0; i < stage.visuals.length; i++) {
        stage.visuals[i]?.update(extractor.features, dt, elapsed);
      }
    },
    () => {
      hud.draw();
      transport.update();
    },
  );
}

void main();
