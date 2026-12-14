import type { AudioEngine } from '../audio/AudioEngine';
import { formatTime } from './formatTime';

/** How far one arrow-key press moves the playhead, in seconds. */
const ARROW_SEEK_S = 5;

const PLAY_LABEL = '▶︎'; // ▶, forced to the text glyph rather than the emoji
const PAUSE_LABEL = '❚❚'; // ❚❚

/**
 * A media-player bar for the loaded file: play/pause, the position, a seek
 * slider and the length. It sits on top of the debug HUD in the bottom-left
 * corner (see `.corner-dock` in style.css) and is shown only while a file is
 * loaded: the test signal and the microphone have no "where in the song".
 *
 * The engine owns the position (the <audio> element's currentTime). update()
 * reads it every frame instead of waiting for the element's `timeupdate`
 * event, which fires only about four times a second and would make the thumb
 * jump. Dragging the thumb seeks as it moves, so the visuals follow the scrub.
 *
 * Space also toggles play/pause while nothing on the page has focus.
 */
export class Transport {
  private readonly engine: AudioEngine;
  private readonly root: HTMLDivElement;
  private readonly playButton: HTMLButtonElement;
  private readonly slider: HTMLInputElement;
  private readonly positionLabel: HTMLSpanElement;
  private readonly durationLabel: HTMLSpanElement;
  // The text is rebuilt only when the whole second changes, not every frame.
  private shownSecond = -1;
  private durationText = '0:00';
  // While the thumb is held it stays under the pointer instead of following playback.
  private dragging = false;

  constructor(engine: AudioEngine, parent: HTMLElement) {
    this.engine = engine;

    this.root = document.createElement('div');
    this.root.className = 'transport';

    this.playButton = document.createElement('button');
    this.playButton.type = 'button';
    this.playButton.className = 'transport-play';
    this.playButton.addEventListener('click', () => {
      engine.togglePlay().catch((err: unknown) => console.error('[audio]', err));
    });

    this.positionLabel = document.createElement('span');
    this.durationLabel = document.createElement('span');

    this.slider = document.createElement('input');
    this.slider.type = 'range';
    this.slider.className = 'transport-seek';
    this.slider.min = '0';
    this.slider.step = 'any'; // any instant, not just whole seconds
    this.slider.setAttribute('aria-label', 'Position in the file');
    this.slider.addEventListener('input', this.onInput);
    this.slider.addEventListener('keydown', this.onKeyDown);
    this.slider.addEventListener('pointerdown', () => {
      this.dragging = true;
    });
    // On the window: the pointer may be released outside the slider.
    window.addEventListener('pointerup', this.endDrag);
    window.addEventListener('pointercancel', this.endDrag);
    window.addEventListener('keydown', this.onWindowKeyDown);

    this.root.append(this.playButton, this.positionLabel, this.slider, this.durationLabel);
    // Prepend: the bar goes on top of whatever the dock already holds (the HUD).
    parent.prepend(this.root);

    engine.addEventListener('change', this.sync);
    this.sync();
  }

  /** Call once per frame: moves the thumb and the time to where playback is. */
  update(): void {
    if (this.root.hidden || this.dragging) return;
    const t = this.engine.position;
    this.slider.valueAsNumber = t;
    this.showPosition(t);
  }

  private showPosition(seconds: number): void {
    const s = Math.floor(seconds);
    if (s === this.shownSecond) return;
    this.shownSecond = s;
    const text = formatTime(s);
    this.positionLabel.textContent = text;
    // What a screen reader announces instead of the raw number of seconds.
    this.slider.setAttribute('aria-valuetext', `${text} of ${this.durationText}`);
  }

  private readonly sync = (): void => {
    const engine = this.engine;
    this.root.hidden = !engine.hasFile;
    const duration = engine.duration;
    this.durationText = formatTime(duration);
    this.durationLabel.textContent = this.durationText;
    this.slider.max = String(duration);
    // A new file's length isn't known until its metadata has loaded.
    this.slider.disabled = duration === 0;
    this.playButton.textContent = engine.playing ? PAUSE_LABEL : PLAY_LABEL;
    this.playButton.setAttribute('aria-label', engine.playing ? 'Pause' : 'Play');
    this.shownSecond = -1; // e.g. a new file: rewrite the time on the next update()
  };

  private readonly onInput = (): void => {
    const t = this.slider.valueAsNumber;
    this.engine.position = t;
    this.showPosition(t);
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    let delta: number;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -ARROW_SEEK_S;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = ARROW_SEEK_S;
    else return; // Home and End keep their built-in jump to the start and end
    // With step="any" the browser picks its own arrow step; use a fixed jump instead.
    e.preventDefault();
    this.engine.position += delta;
  };

  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.code !== 'Space') return;
    // Only when nothing has focus (e.g. after a click on the stage). A focused
    // button or checkbox already turns Space into a click, so acting here too
    // would toggle twice and cancel out.
    if (e.target !== document.body) return;
    e.preventDefault();
    this.engine.togglePlay().catch((err: unknown) => console.error('[audio]', err));
  };

  private readonly endDrag = (): void => {
    this.dragging = false;
  };
}
