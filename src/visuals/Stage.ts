import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  Fog,
  GridHelper,
  HemisphereLight,
  LineBasicMaterial,
  PerspectiveCamera,
  Scene,
  Timer,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import Stats from 'three/addons/libs/stats.module.js';
import type { AudioFeatures, Visual } from '../types';
import { PostFx } from './PostFx';
import { kickedFov } from './polish';

const BACKGROUND = '#05060a';
/** Longest frame step we simulate; stops a background tab from causing a jump. */
const MAX_DT = 0.1;
const BASE_FOV = 60;

/**
 * The three things every Three.js app needs:
 *  - Scene:    the tree of objects (meshes, lights) to draw.
 *  - Camera:   the viewpoint the scene is drawn from.
 *  - Renderer: draws scene-as-seen-by-camera onto a <canvas> using WebGL.
 */
export class Stage {
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly renderer: WebGLRenderer;
  readonly controls: OrbitControls;
  /** Visuals added with add(); main.ts updates them once per frame. */
  readonly visuals: Visual[] = [];
  readonly post: PostFx;
  /**
   * Degrees the fov narrows on a beat (0 = off). See update(). Kept to a
   * subtle 1°: the orb's swell already moves on every change in the music,
   * and a big camera kick on top of it reads as shake.
   */
  fovKick = 1;
  /** Latest frame step, handed to the composer. */
  private dt = 0;

  private readonly timer = new Timer();
  private readonly stats = new Stats();
  private readonly grid: GridHelper;

  constructor(parent: HTMLElement = document.body) {
    this.renderer = new WebGLRenderer({ antialias: true });
    // Retina screens report devicePixelRatio 2–3. Rendering at 3× means 9× the
    // pixels to shade for little visible gain, so cap it at 2.
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // Tone mapping squeezes bright HDR values into the displayable 0..1 range
    // with a film-like curve, so bright areas roll off instead of clipping.
    this.renderer.toneMapping = ACESFilmicToneMapping;
    const canvas = this.renderer.domElement;
    canvas.className = 'stage-canvas'; // fixed, behind the HUD and GUI (see style.css)
    parent.append(canvas);

    this.scene.background = new Color(BACKGROUND);
    // Fog fades distant things toward the background color, which adds depth.
    this.scene.fog = new Fog(BACKGROUND, 10, 28);

    // Perspective camera: fov is the vertical field of view in degrees (wider =
    // more distortion), aspect is width / height, and near/far clip anything
    // closer or farther than those distances.
    this.camera = new PerspectiveCamera(BASE_FOV, 1, 0.1, 100);
    // Up high and looking down, so the loud front bars don't hide the back of the ring.
    this.camera.position.set(0, 5, 8);

    // MeshStandardMaterial is lit physically: with no lights a mesh renders
    // black. The hemisphere light is soft ambient (sky above, ground below);
    // the directional light (like the sun) adds highlights and shading that show each box's faces.
    this.scene.add(new HemisphereLight('#aab8ff', '#1a1020', 1.2));
    const sun = new DirectionalLight('#ffffff', 2.2);
    sun.position.set(4, 8, 5);
    this.scene.add(sun);

    // A faint grid gives the eye a floor to judge height and distance against.
    this.grid = new GridHelper(24, 24, '#2a3350', '#161b2e');
    const gridMaterial = this.grid.material as LineBasicMaterial;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.5;
    this.scene.add(this.grid);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0.5, 0);
    // Damping adds inertia so drags ease out instead of stopping dead.
    // It only works if controls.update() runs every frame.
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.5; // 2 = one orbit per 30 s, so this is slow
    this.controls.update();

    // Stats' own CSS pins it top-left, which is free (GUI is top-right, HUD bottom-left).
    this.stats.dom.style.zIndex = '6';
    this.stats.dom.style.display = 'none';
    parent.append(this.stats.dom);

    this.post = new PostFx(this.renderer, this.scene, this.camera);

    this.timer.connect(document); // pauses time while the tab is hidden
    window.addEventListener('resize', this.onResize);
    this.onResize();
  }

  get statsVisible(): boolean {
    return this.stats.dom.style.display !== 'none';
  }
  set statsVisible(on: boolean) {
    this.stats.dom.style.display = on ? 'block' : 'none';
  }

  add(visual: Visual): void {
    this.visuals.push(visual);
    this.scene.add(visual.object);
  }

  /**
   * Per-frame feel driven by the audio: bloom strength and the beat fov kick.
   *
   * The kick changes the camera's FOV (zoom) instead of its position:
   * OrbitControls owns the position and rewrites it every frame from the
   * user's drag, so a position nudge would fight it. Fov is a separate dial
   * (a narrower angle magnifies the scene, a quick punch-in) that controls never touch.
   */
  update(features: Readonly<AudioFeatures>): void {
    this.post.update(features);
    const fov = kickedFov(BASE_FOV, this.fovKick, features.beatPulse);
    if (fov !== this.camera.fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix(); // the projection matrix bakes in fov
    }
  }

  /**
   * Starts the render loop. setAnimationLoop calls us once per display refresh
   * (like requestAnimationFrame, but also works for WebXR).
   * `onFrame` runs first (audio analysis, visuals), then the scene is
   * rendered, then `onAfterRender` (2D overlays).
   */
  start(
    onFrame: (dt: number, elapsed: number) => void,
    onAfterRender?: () => void,
  ): void {
    this.renderer.setAnimationLoop((timestamp: number) => {
      this.timer.update(timestamp);
      const dt = Math.min(MAX_DT, this.timer.getDelta());
      this.dt = dt;
      onFrame(dt, this.timer.getElapsed());
      this.controls.update();
      this.render();
      onAfterRender?.();
      this.stats.update();
    });
  }

  /** The only place the scene is drawn: through the post-processing composer (or straight to the canvas if bloom is off). */
  private render(): void {
    this.post.render(this.scene, this.camera, this.dt);
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    window.removeEventListener('resize', this.onResize);
    for (const visual of this.visuals) {
      this.scene.remove(visual.object);
      visual.dispose();
    }
    this.visuals.length = 0;
    this.post.dispose();
    this.controls.dispose();
    this.timer.dispose();
    this.grid.geometry.dispose();
    (this.grid.material as LineBasicMaterial).dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.stats.dom.remove();
  }

  // Arrow function so `this` stays bound when used as an event listener.
  private readonly onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // The projection matrix bakes in the aspect ratio; after changing it we must rebuild it.
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.post.resize(w, h, this.renderer.getPixelRatio());
  };
}
