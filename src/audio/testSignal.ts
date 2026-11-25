/**
 * A synthesized 120 BPM loop, so every audio feature can be checked without a
 * music file. Four voices, each in its own frequency region so you can see on
 * the HUD which bins each one lights up:
 *
 *   kick   every beat      sine sweeping 150 → 45 Hz    (far left of the spectrum)
 *   hat    every off-beat  white noise above ~7 kHz     (right side)
 *   bass   one note a bar  sawtooth 44–65 Hz, lowpassed (far left, sustained)
 *   pad    one chord a bar three soft sines 330–660 Hz  (a few thin peaks, left-of-centre)
 *
 * Bass and pad follow a 4-bar progression: Am – F – C – G.
 */

export type VoiceName = 'kick' | 'hat' | 'bass' | 'pad';
export const VOICE_NAMES: readonly VoiceName[] = ['kick', 'hat', 'bass', 'pad'];

const BPM = 120;
const BEAT_S = 60 / BPM; // 0.5 s
const STEPS_PER_BEAT = 2; // we step in 8th notes: even steps = beats, odd = off-beats
const STEP_S = BEAT_S / STEPS_PER_BEAT; // 0.25 s
const STEPS_PER_BAR = 4 * STEPS_PER_BEAT;
const BAR_S = 4 * BEAT_S; // 2 s

// Lookahead scheduling ("A Tale of Two Clocks", Chris Wilson).
// JS timers are imprecise (they can fire tens of ms late), but the audio clock
// (ctx.currentTime) is sample-accurate. So a cheap timer wakes up often and
// books every note that falls within the next SCHEDULE_AHEAD_S at its exact
// audio time; the audio thread then plays them on time even if JS stalls.
const TIMER_MS = 25;
const SCHEDULE_AHEAD_S = 0.1;

const BASS_HZ = [55.0, 43.65, 65.41, 49.0]; // A1 F1 C2 G1
const PAD_CHORDS_HZ = [
  [440.0, 523.25, 659.25], // A minor: A4 C5 E5
  [349.23, 440.0, 523.25], // F major: F4 A4 C5
  [329.63, 392.0, 523.25], // C major: E4 G4 C5
  [392.0, 493.88, 587.33], // G major: G4 B4 D5
];

// Exponential ramps can't reach 0 (the math needs a ratio), so we fade to a
// value that is inaudible instead. Exponential decays sound natural because
// we hear loudness logarithmically.
const SILENT = 0.0001;

export class TestSignal {
  /** Connect this to wherever the signal should go. The engine wires it to the analysers. */
  readonly output: GainNode;

  private readonly ctx: BaseAudioContext;
  // One gain "bus" per voice: muting a bus silences a voice instantly, even a
  // bass note that is halfway through its bar, and un-muting brings it back mid-note.
  private readonly buses: Record<VoiceName, GainNode>;
  private readonly enabled: Record<VoiceName, boolean> = { kick: true, hat: true, bass: true, pad: true };
  private readonly noise: AudioBuffer;

  private timerId: number | undefined;
  private step = 0;
  private nextStepTime = 0;

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx;
    this.output = ctx.createGain();
    this.buses = {
      kick: this.createBus(),
      hat: this.createBus(),
      bass: this.createBus(),
      pad: this.createBus(),
    };

    // One second of white noise, generated once and reused by every hi-hat.
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  get running(): boolean {
    return this.timerId !== undefined;
  }

  start(): void {
    if (this.running) return;
    this.step = 0;
    this.nextStepTime = this.ctx.currentTime + 0.05;
    this.tick();
    // Browsers throttle setInterval in background tabs (to about once a second,
    // or less). Then the 100 ms lookahead isn't enough and notes get skipped
    // while the tab is hidden (see tick). Acceptable for a demo.
    this.timerId = window.setInterval(this.tick, TIMER_MS);
  }

  /** Stops booking new notes. Notes already booked (≤100 ms ahead, plus sustained bass/pad tails) still play. */
  stop(): void {
    if (this.timerId === undefined) return;
    window.clearInterval(this.timerId);
    this.timerId = undefined;
  }

  isVoiceEnabled(name: VoiceName): boolean {
    return this.enabled[name];
  }

  setVoiceEnabled(name: VoiceName, on: boolean): void {
    this.enabled[name] = on;
    // A short ramp instead of a jump: an instant gain change makes an audible click.
    this.buses[name].gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.01);
  }

  private createBus(): GainNode {
    const bus = this.ctx.createGain();
    bus.connect(this.output);
    return bus;
  }

  private readonly tick = (): void => {
    const now = this.ctx.currentTime;

    // If the timer was throttled we may have fallen behind. Booking every missed
    // step now would fire them all at once, so skip them and stay on the grid.
    if (this.nextStepTime < now) {
      const missed = Math.ceil((now - this.nextStepTime) / STEP_S);
      this.step += missed;
      this.nextStepTime += missed * STEP_S;
    }

    while (this.nextStepTime < now + SCHEDULE_AHEAD_S) {
      this.scheduleStep(this.step, this.nextStepTime);
      this.step++;
      this.nextStepTime += STEP_S;
    }
  };

  private scheduleStep(step: number, t: number): void {
    const stepInBar = step % STEPS_PER_BAR;
    if (stepInBar % STEPS_PER_BEAT === 0) this.kick(t);
    else this.hat(t);

    if (stepInBar === 0) {
      const bar = Math.floor(step / STEPS_PER_BAR) % BASS_HZ.length;
      this.bass(t, BASS_HZ[bar], BAR_S);
      this.pad(t, PAD_CHORDS_HZ[bar], BAR_S);
    }
  }

  // Source nodes (oscillators, buffer sources) are one-shot: once stopped they
  // can't be restarted. So every note builds a tiny throwaway graph. That's the
  // intended pattern: they are cheap, and are garbage-collected after they end.

  private kick(t: number): void {
    const osc = this.ctx.createOscillator(); // sine by default
    const amp = this.ctx.createGain();
    // The fast downward pitch sweep is what makes a sine sound like a drum "thump".
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    amp.gain.setValueAtTime(SILENT, t);
    amp.gain.exponentialRampToValueAtTime(0.8, t + 0.003);
    amp.gain.exponentialRampToValueAtTime(SILENT, t + 0.4);
    osc.connect(amp).connect(this.buses.kick);
    playOnce(osc, t, t + 0.42, amp);
  }

  private hat(t: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    // White noise has equal energy at every frequency; the highpass keeps only
    // the top end, which is where a hi-hat's "tss" lives.
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    const amp = this.ctx.createGain();
    amp.gain.setValueAtTime(SILENT, t);
    amp.gain.exponentialRampToValueAtTime(0.25, t + 0.001);
    amp.gain.exponentialRampToValueAtTime(SILENT, t + 0.05);
    src.connect(hp).connect(amp).connect(this.buses.hat);
    playOnce(src, t, t + 0.06, hp, amp);
  }

  private bass(t: number, hz: number, dur: number): void {
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = hz;
    // A sawtooth has every harmonic (hz, 2·hz, 3·hz, …). The lowpass removes most
    // of them so the energy stays in the bass region instead of smearing upward.
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 220;
    const amp = this.ctx.createGain();
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(0.3, t + 0.01);
    amp.gain.setValueAtTime(0.3, t + dur - 0.1);
    amp.gain.linearRampToValueAtTime(0, t + dur);
    osc.connect(lp).connect(amp).connect(this.buses.bass);
    playOnce(osc, t, t + dur, lp, amp);
  }

  private pad(t: number, chord: readonly number[], dur: number): void {
    for (const hz of chord) {
      const osc = this.ctx.createOscillator(); // pure sines: one clean peak per note on the HUD
      osc.frequency.value = hz;
      const amp = this.ctx.createGain();
      // Slow attack and release, overlapping the next chord slightly, so it swells softly.
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(0.06, t + 0.3);
      amp.gain.setValueAtTime(0.06, t + dur - 0.2);
      amp.gain.linearRampToValueAtTime(0, t + dur + 0.2);
      osc.connect(amp).connect(this.buses.pad);
      playOnce(osc, t, t + dur + 0.2, amp);
    }
  }
}

/** Starts and stops a one-shot source, then detaches its little graph once it has finished. */
function playOnce(src: AudioScheduledSourceNode, start: number, stop: number, ...rest: AudioNode[]): void {
  src.onended = () => {
    src.disconnect();
    for (const node of rest) node.disconnect();
  };
  src.start(start);
  src.stop(stop);
}
