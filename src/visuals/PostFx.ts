import {
  HalfFloatType,
  Vector2,
  WebGLRenderTarget,
} from 'three';
import type { PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { AudioFeatures } from '../types';
import { bloomStrength } from './polish';

/**
 * Post-processing: instead of drawing the scene straight to the screen, draw
 * it into an off-screen image (a RENDER TARGET: a texture the GPU can draw
 * into), then run full-screen image filters ("passes") over it:
 *
 *   RenderPass  → draws the scene into the target
 *   BloomPass   → finds the bright pixels, blurs them at several sizes and
 *                 adds the blur back, so bright things glow
 *   OutputPass  → tone mapping + linear → sRGB, once, onto the canvas
 */
export class PostFx {
  /** GUI toggle. Off = bypass the composer and draw straight to the canvas. */
  enabled = true;
  // strength = base + level × levelGain + beatPulse × beatGain (see bloomStrength).
  // Music keeps `level` around 0.5–0.9, so this rests near 0.5 and peaks around
  // 0.7 on a loud beat. Much higher and the glow swamps the orb's surface
  // detail. The beat flash is small on purpose: the orb's swell already
  // reacts to the kick (and to everything else), so the bloom only accents it.
  base = 0.3;
  levelGain = 0.3;
  beatGain = 0.15;

  private readonly renderer: WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;

  constructor(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera) {
    this.renderer = renderer;

    // Two things the canvas gave us for free that an off-screen target does not:
    //  - HDR: the default target stores 8 bits per channel, which clips every
    //    value at 1.0. A half-float target keeps values above 1 (a bright rim,
    //    a loud bar), and the bloom threshold needs them to tell "bright" from "white".
    //  - Anti-aliasing: `antialias: true` only smooths the canvas itself.
    //    Scenes drawn into a plain target get jagged edges, so we ask for
    //    4× MSAA (multisampling) on the target.
    const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    // Resolution is a placeholder; resize() sets the real one. radius: how far
    // the glow spreads. threshold: only pixels whose luminance is above it glow.
    // 1.0 is "white" in linear HDR, so only things brighter than white bloom
    // (in this scene, mainly the orb's rim). Lower thresholds also catch
    // plain bright colours: a yellow or green orb surface (luminance ~0.9)
    // would glow all over and wash out its detail.
    this.bloom = new UnrealBloomPass(new Vector2(1, 1), 1, 0.6, 1.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  get threshold(): number {
    return this.bloom.threshold;
  }
  set threshold(value: number) {
    this.bloom.threshold = value;
  }
  get radius(): number {
    return this.bloom.radius;
  }
  set radius(value: number) {
    this.bloom.radius = value;
  }

  /** Per-frame: audio drives how strongly things glow. */
  update(features: Readonly<AudioFeatures>): void {
    this.bloom.strength = bloomStrength(
      this.base,
      this.levelGain,
      this.beatGain,
      features.level,
      features.beatPulse,
    );
  }

  render(scene: Scene, camera: PerspectiveCamera, dt: number): void {
    if (this.enabled) this.composer.render(dt);
    else this.renderer.render(scene, camera);
  }

  /** Keep the composer's targets and passes the same size as the canvas. */
  resize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height); // multiplies by the pixel ratio itself
  }

  dispose(): void {
    // Frees the two render targets and every pass's targets and materials.
    this.composer.dispose();
  }
}
