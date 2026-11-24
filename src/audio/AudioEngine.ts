import { TestSignal } from './testSignal';

export type SourceKind = 'test' | 'file' | 'mic';

interface MicInput {
  stream: MediaStream;
  node: MediaStreamAudioSourceNode;
}

/** fftSize values offered in the GUI. The analyser accepts any power of two from 32 to 32768. */
export const FFT_SIZES: readonly number[] = [512, 1024, 2048, 4096, 8192];

/**
 * Owns the single AudioContext and the audio graph.
 *
 * The Web Audio API is a graph of nodes: sources produce samples, other nodes
 * process them, and `destination` is the speakers. The audio thread pulls
 * samples through the graph in small blocks (128 samples), off the main thread.
 * Ours is:
 *
 *     test signal ─┐
 *     <audio> file ┼─▶ AnalyserNode ─▶ outputGain (volume) ─▶ destination
 *     microphone ──┘
 *
 * Exactly one source is connected at a time. The analyser sits *before* the
 * volume control, so turning the volume down changes what you hear but not what
 * the HUD sees, and the microphone can be analysed while muted.
 *
 * Construct it inside a user gesture (see main.ts).
 *
 * Fires a plain `change` event whenever the source, the loaded file or the
 * play/pause state changes (the GUI listens to it).
 */
export class AudioEngine extends EventTarget {
  readonly context: AudioContext;
  /** Read it every frame with getByteFrequencyData / getFloatTimeDomainData. Its settings are safe to change. */
  readonly analyser: AnalyserNode;
  readonly testSignal: TestSignal;

  private readonly outputGain: GainNode;
  private readonly audioEl: HTMLAudioElement;
  private readonly fileSource: MediaElementAudioSourceNode;
  private mic: MicInput | null = null;
  private objectUrl: string | null = null;
  private _fileName: string | null = null;
  private _source: SourceKind = 'test';
  private _volume = 0.4;
  // Increments on every setSource call, so a slow microphone permission prompt
  // can tell that the user has switched to something else in the meantime.
  private switchToken = 0;

  constructor() {
    super();
    this.context = new AudioContext();
    // Usually already 'running' because we're inside the start click, but some
    // browsers (Safari) create it 'suspended' until resume() is called in a gesture.
    void this.context.resume();

    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.5;

    this.outputGain = this.context.createGain();
    this.outputGain.gain.value = this._volume;
    this.analyser.connect(this.outputGain).connect(this.context.destination);

    this.testSignal = new TestSignal(this.context);

    // createMediaElementSource() may be called only ONCE per <audio> element: the
    // element is permanently rerouted into this context, and a second call throws.
    // So we keep one element and one source node for the app's lifetime and load
    // new files by swapping `audio.src`. (Side effect: the element is now silent
    // unless fileSource is connected to the graph.)
    this.audioEl = new Audio();
    this.audioEl.loop = true; // a visualizer is nicer when the track keeps going
    this.fileSource = this.context.createMediaElementSource(this.audioEl);
    const emit = (): void => this.emitChange();
    this.audioEl.addEventListener('play', emit);
    this.audioEl.addEventListener('pause', emit);

    // The test signal is the default source, so the HUD shows something right away.
    this.connectSource('test', null);
  }

  get source(): SourceKind {
    return this._source;
  }

  /** Never hardcode it: the context uses the output device's rate (commonly 44100 or 48000). */
  get sampleRate(): number {
    return this.context.sampleRate;
  }

  /**
   * Width of one FFT bin in Hz. An N-sample window can only tell apart
   * frequencies that fit a whole number of cycles into it; the lowest is one
   * cycle per window, sampleRate / N Hz, and every bin is a multiple of it.
   * Bigger fftSize → narrower bins (finer pitch detail) but a longer window
   * (slower reaction). That trade-off is fundamental to the FFT.
   */
  get binHz(): number {
    return this.context.sampleRate / this.analyser.fftSize;
  }

  /** Listening volume, 0..1. Applied after the analyser, so it doesn't affect analysis. */
  get volume(): number {
    return this._volume;
  }

  set volume(v: number) {
    this._volume = Math.min(1, Math.max(0, v));
    this.applyOutputGain();
  }

  get fileName(): string | null {
    return this._fileName;
  }

  get hasFile(): boolean {
    return this._fileName !== null;
  }

  get playing(): boolean {
    return this._source === 'file' && !this.audioEl.paused;
  }

  /**
   * Switches the input feeding the analyser. Rejects (and keeps the current
   * source) if the microphone is unavailable or permission is denied.
   */
  async setSource(kind: SourceKind): Promise<void> {
    const token = ++this.switchToken;
    if (kind === this._source) return;

    // Open the mic *before* tearing anything down, so a denied permission (or
    // any other failure) leaves the current source playing.
    let mic: MicInput | null = null;
    if (kind === 'mic') {
      mic = await this.openMicrophone();
      if (token !== this.switchToken) {
        stopTracks(mic.stream); // the user switched elsewhere while the prompt was open
        return;
      }
    }

    this.disconnectSource();
    this.connectSource(kind, mic);
    this.emitChange();

    if (kind === 'file' && this.hasFile) await this.audioEl.play();
  }

  /** Loads a local audio file (from the file picker, a drop, or a File built in the console) and plays it. */
  async loadFile(file: File): Promise<void> {
    if (file.type !== '' && !file.type.startsWith('audio/')) {
      throw new Error(`Not an audio file: ${file.name} (${file.type})`);
    }

    // Point the one <audio> element at the new file. An object URL keeps the File
    // alive in memory until revoked, so release the previous one.
    const previousUrl = this.objectUrl;
    this.objectUrl = URL.createObjectURL(file);
    this.audioEl.src = this.objectUrl;
    if (previousUrl !== null) URL.revokeObjectURL(previousUrl);
    this._fileName = file.name;

    try {
      if (this._source === 'file') {
        await this.audioEl.play();
        this.emitChange();
      } else {
        await this.setSource('file'); // connects the file source and starts playback
      }
    } catch (err) {
      this.unloadFile(); // e.g. a format the browser can't decode
      throw err;
    }
  }

  /** Plays the loaded file, switching to the file source if needed. No-op without a file. */
  async play(): Promise<void> {
    if (!this.hasFile) return;
    if (this._source !== 'file') return this.setSource('file');
    await this.context.resume();
    await this.audioEl.play();
  }

  pause(): void {
    this.audioEl.pause();
  }

  async togglePlay(): Promise<void> {
    if (this.playing) this.pause();
    else await this.play();
  }

  private connectSource(kind: SourceKind, mic: MicInput | null): void {
    this._source = kind;
    // Mute the speakers *before* the mic is connected (see applyOutputGain).
    this.applyOutputGain();

    switch (kind) {
      case 'test':
        this.testSignal.output.connect(this.analyser);
        this.testSignal.start();
        break;
      case 'file':
        this.fileSource.connect(this.analyser);
        break;
      case 'mic':
        if (mic === null) throw new Error('connectSource("mic") needs an open microphone');
        this.mic = mic;
        mic.node.connect(this.analyser);
        break;
    }
  }

  private disconnectSource(): void {
    switch (this._source) {
      case 'test':
        this.testSignal.stop();
        this.testSignal.output.disconnect();
        break;
      case 'file':
        this.audioEl.pause();
        this.fileSource.disconnect();
        break;
      case 'mic':
        if (this.mic !== null) {
          this.mic.node.disconnect();
          // Stopping the tracks releases the device (and turns off the browser's
          // "recording" indicator). Disconnecting the node alone would not.
          stopTracks(this.mic.stream);
          this.mic = null;
        }
        break;
    }
  }

  private async openMicrophone(): Promise<MicInput> {
    const stream = await requestMicrophone();
    try {
      return { stream, node: this.context.createMediaStreamSource(stream) };
    } catch (err) {
      // e.g. Firefox refuses a mic whose sample rate differs from the context's.
      // Release the device rather than leave it recording.
      stopTracks(stream);
      throw err;
    }
  }

  private applyOutputGain(): void {
    const gain = this.outputGain.gain;
    const now = this.context.currentTime;
    gain.cancelScheduledValues(now);
    if (this._source === 'mic') {
      // Never send the mic to the speakers: speakers → mic → speakers is a
      // feedback loop that howls. It still reaches the analyser, which is before this node.
      gain.setValueAtTime(0, now);
    } else {
      // Glide instead of jumping (a jump clicks; a slider drag would "zipper").
      gain.setTargetAtTime(this._volume, now, 0.015);
    }
  }

  private unloadFile(): void {
    this.audioEl.pause();
    this.audioEl.removeAttribute('src');
    this.audioEl.load(); // makes the element drop the old media
    if (this.objectUrl !== null) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this._fileName = null;
    this.emitChange();
  }

  private emitChange(): void {
    this.dispatchEvent(new Event('change'));
  }
}

async function requestMicrophone(): Promise<MediaStream> {
  // mediaDevices only exists in secure contexts (https, or localhost in dev).
  if (!window.isSecureContext || navigator.mediaDevices === undefined) {
    throw new Error('Microphone access needs a secure context (https or localhost).');
  }
  return navigator.mediaDevices.getUserMedia({
    // These are built for voice calls: they filter, gate and constantly re-level
    // the signal. Great for a meeting, but they'd distort what we're measuring.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    video: false,
  });
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}
