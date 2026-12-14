import {
  BoxGeometry,
  Color,
  Group,
  InstancedMesh,
  MeshStandardMaterial,
  Object3D,
  SRGBColorSpace,
} from 'three';
import type { AudioFeatures, Visual } from '../types';
import type { Palette } from './Palette';
import { wrapHue } from './polish';
import { ringAngle, ringFacingY, ringSpacing } from './ringLayout';

// Hue sweep (0..1 on the HSL wheel): 0.02 is orange-red for the bass, 0.62 is
// blue for the treble, passing through yellow/green/cyan on the way.
const HUE_BASS = 0.02;
const HUE_TREBLE = 0.62;
const BAR_FILL = 0.82; // bar width as a fraction of the gap between neighbours
const MAX_BAR_DEPTH = 0.4; // keeps bars slim in radial direction when there are few of them
const MIN_HEIGHT = 0.05; // silent bars stay visible as a thin base

/**
 * One box per frequency band, standing on a circle.
 *
 * Why an InstancedMesh: 64 separate Meshes would be 64 draw calls, each a
 * round trip of CPU → GPU work. An InstancedMesh draws the same geometry N
 * times in ONE call; only a per-instance matrix (and color) differs.
 */
export class SpectrumRing implements Visual {
  /** Stable parent. The InstancedMesh inside is swapped when the band count changes. */
  readonly object = new Group();

  // Public fields: the GUI binds to these directly.
  radius = 3;
  maxHeight = 2;
  visible = false;

  private mesh: InstancedMesh | null = null;
  private readonly palette: Palette;

  constructor(palette: Palette) {
    this.palette = palette;
  }

  // Reused every frame so the per-frame path allocates nothing.
  private readonly dummy = new Object3D();
  private readonly color = new Color();

  update(features: Readonly<AudioFeatures>, _dt: number, _elapsed: number): void {
    this.object.visible = this.visible;
    if (!this.visible) return;

    // `bands` is replaced when the band count changes, so read it fresh each frame.
    const bands = features.bands;
    const n = bands.length;
    if (n === 0) return;
    if (this.mesh === null || this.mesh.count !== n) this.rebuild(n);
    const mesh = this.mesh;
    if (mesh === null || mesh.instanceColor === null) return;

    // Fit the bar width to the circumference so neighbours nearly touch.
    const width = ringSpacing(this.radius, n) * BAR_FILL;
    const depth = Math.min(width, MAX_BAR_DEPTH);

    for (let i = 0; i < n; i++) {
      const value = bands[i] ?? 0;
      const theta = ringAngle(i, n);

      // An instance matrix packs position, rotation and scale into one 4×4
      // matrix. Object3D builds it for us: set the three parts, then
      // updateMatrix() bakes them into dummy.matrix, which we copy into the mesh.
      this.dummy.position.set(Math.cos(theta) * this.radius, 0, Math.sin(theta) * this.radius);
      this.dummy.rotation.y = ringFacingY(theta);
      this.dummy.scale.set(width, MIN_HEIGHT + value * this.maxHeight, depth);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);

      // Hue by position, lightness by loudness: quiet bars are dim, loud ones glow.
      // SRGBColorSpace: HSL is a "how it looks on screen" model, i.e. sRGB.
      // Without it, Three.js reads the numbers as LINEAR light (its internal
      // working space), and the conversion to sRGB for display brightens them
      // into washed-out pastels.
      // The shared palette shifts the whole sweep; wrapHue keeps it on the wheel.
      const hue = wrapHue(this.palette.shift + HUE_BASS + (HUE_TREBLE - HUE_BASS) * (i / Math.max(1, n - 1)));
      this.color.setHSL(hue, 0.85, 0.25 + 0.4 * value, SRGBColorSpace);
      mesh.setColorAt(i, this.color);
    }

    // The GPU holds its own copy of these buffers; flag them for re-upload.
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.removeMesh();
  }

  /** Builds a fresh InstancedMesh for `count` bars (only when the count changes). */
  private rebuild(count: number): void {
    this.removeMesh();
    // MeshStandardMaterial reacts to lights (diffuse + specular shading), which
    // is what makes the boxes read as 3D. Without lights in the scene it is black.
    const material = new MeshStandardMaterial({ roughness: 0.45, metalness: 0.15 });
    const mesh = new InstancedMesh(createBarGeometry(), material, count);
    // Allocates the per-instance color buffer so update() can fill it in place.
    mesh.setColorAt(0, this.color.set('#ffffff'));
    // The bounding sphere is computed from the geometry at the origin, not from
    // the instances, so frustum culling could hide bars that are in view.
    mesh.frustumCulled = false;
    this.object.add(mesh);
    this.mesh = mesh;
  }

  private removeMesh(): void {
    if (this.mesh === null) return;
    this.object.remove(this.mesh);
    // GPU resources aren't garbage collected: free them explicitly.
    this.mesh.geometry.dispose();
    if (!Array.isArray(this.mesh.material)) this.mesh.material.dispose();
    this.mesh.dispose(); // the instance matrix/color buffers
    this.mesh = null;
  }
}

function createBarGeometry(): BoxGeometry {
  const box = new BoxGeometry(1, 1, 1);
  // A box is centered on its origin, so scaling its height would grow it both
  // up and down. Shifting the geometry up by half makes y = 0 its bottom
  // face, and bars then grow upward from the floor.
  box.translate(0, 0.5, 0);
  return box;
}
