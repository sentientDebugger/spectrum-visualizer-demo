import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  Points,
  PointsMaterial,
  SRGBColorSpace,
} from 'three';
import type { AudioFeatures, Visual } from '../types';
import type { Palette } from './Palette';
import { wrapHue } from './polish';

const COUNT = 4000;
const INNER_RADIUS = 6;
const OUTER_RADIUS = 15;
const BASE_HUE = 0.58; // blue; the palette drifts it
const BASE_SIZE = 0.05;
const BASE_OPACITY = 0.25;

/**
 * A static cloud of points in a spherical shell around the scene.
 *
 * ADDITIVE BLENDING: normally a new pixel replaces what is behind it. Additive
 * blending ADDS its colour to what is already there, so overlapping points get
 * brighter and never hide each other. Order stops mattering (so no depth
 * writes), and on a dark background it looks like light, not paint.
 */
export class ParticleField implements Visual {
  readonly object: Points<BufferGeometry, PointsMaterial>;
  visible = true;

  private readonly sprite = createSoftDot();
  private readonly color = new Color();

  private readonly palette: Palette;

  constructor(palette: Palette) {
    this.palette = palette;
    const positions = new Float32Array(COUNT * 3);
    const inner3 = INNER_RADIUS ** 3;
    const outer3 = OUTER_RADIUS ** 3;
    for (let i = 0; i < COUNT; i++) {
      // Uniform direction on a sphere, and a radius whose CUBE is uniform, so
      // points spread evenly through the shell's volume (not bunched inside).
      const z = Math.random() * 2 - 1;
      const phi = Math.random() * Math.PI * 2;
      const ring = Math.sqrt(1 - z * z);
      const r = Math.cbrt(inner3 + Math.random() * (outer3 - inner3));
      positions[i * 3] = r * ring * Math.cos(phi);
      positions[i * 3 + 1] = r * z;
      positions[i * 3 + 2] = r * ring * Math.sin(phi);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    const material = new PointsMaterial({
      size: BASE_SIZE,
      sizeAttenuation: true, // farther points look smaller, like real depth
      map: this.sprite,
      transparent: true,
      opacity: BASE_OPACITY,
      blending: AdditiveBlending,
      depthWrite: false,
      fog: false, // the shell is mostly past the fog's far distance
    });
    this.object = new Points(geometry, material);
    // Points are placed on the CPU and never move individually, so the bounding
    // sphere is right, but the shell surrounds the camera: skip culling anyway.
    this.object.frustumCulled = false;
  }

  update(features: Readonly<AudioFeatures>, dt: number, _elapsed: number): void {
    this.object.visible = this.visible;
    if (!this.visible) return;
    // Rotating the whole cloud is far cheaper than moving 4000 points on the CPU.
    this.object.rotation.y += dt * (0.02 + features.level * 0.3);
    const m = this.object.material;
    m.size = BASE_SIZE * (1 + features.treble * 1.5);
    m.opacity = Math.min(1, BASE_OPACITY + features.treble * 0.6);
    m.color.copy(this.color.setHSL(wrapHue(BASE_HUE + this.palette.shift), 0.7, 0.6, SRGBColorSpace));
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.object.material.dispose();
    this.sprite.dispose();
  }
}

/** A soft round dot, drawn once. Without it each point renders as a hard square. */
function createSoftDot(): CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx !== null) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
