import { Color, IcosahedronGeometry, Mesh, ShaderMaterial, SRGBColorSpace } from 'three';
import type { AudioFeatures, Visual } from '../types';
import type { Palette } from './Palette';
import { wrapHue } from './polish';
import { ORB_CENTER_Y, ORB_SHAPE } from './orbShape';
// `?raw` is a Vite feature: it imports the file's text as a string. The GLSL
// is compiled by the GPU driver at runtime, not by TypeScript or Vite, so a
// typo there only shows up as an error in the browser console.
import noiseGlsl from './shaders/noise.glsl?raw';
import fragmentGlsl from './shaders/orb.frag.glsl?raw';
import vertexGlsl from './shaders/orb.vert.glsl?raw';

/**
 * Subdivision level of the icosahedron. 48 splits each of its 20 faces into
 * 49² small triangles (~48k in all): fine enough that the noise bumps look
 * smooth, cheap for a GPU.
 */
const DETAIL = 48;
/**
 * Starting noise frequency. The shader samples the noise at
 * position × noiseScale, so across the orb's diameter (2 × ORB_SHAPE.radius
 * = 1.7) this gives 1.7 × 1.6 ≈ 2.7 noise periods: a little under three
 * bumps. (At the earlier radius of 1 it was 3.2, so the bumps are now ~18%
 * larger relative to the orb.) Kept at 1.6 because the look was tuned by eye
 * at this size.
 */
const DEFAULT_NOISE_SCALE = 1.6;
const DEFAULT_COLOR_A = '#24125e'; // deep indigo, in the dents
const DEFAULT_COLOR_B = '#ff4fb0'; // hot pink, on the bumps
/**
 * Size of the shader's band array. GLSL arrays have a fixed length, so this is
 * the most bands the orb can read: the GUI's band-count maximum. Each float
 * may take a whole vec4 uniform slot on some GPUs; 128 stays well inside
 * WebGL2's guaranteed 256 vertex uniform vectors.
 */
export const ORB_MAX_BANDS = 128;

/**
 * A sphere whose surface is pushed in and out by noise, entirely on the GPU.
 *
 * A shader is a small program the GPU runs in parallel: the vertex shader
 * once per vertex (moves the surface), the fragment shader once per pixel
 * (colors it). The CPU's whole job each frame is to hand over a few numbers,
 * the uniforms. Moving 144k vertices on the CPU instead would mean rewriting
 * and re-uploading the whole geometry every frame.
 */
export class PulsingOrb implements Visual {
  readonly object: Mesh<IcosahedronGeometry, ShaderMaterial>;

  /** GUI binds here; update() applies it like SpectrumRing.visible. */
  visible = true;

  /**
   * The uniforms, typed. ShaderMaterial keeps a reference to this very object,
   * so assigning `.value` here is what the shader sees on the next draw.
   * Names must match the `uniform` declarations in the GLSL exactly; Three.js
   * silently skips any the compiled shader doesn't use.
   */
  private readonly uniforms = {
    uTime: { value: 0 },
    uBass: { value: 0 },
    uMid: { value: 0 },
    uTreble: { value: 0 },
    uLevel: { value: 0 },
    uBeat: { value: 0 },
    uAmount: { value: ORB_SHAPE.amount },
    uNoiseScale: { value: DEFAULT_NOISE_SCALE },
    uRestAmount: { value: ORB_SHAPE.restAmount },
    uSwell: { value: 0 },
    uSwellAmount: { value: ORB_SHAPE.swellAmount },
    uKickAmount: { value: ORB_SHAPE.kickAmount },
    uTrebleAmount: { value: ORB_SHAPE.trebleAmount },
    // A Float32Array sized once: update() copies the bands into it in place.
    uBands: { value: new Float32Array(ORB_MAX_BANDS) },
    uBandCount: { value: 1 }, // 1, not 0, so the shader never indexes below 0
    uSpectrumAmount: { value: ORB_SHAPE.spectrumAmount },
    // THREE.Color stores LINEAR values. Built from a hex string, it treats the
    // hex as sRGB (how colors are written on the web) and converts it.
    uColorA: { value: new Color(DEFAULT_COLOR_A) },
    uColorB: { value: new Color(DEFAULT_COLOR_B) },
  };

  // The GUI's copies of the colors, as sRGB hex strings (see the setters).
  private colorAHex = DEFAULT_COLOR_A;
  private colorBHex = DEFAULT_COLOR_B;

  // The colours as picked, kept apart from the uniforms: the uniforms hold the
  // hue-shifted copies the shader sees, so they can't also be the originals.
  private readonly baseA = new Color(DEFAULT_COLOR_A);
  private readonly baseB = new Color(DEFAULT_COLOR_B);
  private readonly hsl = { h: 0, s: 0, l: 0 }; // reused by getHSL, never reallocated
  private readonly palette: Palette;

  constructor(palette: Palette) {
    this.palette = palette;
    const geometry = new IcosahedronGeometry(ORB_SHAPE.radius, DETAIL);
    const material = new ShaderMaterial({
      uniforms: this.uniforms,
      // Each define becomes a `#define` line in front of both shaders, so the
      // GLSL array length and ORB_MAX_BANDS can't drift apart.
      defines: { MAX_BANDS: ORB_MAX_BANDS },
      // GLSL has no imports, so shared code is pasted in front as text.
      vertexShader: `${noiseGlsl}\n${vertexGlsl}`,
      fragmentShader: fragmentGlsl,
      // ShaderMaterial ignores scene lights and fog by default: the orb's
      // color comes only from our fragment shader. toneMapped (default true)
      // is what makes `#include <tonemapping_fragment>` do anything.
    });
    this.object = new Mesh(geometry, material);
    // Float it inside the ring, clear of the floor (framing math in orbShape.ts).
    this.object.position.y = ORB_CENTER_Y;
    // Frustum culling tests the geometry's bounding sphere, computed on the CPU
    // from the undisplaced vertices. It can't know the GPU pushes them out, so
    // a bulge could be culled while on screen. The orb is always near the
    // middle of the view anyway, so skip the test.
    this.object.frustumCulled = false;
  }

  /** Extra bump depth at full bass. Writes straight into the shader's uniform. */
  get amount(): number {
    return this.uniforms.uAmount.value;
  }
  set amount(value: number) {
    this.uniforms.uAmount.value = value;
  }

  /** Outward push of the whole orb at full swell. The swell centres near 0.5 and swings with changes in the overall spectrum level. */
  get swellAmount(): number {
    return this.uniforms.uSwellAmount.value;
  }
  set swellAmount(value: number) {
    this.uniforms.uSwellAmount.value = value;
  }

  /** Extra outward push of the whole orb on a beat, on top of the swell. */
  get kickAmount(): number {
    return this.uniforms.uKickAmount.value;
  }
  set kickAmount(value: number) {
    this.uniforms.uKickAmount.value = value;
  }

  /** Outward push of a vertex whose own band is at full level (the spectrum texture). */
  get spectrumAmount(): number {
    return this.uniforms.uSpectrumAmount.value;
  }
  set spectrumAmount(value: number) {
    this.uniforms.uSpectrumAmount.value = value;
  }

  /** Noise frequency: higher = more, smaller bumps across the orb. */
  get noiseScale(): number {
    return this.uniforms.uNoiseScale.value;
  }
  set noiseScale(value: number) {
    this.uniforms.uNoiseScale.value = value;
  }

  // The colors go through hex strings on purpose. lil-gui's color picker on a
  // THREE.Color would show its LINEAR numbers as if they were sRGB, so the
  // picker and the screen would disagree. Color.set(hex) reads the hex as sRGB
  // and stores linear, like every other color in the scene. It parses a
  // string, so it runs only when the GUI changes a color, never per frame.

  /** Color of the dents (sRGB hex). */
  get colorA(): string {
    return this.colorAHex;
  }
  set colorA(hex: string) {
    this.colorAHex = hex;
    this.baseA.set(hex);
  }

  /** Color of the bumps (sRGB hex). */
  get colorB(): string {
    return this.colorBHex;
  }
  set colorB(hex: string) {
    this.colorBHex = hex;
    this.baseB.set(hex);
  }

  update(features: Readonly<AudioFeatures>, _dt: number, elapsed: number): void {
    this.object.visible = this.visible;
    if (!this.visible) return;

    // The whole per-frame cost on the CPU: copy seven numbers and the bands, then
    // hue-shift two colours (below). The features are already smoothed
    // (attack/release in FeatureExtractor), so they go in raw.
    const u = this.uniforms;
    u.uTime.value = elapsed;
    u.uBass.value = features.bass;
    u.uMid.value = features.mid;
    u.uTreble.value = features.treble;
    u.uLevel.value = features.level;
    u.uSwell.value = features.swell;
    u.uBeat.value = features.beatPulse;
    // The bands, copied into the uniform's fixed-size array (no allocation).
    // Bands past ORB_MAX_BANDS are dropped; the GUI never asks for more.
    // (A loop rather than set(subarray()), which would create a view object per frame.)
    const bands = features.bands;
    const count = Math.min(bands.length, ORB_MAX_BANDS);
    const target = u.uBands.value;
    for (let i = 0; i < count; i++) target[i] = bands[i];
    u.uBandCount.value = Math.max(1, count);

    // Palette drift: read each base colour as HSL (in sRGB, as picked), rotate
    // the hue, write it into the uniform. Same SRGBColorSpace rule as the ring.
    const hsl = this.hsl;
    this.baseA.getHSL(hsl, SRGBColorSpace);
    u.uColorA.value.setHSL(wrapHue(hsl.h + this.palette.shift), hsl.s, hsl.l, SRGBColorSpace);
    this.baseB.getHSL(hsl, SRGBColorSpace);
    u.uColorB.value.setHSL(wrapHue(hsl.h + this.palette.shift), hsl.s, hsl.l, SRGBColorSpace);
  }

  dispose(): void {
    // GPU resources aren't garbage collected: free the vertex buffers and the
    // compiled shader program explicitly.
    this.object.geometry.dispose();
    this.object.material.dispose();
  }
}
