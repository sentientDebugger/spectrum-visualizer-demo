import { wrapHue } from './polish';

/**
 * One shared hue offset that the ring, orb and particles all add to their own
 * colours, so the whole scene drifts around the colour wheel together.
 * Hue is circular (0 and 1 are the same red), so it can drift forever.
 */
export class Palette {
  /** GUI toggle. Turning it off freezes the colours where they are. */
  enabled = true;
  /** Full trips around the wheel per second: 0.02 = one lap every 50 s. */
  speed = 0.02;
  /** Current offset, 0..1. */
  shift = 0;

  update(dt: number): void {
    if (this.enabled) this.shift = wrapHue(this.shift + this.speed * dt);
  }
}
