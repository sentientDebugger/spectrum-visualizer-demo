# Spectrum Visualizer Demo

**Live demo:** <https://sentientdebugger.github.io/spectrum-visualizer-demo/> (click to start; the built-in test signal plays, or load your own audio file, which stays in your browser)

![The visualizer playing an audio file: a glowing, bristly orb in the centre with green particles around it, the debug HUD at bottom left and the control panel on the right](public/img/visualizer-screenshot.webp)

A small browser app that listens to audio and turns it into 3D visuals: a ring of bars (one per frequency band), a pulsing orb, a particle cloud, bloom glow, and a camera that kicks on every beat. It is written to be read. Every audio and 3D concept used here has a home in one file, and this README is the map.

You should be comfortable with TypeScript. You do not need to know audio DSP (digital signal processing) or 3D graphics; terms are explained the first time they appear. This was built in a set of phases as a small project to help learn about audio DSP and 3D graphics.

**Contents:** [Run it](#run-it) · [What you see](#what-you-see) · [Architecture](#architecture) · [Concept to file map](#concept-to-file-map) · [Experiments](#experiments-to-try) · [Lessons learned](#lessons-learned) · [Tests and layout](#tests-and-layout) · [License](#license)

## Run it

Needs Node 22.12 or newer; the current LTS release is recommended (Vite 8 and Vitest don't support older versions). Check with `node -v`.

```bash
npm install
npm run dev      # Vite dev server, prints a localhost URL
```

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server with hot reload |
| `npm test` | Unit tests (Vitest) for the pure math: DSP, ring layout, orb framing, "feel" helpers |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Typecheck, then a production build into `dist/` |
| `npm run preview` | Serve the production build |

Every push to `main` runs [deploy-pages.yml](.github/workflows/deploy-pages.yml) on GitHub Actions: it installs, tests, builds and publishes `dist/` to GitHub Pages. [vite.config.ts](vite.config.ts) makes the built asset paths relative, because Pages serves the site from a subfolder.

Open the URL and click **Click to start**. The overlay exists because browsers refuse to play audio until the user interacts with the page (the *autoplay policy*). The `AudioContext` is only created inside that click ([StartOverlay.ts](src/ui/StartOverlay.ts), [main.ts](src/main.ts)).

### Audio sources

Pick one in the **Source** folder of the control panel (top right):

- **test signal** (default): a synthesized 120 BPM loop with four voices (kick, hi-hat, bass, pad), so everything works with no music file. You can mute each voice to see which part of the spectrum it lives in.
- **audio file**: use "load file… (or drop one)", or drag a file anywhere onto the page. It loops. While a file is loaded, a transport bar on top of the debug HUD shows where you are in it: drag the slider to seek (the visuals follow the scrub), or focus it and use the arrow keys to jump 5 s.
- **microphone**: asks for permission. It is analysed but never sent to the speakers (that would feed back). Needs https or localhost.

Press **H** to show or hide the debug HUD (bottom left). On narrow screens (1024 px wide or less: phones, most tablets) the HUD starts hidden and the control panel starts collapsed; tap the panel's title to open it, and tick **debug HUD (H)** to show the HUD.

## What you see

- **Spectrum ring** (hidden by default; turn it on with **Ring > visible**): 64 bars in a circle, bass on one side sweeping round to treble. Height is loudness in that band; colour sweeps orange-red to blue.
- **Pulsing orb**: a sphere floating inside the ring. Bass makes its bumps deeper, treble adds fine fizz, and mid/level brighten its glowing rim. The whole orb's size shows where the overall spectrum level sits within its last half second: it grows toward full at a fresh high (a snare, a vocal entry, a synth stab) and shrinks toward empty at a fresh low. Each beat adds a small extra jolt. Each point of its surface also listens to one log band, so the whole spectrum (hats and vocals too, not just the kick) shows up as a bristly texture.
- **Particles**: a static cloud of 4000 points around the scene; louder music spins it faster, treble makes the points bigger and brighter.
- **Bloom**: very bright pixels glow. Glow strength rises with loudness and flashes on beats.
- **Beat zoom**: the camera's field of view narrows briefly on each beat.
- **Palette drift**: one shared hue offset slowly rotates the colours of the ring, orb and particles.
- **Debug HUD**: a 2D canvas showing what the code "hears" (raw spectrum, waveform, log bands, meters, beat detector, the orb's swell). Use it to understand any visual.

Drag to orbit the camera, scroll to zoom. The camera auto-rotates slowly.

## Architecture

### Audio graph

The Web Audio API is a graph of nodes. Sources produce samples, other nodes process them, and `destination` is the speakers. The audio thread pulls samples through the graph in small blocks, off the main thread. Ours ([AudioEngine.ts](src/audio/AudioEngine.ts)):

```text
 test signal ──┐
 <audio> file ─┼─▶ spectrumAnalyser ─▶ fastAnalyser ─▶ volume (GainNode) ─▶ speakers
 microphone ───┘     (fftSize 8192)      (fftSize 2048)
```

Only one source is connected at a time. Both analysers sit *before* the volume node, so turning the volume down does not change what the visuals see. An `AnalyserNode` passes audio through unchanged, which is why they can be chained.

### Data flow

```text
 AudioEngine ──▶ FeatureExtractor ──▶ AudioFeatures ──▶ visuals ──▶ Stage ──▶ screen
 (two analysers)   (once per frame)   (one object,      (ring, orb,  (renderer + bloom
                                       mutated in        particles)   via PostFx)
                                       place)                    └──▶ DebugHud (2D overlay)
```

[AudioFeatures](src/types.ts) is the only contract between audio and graphics: spectrum bytes, waveform, `bands`, `bass`/`mid`/`treble`, `level`, `spectrumLevel` (the mean of the bands) and `swell` (that mean compared with its recent range, for the orb), `beat`, `beatPulse`, and a few debug fields. Visuals never touch an analyser; they implement the small `Visual` interface (`object`, `update`, `dispose`) from the same file.

### Frame order

The loop lives in [Stage.ts](src/visuals/Stage.ts) (`start`) and the callback in [main.ts](src/main.ts). Each frame:

1. `extractor.update(dt)`: read analysers, fill `features`
2. `palette.update(dt)`: advance the shared hue
3. `stage.update(features)`: bloom strength and the beat fov kick
4. each visual's `update(features, dt, elapsed)`
5. `controls.update()` (camera orbit damping), then render through `PostFx`
6. `hud.draw()` and `transport.update()`: the 2D overlays, after the 3D render

Order matters: analysis first so every visual reads *this* frame's numbers. `dt` is the seconds since the last frame, clamped to 0.1 s. Nothing in the per-frame path allocates (no garbage-collector hiccups).

## Concept to file map

### Audio

| Concept | Where |
| --- | --- |
| Autoplay policy, `AudioContext` created in a click | [StartOverlay.ts](src/ui/StartOverlay.ts), [main.ts](src/main.ts) |
| The audio graph, one `<audio>` element reused, mic feedback muting | [AudioEngine.ts](src/audio/AudioEngine.ts) |
| Synthesized test loop, lookahead scheduling | [testSignal.ts](src/audio/testSignal.ts) |
| Two analysers (long window vs fast window) | [AudioEngine.ts](src/audio/AudioEngine.ts) (`spectrumAnalyser`, `fastAnalyser`) |
| FFT bins and `binHz` | [dsp.ts](src/audio/dsp.ts) (`binToFrequency`, `frequencyToBin`), [AudioEngine.ts](src/audio/AudioEngine.ts) (`binHz`) |
| dB window and byte mapping (`minDecibels` / `maxDecibels`) | [AudioEngine.ts](src/audio/AudioEngine.ts), [FeatureExtractor.ts](src/audio/FeatureExtractor.ts) |
| Log bands | [dsp.ts](src/audio/dsp.ts) (`logBandEdges`, `bandBinRanges`) |
| Band sampling: interpolate, mean, max | [dsp.ts](src/audio/dsp.ts) (`bandSamplers`, `sampleBand`) |
| bass / mid / treble ranges | [FeatureExtractor.ts](src/audio/FeatureExtractor.ts) (`RANGE_EDGES_HZ`) |
| Smoothing: `damp`, attack and release | [dsp.ts](src/audio/dsp.ts) (`damp`, `dampAttackRelease`), [FeatureExtractor.ts](src/audio/FeatureExtractor.ts) |
| Loudness: dB to amplitude, RMS | [dsp.ts](src/audio/dsp.ts) (`dbToAmplitude`, `averageAmplitude`, `rms`) |
| Beat detection | [dsp.ts](src/audio/dsp.ts) (`BeatDetector`), fed by [FeatureExtractor.ts](src/audio/FeatureExtractor.ts) |
| The swell: band mean, remapped between a floor and a full level (auto range: they follow the last half second), quick envelope | [FeatureExtractor.ts](src/audio/FeatureExtractor.ts) (`spectrumLevel`, `swell`), [dsp.ts](src/audio/dsp.ts) (`remap01`, `RangeFollower`) |
| The debug HUD | [DebugHud.ts](src/ui/DebugHud.ts) |
| Control panel, file picker, drag and drop | [controls.ts](src/ui/controls.ts) |
| Transport bar: a file's position, seeking | [Transport.ts](src/ui/Transport.ts), `position` in [AudioEngine.ts](src/audio/AudioEngine.ts) |
| Dev console hook `window.__viz` | [main.ts](src/main.ts) |

### Graphics

| Concept | Where |
| --- | --- |
| Scene, camera, renderer, lights, fog, orbit controls | [Stage.ts](src/visuals/Stage.ts) |
| `InstancedMesh` (many boxes, one draw call) | [SpectrumRing.ts](src/visuals/SpectrumRing.ts) |
| Placing bars on a circle | [ringLayout.ts](src/visuals/ringLayout.ts) |
| Colour management: `SRGBColorSpace`, linear vs sRGB | [SpectrumRing.ts](src/visuals/SpectrumRing.ts), [PulsingOrb.ts](src/visuals/PulsingOrb.ts) |
| Shaders, uniforms, varyings, displacement along the normal | [PulsingOrb.ts](src/visuals/PulsingOrb.ts), [orb.vert.glsl](src/visuals/shaders/orb.vert.glsl) |
| Uniform arrays, material `defines`, a per-vertex hash (each vertex reads its own band) | [PulsingOrb.ts](src/visuals/PulsingOrb.ts) (`ORB_MAX_BANDS`), [orb.vert.glsl](src/visuals/shaders/orb.vert.glsl) (`vertexBand`) |
| Simplex noise | [noise.glsl](src/visuals/shaders/noise.glsl) |
| Fresnel rim, tone-mapping and colour-space includes | [orb.frag.glsl](src/visuals/shaders/orb.frag.glsl) |
| Orb size and displacement numbers, framing | [orbShape.ts](src/visuals/orbShape.ts) |
| The swell term: one push for every vertex, left out of the colour | [orb.vert.glsl](src/visuals/shaders/orb.vert.glsl) (`swell`) |
| Post-processing: render target, HDR half-float, MSAA, bloom, `OutputPass` | [PostFx.ts](src/visuals/PostFx.ts) |
| Beat fov kick | [Stage.ts](src/visuals/Stage.ts) (`update`), [polish.ts](src/visuals/polish.ts) (`kickedFov`) |
| Bloom strength formula | [polish.ts](src/visuals/polish.ts) (`bloomStrength`) |
| Palette drift | [Palette.ts](src/visuals/Palette.ts), [polish.ts](src/visuals/polish.ts) (`wrapHue`) |
| Additive-blended particles | [ParticleField.ts](src/visuals/ParticleField.ts) |

## Key ideas, briefly

### FFT bins and the time/frequency trade-off

An **FFT** (fast Fourier transform) turns a short window of audio samples into a **spectrum**: how much energy sits at each frequency. The spectrum is a list of **bins**, evenly spaced in Hz. Bin *k* sits at `k × binHz`, where `binHz = sampleRate / fftSize`.

There is a fundamental trade-off: a bigger window gives narrower bins (finer pitch detail) but needs more audio, so it reacts later and smears quick hits.

| fftSize | Window at 44.1 kHz | Bin width |
| --- | --- | --- |
| 2048 | 46 ms | 21.5 Hz |
| 8192 | 186 ms | 5.4 Hz |
| 32768 | 743 ms | 1.35 Hz |

Bass notes are only a few Hz to tens of Hz apart, so a 2048 FFT blurs them together. But a kick drum needs a fast reaction. One window cannot do both, so the app runs **two analysers on the same signal**: the 8192 *spectrum analyser* feeds the bars, the fixed 2048 *fast analyser* feeds bass/mid/treble, `level`, the waveform and beat detection.

### Decibels, bytes and linear amplitude

`getByteFrequencyData` returns each bin as 0 to 255, mapped from a decibel window (default −100 dB to −30 dB, tunable under **Analyser**). Decibels are a log scale, so they are good for display but bad for arithmetic like "35% above average". The beat detector therefore converts the float dB values back to linear amplitude first ([dsp.ts](src/audio/dsp.ts) `averageAmplitude`).

### Log bands

Humans hear pitch as ratios: each octave doubles the frequency. On the FFT's linear axis the whole bass region (20 to 250 Hz) would get about 1% of the width. `logBandEdges` spaces edges by a constant ratio instead, from 30 Hz to 16 kHz, 64 bands by default (**log bands** slider, 16 to 128). Each band reads the bins whose centres fall inside it. Bands narrower than two bins hold too few bins to average (at fftSize 2048 the lowest bands are narrower than one bin), so they interpolate between the two nearest bins at their centre frequency; wider bands use **mean** or **max** (default `max`: a lone tone reaches full height instead of being averaged down).

### Smoothing

Raw values flicker, so each one is eased toward its target with `damp`, which is **frame-rate independent**: it closes the fraction `1 − e^(−λ·dt)` of the gap each frame, so 60 fps and 120 fps behave the same. `dampAttackRelease` uses one speed when rising (attack, default λ = 30, a hit shows in about two frames) and another when falling (release). There are two release speeds: 6 for the meters and orb (smooth) and 12 for the bars (snappier, so each note reads as its own movement). The orb's swell has its own quick envelope (attack 24, release 16.25: about 40 and 60 ms) that only takes the frame-to-frame edge off; its character comes from the auto range below.

The swell's floor and full level adapt too (**auto range**, on by default). A `RangeFollower` tracks the band mean's low and high over about the last half second (λ = 1.87), snapping out to each new extreme. So the swell says where the level sits within its own last half second, and swings both ways around the middle with every change: on a dense song it crosses nearly all of 0..1. In steadier moments the range shrinks to its minimum width (`min span`, 0.04), which stops tiny wobbles being blown up to full swings; only there does `min span` set the sensitivity (smaller is twitchier, larger is calmer). The cost: song-level loudness doesn't show, because a quiet section only shrinks the orb while it is getting quieter. A long memory (λ ≈ 0.15, several seconds) brings that back. A fixed window (auto off) can't fit every source: a dense mix pins the orb at full size, a quiet one never swells it.

### Beat detection

`BeatDetector` watches the raw bass amplitude and fires when it rises above a trigger level: the larger of a slow running average times a threshold (default 1.35) and a fixed floor (0.15, so near-silence cannot trigger). It also waits a cooldown (0.25 s) after each beat, and fires only on the rising edge, so one long spike counts once. `beatPulse` jumps to 1 on a beat and decays, which is easier to animate than a boolean.

### 3D basics (Three.js)

- **Scene / camera / renderer**: the tree of objects, the viewpoint, and the thing that draws one onto a `<canvas>` with WebGL.
- **Instancing**: the ring is one `InstancedMesh`: the same box drawn 64 times in one GPU call, each with its own matrix (position, rotation, scale) and colour.
- **Shaders**: small programs the GPU runs in parallel. The *vertex shader* runs once per vertex and moves it; the *fragment shader* runs once per pixel and colours it. **Uniforms** are values the CPU sets once per frame (here: bass, treble, beat...). **Varyings** pass values from the vertex shader to the fragment shader. The orb's ~144k vertices are displaced by noise entirely on the GPU.
- **Fresnel**: surfaces seen edge-on light up, which gives the orb its glowing rim.
- **Post-processing**: the scene is drawn into an off-screen **render target** (a texture), filters run over it, and the result goes to the screen. Here that is `RenderPass` then bloom then `OutputPass`. The target is **HDR** (half-float, so values above 1 survive, which bloom needs) with 4x **MSAA** (multisample anti-aliasing, to keep edges smooth).
- **Colour management**: Three.js computes in *linear* light and converts to *sRGB* (what screens expect) at the end. Hex strings and CSS colours are read as sRGB automatically; `setHSL` needs `SRGBColorSpace` passed explicitly.

## Experiments to try

Tweak, watch the HUD and visuals, then reset (reload the page). Experiments 1, 2 and 4 watch the bars, so turn on **Ring > visible** first.

| # | Experiment | What to look for |
| --- | --- | --- |
| 1 | **Analyser > fftSize**: try 2048, 8192, 32768 with only the *bass* voice enabled (Source > Test signal voices) | At 2048 the lowest bars barely tell the bass notes apart. At 32768 they are sharp but visibly lag the music. Bass/mid/treble and beats do not change, because they use the fast analyser. |
| 2 | **Analysis > band sampling**: switch `max` to `mean`, watch the treble bars | With `mean`, wide treble bands average a few peaks with quiet bins, so bars are lower and flatter. |
| 3 | **Analysis > beat threshold (× avg)**: raise from 1.35 toward 3 | The HUD's white trigger tick moves up. At high values kicks stop clearing the trigger, so the beat lamp, zoom and bloom flash stop firing (the exact point depends on the source). Also try lowering `beat floor` or `beat cooldown`. |
| 4 | **Analysis > release λ (bands)** vs **release λ (meters)**, and **attack λ** | Low release: bars linger like a slow VU meter. Low attack: hits show late. |
| 5 | **Orb > noise scale**: 0.3 vs 4 | Low: a few big lumps. High: many small bumps. The shader multiplies the noise input by this number. |
| 6 | **Orb > amount (bass)** and colours A and B | Deeper dents on bass. The colours blend by displacement, so dents lean to A and bumps to B. |
| 7 | **Post-processing > threshold**: 1.0 vs 0.5 with **Stage > drift speed** at 0.2 | At 0.5 the orb glows all over and washes out as the hue passes yellow and green (see Lessons). At 1.0 essentially only the orb's rim is bright enough to glow. |
| 8 | **Post-processing > strength base, k (× level), k2 (× beat)** | Resting glow, loudness-driven glow, beat flash. Set all to 0 for no bloom; `bloom on` bypasses the composer entirely. |
| 9 | **Stage > beat zoom** to 10, or 0 | The fov kick is a camera zoom, not a position move, because OrbitControls owns the camera position. |
| 10 | **Add a new `Visual`**: create `src/visuals/Waveform.ts` implementing `Visual` (a `Line` whose points follow `features.waveform`), then in [main.ts](src/main.ts) call `stage.add(new Waveform(palette))`. Keep it inside radius 2.5 and height 3 so it fits the ring. | Your first visual that needs no changes to the audio code. Remember `dispose()` frees GPU memory. |
| 11 | **Swap the noise**: in [orb.vert.glsl](src/visuals/shaders/orb.vert.glsl) replace `snoise(...)` with a plain `sin(position.x * 5.0 + uTime)`. | The shader recompiles on reload (errors only show in the browser console). Compare "organic" noise to a regular wave. |
| 12 | **Orb > amount (spectrum)**: 0, then 0.3, with **amount (bass)** at 0. Then toggle the test signal's hi-hat voice | At 0 the orb is smooth lumps that follow only the bass. At 0.3 it bristles with every band; the vertices that listen to the treble bands (about one in eight) twitch with each hat and go still when it's muted. In [orb.vert.glsl](src/visuals/shaders/orb.vert.glsl), try `band` instead of `band * band` to see why the level is squared: quiet bands then cover the orb in constant fuzz. |
| 13 | **Swell**, with the HUD's swell row in view: set **auto min span** to 0.02, then 0.2. Then set **auto memory λ** to 0.15 (with **attack λ** / **release λ** at about 8 / 2.5) and mute the test signal's kick and bass. Then switch **auto range** off | The cyan bar is the band mean, the white ticks are floor (→ 0) and full (→ 1), and the lamp is the swell. By default the ticks hug the bar, marking its low and high over the last half second, and the lamp swings from dark to bright as the bar dips and rises. At 0.02 even small wobbles in steady passages become full swings; at 0.2 the range mostly sits at min span and the swell calms down. With memory 0.15 the ticks drift slowly and the swell shows how loud this part is compared with the last few bars: muting kick and bass shrinks the orb, then over 5–10 s the ticks close in and it swells back. With auto off the ticks freeze at the manual 0.35 and 0.5 (fitted to the full test loop). |

Handy console hook in dev builds: `window.__viz` exposes `engine`, `extractor`, `features` (the live object) and `stage`. For example `__viz.features.beatCount`, or `__viz.extractor.sensitivity = 2`.

## Lessons learned

Real surprises from building this:

- **The analyser smooths per read, not per second.** `smoothingTimeConstant` blends each read with the previous one. At 120 fps it smooths twice as much per second as at 60 fps, and a read after a pause shows a stale "ghost". That is one reason `FeatureExtractor` does its own time-based smoothing with `dt`.
- **A 2048 FFT blurs bass notes together.** One bass note spans about 5 bins (about 108 Hz at 44.1 kHz), hence the 8192 spectrum analyser for the bars plus a fast 2048 one for beats and meters.
- **Beat detection works on linear amplitude, not dB bytes.** In bytes a kick only lifts the bass from about 0.88 to 0.97 (a ratio of 1.1, never 1.35). In linear amplitude it peaks around 1.6 to 2.1 times the running average. The input is also *raw*: smoothing blunts and delays the spike.
- **`setHSL` needs `SRGBColorSpace`.** Without it Three.js reads the numbers as linear light and the colours come out as washed-out pastels.
- **A `ShaderMaterial` does not get tone mapping or colour conversion for free.** End the fragment shader with `#include <tonemapping_fragment>` and `#include <colorspace_fragment>`, or the orb will not match the ring.
- **A composer loses the canvas's anti-aliasing** unless its render target has `samples` (4 here).
- **Bloom thresholds on luminance, and hue changes luminance.** Equal HSL lightness is not equal brightness: the default pink is about 0.30 luminance, the same colour drifted to yellow about 0.88. With a low threshold the drifting palette made the orb glow and wash out. The fixes: a bloom threshold of 1.0 (only brighter than white glows), and the orb's rim colour rescaled to a fixed luminance in [orb.frag.glsl](src/visuals/shaders/orb.frag.glsl). Check any new bright visual across the whole palette, not just its default hue.
- **Hi-hats leak into the lowest bins.** A sharp click contains every frequency, so about −80 dB shows up in the bass bins. It is real, and the beat `floor` must stay above it.
- **A hidden tab throttles the render loop.** `requestAnimationFrame` drops to about 1 per second, so `FeatureExtractor` barely runs and the next read shows a stale spectrum (see the first lesson). Do timing-sensitive checks, like counting beats per second, with the tab visible.
- **`createMediaElementSource` works once per `<audio>` element.** The engine keeps one element for its lifetime and swaps `src` for new files.

## Tests and layout

`npm test` runs Vitest on the pure functions only: [dsp.test.ts](src/audio/dsp.test.ts), [ringLayout.test.ts](src/visuals/ringLayout.test.ts), [orbShape.test.ts](src/visuals/orbShape.test.ts), [polish.test.ts](src/visuals/polish.test.ts). The rest needs a browser (Web Audio, WebGL), so that logic is deliberately split into Three.js-free and Web Audio-free modules.

```text
spectrum-visualizer-demo/
├── .github/workflows/        deploy-pages.yml (GitHub Pages)
├── index.html
├── package.json
├── vite.config.ts            relative asset paths
├── public/                   copied as-is into the build (third-party notices, README screenshot)
└── src/
    ├── main.ts               wiring and frame loop
    ├── types.ts              AudioFeatures and Visual
    ├── audio/                AudioEngine, FeatureExtractor, dsp, testSignal
    ├── ui/                   controls (GUI), DebugHud, Transport, StartOverlay
    └── visuals/              Stage, PostFx, SpectrumRing, PulsingOrb, ParticleField,
                              Palette, math helpers, shaders/
```

## License

[MIT](LICENSE). The simplex noise in [noise.glsl](src/visuals/shaders/noise.glsl) is from webgl-noise (Ashima Arts / Stefan Gustavson), also MIT; its notice is kept in the file.

The built site bundles three.js and lil-gui (both MIT). Minifying strips their copyright notices, so [public/third-party-licenses.txt](public/third-party-licenses.txt) carries them and is published with the site. Update it if you add a dependency that ends up in the bundle.
