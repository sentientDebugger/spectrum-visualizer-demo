/**
 * Size and displacement numbers for the pulsing orb, kept free of Three.js so
 * the framing math is easy to test. PulsingOrb copies them into its shader
 * uniforms; orb.vert.glsl combines them as
 *
 *   displacement = big · (restAmount + bass · amount)
 *                + swell · swellAmount
 *                + beatPulse · kickAmount
 *                + fine · treble · trebleAmount
 *                + band² · spectrumAmount
 *
 * where `big` and `fine` are simplex noise samples in about −1..1, `swell` is
 * where the overall spectrum level sits within its last half second (0..1,
 * centred near 0.5) and `band` is the level (0..1) of the log band that
 * vertex listens to.
 */
export interface OrbShape {
  /** Undisplaced sphere radius. */
  radius: number;
  /** Bump depth in silence, so the orb always ripples a little. */
  restAmount: number;
  /** Extra bump depth at full bass (the GUI's "amount (bass)"). */
  amount: number;
  /** Outward push of the whole orb at swell = 1. The swell centres near 0.5 and swings both ways with changes in the overall spectrum level. */
  swellAmount: number;
  /** Extra outward push of the whole orb at beatPulse = 1: a small accent on top of the swell. */
  kickAmount: number;
  /** Depth of the fine noise layer at full treble. */
  trebleAmount: number;
  /** Outward push of a vertex whose own band is at full level (the per-vertex spectrum texture). */
  spectrumAmount: number;
}

/**
 * The amounts share one budget: added up at their peaks (orbMaxRadius), they
 * should keep the orb inside the framing below, which orbShape.test.ts
 * checks. Raising one means lowering another, or accepting some overshoot.
 * The radius is 0.85 rather than 1 to make room for the swell, the largest
 * amount: it carries most of the orb's motion, so the beat kick is only a
 * small accent on top. These values were tuned by eye and slightly overshoot
 * the budget in the worst case (see ORB_CENTER_Y).
 */
export const ORB_SHAPE: Readonly<OrbShape> = {
  radius: 0.85,
  restAmount: 0.1,
  amount: 0.16,
  swellAmount: 0.38,
  kickAmount: 0.02,
  trebleAmount: 0.05,
  spectrumAmount: 0.1,
};

/**
 * Height of the orb's centre. With the defaults the surface spans 1.5 ± 1.66
 * in the absolute worst case, i.e. y −0.16 .. 3.16: 0.16 past the floor and
 * the top of the ring (y ≈ 3). That needs full swell, both noise layers at
 * their peak, full bass, full treble, a beat and that vertex's band at full
 * level, all at the same point and moment, so in practice the orb stays
 * clear. The overshoot was accepted for a stronger swell (orbShape.test.ts
 * allows up to 0.2).
 */
export const ORB_CENTER_Y = 1.5;

/**
 * Largest |snoise| we design for. Sampled over millions of points it stays
 * within ±0.97, so 1 is a safe upper bound.
 */
const NOISE_PEAK = 1;

/**
 * Farthest any point of the surface can get from the centre: both noise
 * layers at their peak, at full bass, full treble, full swell, the instant of
 * a beat, and that vertex's band at full level.
 */
export function orbMaxRadius(shape: Readonly<OrbShape>): number {
  return (
    shape.radius +
    NOISE_PEAK * (shape.restAmount + shape.amount + shape.trebleAmount) +
    shape.swellAmount +
    shape.kickAmount +
    shape.spectrumAmount
  );
}

/**
 * Closest any point can get to the centre: both noise layers at their lowest,
 * with no swell, no beat and silent bands (the swell, the kick and the
 * spectrum texture only ever push outward). Must stay above 0, or a dent
 * would push through the centre and turn the surface inside out.
 */
export function orbMinRadius(shape: Readonly<OrbShape>): number {
  return shape.radius - NOISE_PEAK * (shape.restAmount + shape.amount + shape.trebleAmount);
}
