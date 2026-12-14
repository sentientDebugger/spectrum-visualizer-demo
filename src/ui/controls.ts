import GUI from 'lil-gui';
import { FFT_SIZES } from '../audio/AudioEngine';
import type { AudioEngine, SourceKind } from '../audio/AudioEngine';
import type { FeatureExtractor } from '../audio/FeatureExtractor';
import { VOICE_NAMES } from '../audio/testSignal';
import type { VoiceName } from '../audio/testSignal';
import type { Palette } from '../visuals/Palette';
import type { ParticleField } from '../visuals/ParticleField';
import type { PulsingOrb } from '../visuals/PulsingOrb';
import type { SpectrumRing } from '../visuals/SpectrumRing';
import type { Stage } from '../visuals/Stage';
import type { DebugHud } from './DebugHud';

const SOURCE_OPTIONS: Record<string, SourceKind> = {
  'test signal': 'test',
  'audio file': 'file',
  microphone: 'mic',
};

// Labels say where each voice lives in the spectrum, so toggling one shows what to look for.
const VOICE_LABELS: Record<VoiceName, string> = {
  kick: 'kick · 45–150 Hz',
  hat: 'hi-hat · 7 kHz +',
  bass: 'bass · 44–65 Hz',
  pad: 'pad · 330–660 Hz',
};

/** Builds the lil-gui panel, plus the hidden file input and page-wide drag-and-drop. */
export function createControls(
  engine: AudioEngine,
  extractor: FeatureExtractor,
  hud: DebugHud,
  stage: Stage,
  ring: SpectrumRing,
  orb: PulsingOrb,
  particles: ParticleField,
  palette: Palette,
): GUI {
  const fileInput = createFileInput(engine);
  enableFileDrop(engine);

  const gui = new GUI({ title: 'Spectrum demo' });

  // ── Source ────────────────────────────────────────────────────────────────
  const sourceFolder = gui.addFolder('Source');
  // A local copy of the GUI state. The engine stays the source of truth: sync()
  // copies it back on every engine 'change' event (and after a failed switch).
  const state = {
    source: engine.source,
    file: '',
    loadFile: () => fileInput.click(),
    playPause: () => void engine.togglePlay().catch(reportError),
  };

  const sourceCtrl = sourceFolder
    .add(state, 'source', SOURCE_OPTIONS)
    .name('source')
    .onChange((kind: SourceKind) => {
      engine.setSource(kind).catch((err: unknown) => {
        reportError(err);
        sync(); // e.g. mic permission denied: snap the dropdown back
      });
    });
  sourceFolder.add(state, 'loadFile').name('load file… (or drop one)');
  const playCtrl = sourceFolder.add(state, 'playPause');
  const fileCtrl = sourceFolder.add(state, 'file').name('file').disable(); // read-only display
  const volumeCtrl = sourceFolder.add(engine, 'volume', 0, 1, 0.01).name('volume');

  const voicesFolder = sourceFolder.addFolder('Test signal voices');
  const voices: Record<VoiceName, boolean> = { kick: true, hat: true, bass: true, pad: true };
  for (const name of VOICE_NAMES) {
    voices[name] = engine.testSignal.isVoiceEnabled(name);
    voicesFolder
      .add(voices, name)
      .name(VOICE_LABELS[name])
      .onChange((on: boolean) => engine.testSignal.setVoiceEnabled(name, on));
  }

  // ── Analyser ──────────────────────────────────────────────────────────────
  // fftSize and smoothing bind straight to the SPECTRUM analyser (bars and HUD
  // spectrum). The fast analyser behind the meters and beats is fixed at 2048
  // so they don't change when you experiment here.
  const analyserFolder = gui.addFolder('Analyser');
  analyserFolder.add(engine.spectrumAnalyser, 'fftSize', FFT_SIZES).name('fftSize');
  // Each frame's spectrum is blended with the previous one:
  // out = s · previous + (1 − s) · current. Higher = smoother but laggier.
  analyserFolder.add(engine.spectrumAnalyser, 'smoothingTimeConstant', 0, 0.99, 0.01).name('smoothing');
  // The dB window that getByteFrequencyData maps to 0..255. The ranges don't
  // overlap because the analyser throws if min ≥ max.
  // The engine applies them to both analysers: one dB window for the whole app.
  analyserFolder.add(engine, 'minDecibels', -130, -50, 1).name('min dB (→ 0)');
  analyserFolder.add(engine, 'maxDecibels', -40, 0, 1).name('max dB (→ 255)');

  // ── Analysis ──────────────────────────────────────────────────────────────
  // These bind straight to FeatureExtractor / BeatDetector fields; the next
  // update() picks them up (a new band count rebuilds the band mapping).
  const analysisFolder = gui.addFolder('Analysis');
  analysisFolder.add(extractor, 'bandCount', 16, 128, 1).name('log bands');
  analysisFolder.add(extractor, 'sensitivity', 0.25, 4, 0.05).name('sensitivity (gain)');
  analysisFolder.add(extractor, 'levelGain', 0.5, 10, 0.1).name('level gain (× RMS)');
  // Smoothing speeds, λ per second: higher = faster. Attack is for rising values, release for falling.
  analysisFolder.add(extractor, 'attack', 1, 60, 1).name('attack λ');
  analysisFolder.add(extractor, 'release', 0.5, 30, 0.5).name('release λ (meters)');
  analysisFolder.add(extractor, 'bandRelease', 0.5, 30, 0.5).name('release λ (bands)');
  // How a band spanning several bins is reduced: max keeps a lone tone at full height, mean dilutes it.
  analysisFolder.add(extractor, 'bandSampling', ['mean', 'max']).name('band sampling');
  const beat = extractor.beatDetector;
  analysisFolder.add(beat, 'threshold', 1, 3, 0.01).name('beat threshold (× avg)');
  analysisFolder.add(beat, 'floor', 0, 1, 0.01).name('beat floor');
  analysisFolder.add(beat, 'cooldown', 0.05, 1, 0.01).name('beat cooldown (s)');

  // ── Ring ──────────────────────────────────────────────────────────────────
  const ringFolder = gui.addFolder('Ring');
  ringFolder.add(ring, 'radius', 1, 6, 0.05);
  ringFolder.add(ring, 'maxHeight', 0.5, 8, 0.1).name('max height');
  ringFolder.add(ring, 'visible');

  // ── Orb ───────────────────────────────────────────────────────────────────
  // amount, kickAmount, spectrumAmount, swellAmount and noiseScale are accessors
  // that write the shader uniforms directly. The colors are sRGB hex strings on
  // purpose: the orb's setters turn them into linear THREE.Colors (see PulsingOrb).
  const orbFolder = gui.addFolder('Orb');
  orbFolder.add(orb, 'amount', 0, 0.6, 0.01).name('amount (bass)');
  // The whole orb jumps out on each beat, then settles (follows beatPulse).
  orbFolder.add(orb, 'kickAmount', 0, 0.3, 0.01).name('amount (beat kick)');
  // Each vertex listens to one log band: a texture that follows the whole spectrum.
  orbFolder.add(orb, 'spectrumAmount', 0, 0.4, 0.01).name('amount (spectrum)');
  orbFolder.add(orb, 'noiseScale', 0.3, 4, 0.05).name('noise scale');
  orbFolder.addColor(orb, 'colorA').name('color A (dents)');
  orbFolder.addColor(orb, 'colorB').name('color B (bumps)');
  orbFolder.add(orb, 'visible');

  // ── Swell ─────────────────────────────────────────────────────────────────
  // The orb's whole-body swell. swell = the mean of the log bands, remapped so
  // floor → 0 and full → 1 (clamped), then eased with its own attack/release.
  // With auto range on, floor and full follow the recent low and high of the
  // band mean (a RangeFollower): memory λ sets how fast an old extreme is
  // forgotten (1.87: about half a second, so the swell reacts to changes;
  // try 0.15 for song-level loudness). Min span is the narrowest the range
  // may get: it only takes over in steadier moments, where it sets how big a
  // change makes a full 0 → 1 swing (smaller = twitchier, larger = calmer).
  // With it off, the manual floor and full are used. Only the sliders of the
  // active mode are enabled. The HUD's swell row shows the band mean against
  // the two (effective) ticks.
  const swellFolder = gui.addFolder('Swell');
  swellFolder.add(orb, 'swellAmount', 0, 0.6, 0.01).name('amount');
  const swellAutoCtrl = swellFolder.add(extractor, 'swellAuto').name('auto range');
  const swellFloorCtrl = swellFolder.add(extractor, 'swellFloor', 0, 1, 0.01).name('floor (manual)');
  const swellFullCtrl = swellFolder.add(extractor, 'swellFull', 0, 1, 0.01).name('full (manual)');
  const swellRange = extractor.swellRange;
  const swellMemoryCtrl = swellFolder.add(swellRange, 'lambda', 0.02, 2, 0.01).name('auto memory λ');
  const swellSpanCtrl = swellFolder.add(swellRange, 'minSpan', 0.01, 0.5, 0.01).name('auto min span');
  swellFolder.add(extractor, 'swellAttack', 0.5, 30, 0.5).name('attack λ');
  swellFolder.add(extractor, 'swellRelease', 0.25, 20, 0.25).name('release λ');
  const syncSwellMode = (auto: boolean): void => {
    swellFloorCtrl.disable(auto);
    swellFullCtrl.disable(auto);
    swellMemoryCtrl.disable(!auto);
    swellSpanCtrl.disable(!auto);
  };
  swellAutoCtrl.onChange(syncSwellMode);
  syncSwellMode(extractor.swellAuto);

  // ── Stage ─────────────────────────────────────────────────────────────────
  const stageFolder = gui.addFolder('Stage');
  stageFolder.add(stage.controls, 'autoRotate').name('auto-rotate');
  stageFolder.add(stage, 'statsVisible').name('stats (fps)');
  // Degrees the field of view narrows on each beat (a quick zoom-in); 0 = off.
  stageFolder.add(stage, 'fovKick', 0, 10, 0.1).name('beat zoom (° fov)');
  stageFolder.add(palette, 'enabled').name('palette drift');
  stageFolder.add(palette, 'speed', 0, 0.2, 0.005).name('drift speed (laps/s)');
  stageFolder.add(particles, 'visible').name('particles');

  // ── Post-processing ───────────────────────────────────────────────────────
  // strength = base + level × k + beatPulse × k2. Threshold is in linear HDR
  // units: only pixels brighter than it glow.
  const postFolder = gui.addFolder('Post-processing');
  const post = stage.post;
  postFolder.add(post, 'enabled').name('bloom on');
  postFolder.add(post, 'base', 0, 2, 0.01).name('strength base');
  postFolder.add(post, 'levelGain', 0, 2, 0.01).name('k (× level)');
  postFolder.add(post, 'beatGain', 0, 2, 0.01).name('k2 (× beat)');
  postFolder.add(post, 'threshold', 0, 2, 0.01);
  postFolder.add(post, 'radius', 0, 1, 0.01);

  // ── HUD ───────────────────────────────────────────────────────────────────
  // listen() re-reads the value every frame, so the checkbox follows the H key too.
  gui.add(hud, 'visible').name('debug HUD (H)').listen();

  function sync(): void {
    state.source = engine.source;
    sourceCtrl.updateDisplay();
    state.file = engine.fileName ?? '(none)';
    fileCtrl.updateDisplay();
    playCtrl.name(engine.playing ? '❚❚ pause file' : '▶ play file').disable(!engine.hasFile);
    // The mic is always muted at the output (feedback), so volume does nothing then.
    volumeCtrl.disable(engine.source === 'mic');
  }
  engine.addEventListener('change', sync);
  sync();

  return gui;
}

function createFileInput(engine: AudioEngine): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'audio/*';
  input.hidden = true;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file !== undefined) engine.loadFile(file).catch(reportError);
    input.value = ''; // so picking the same file again still fires 'change'
  });
  document.body.append(input);
  return input;
}

function enableFileDrop(engine: AudioEngine): void {
  // dragenter/dragleave also fire when crossing child elements (the GUI, the HUD),
  // so count them rather than toggling, or the highlight would flicker.
  let depth = 0;
  const setHighlight = (on: boolean): void => {
    document.body.classList.toggle('drag-over', on);
  };

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    setHighlight(true);
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) setHighlight(false);
  });
  window.addEventListener('dragover', (e) => {
    // Without preventDefault the browser refuses the drop (or opens the file itself).
    e.preventDefault();
    if (e.dataTransfer !== null) e.dataTransfer.dropEffect = hasFiles(e) ? 'copy' : 'none';
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    setHighlight(false);
    const file = e.dataTransfer?.files[0];
    if (file !== undefined) engine.loadFile(file).catch(reportError);
  });
}

function hasFiles(e: DragEvent): boolean {
  return e.dataTransfer?.types.includes('Files') ?? false;
}

function reportError(err: unknown): void {
  console.error('[audio]', err);
}
