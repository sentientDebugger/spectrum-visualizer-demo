/**
 * Size and displacement numbers for the pulsing orb, kept free of Three.js so
 * the framing math is easy to test. PulsingOrb copies them into its shader
 * uniforms; orb.vert.glsl combines them as
 *
 *   displacement = big · (restAmount + bass · amount)
 *                + beatPulse · kickAmount
 *                + fine · treble · trebleAmount
 *                + band² · spectrumAmount
 *
 * where `big` and `fine` are simplex noise samples in about −1..1 and `band`
 * is the level (0..1) of the log band that vertex listens to.
 */
export interface OrbShape {
  /** Undisplaced sphere radius. */
  radius: number;
  /** Bump depth in silence, so the orb always ripples a little. */
  restAmount: number;
  /** Extra bump depth at full bass (the GUI's "amount"). */
  amount: number;
  /** Uniform outward swell at beatPulse = 1. */
  kickAmount: number;
  /** Depth of the fine noise layer at full treble. */
  trebleAmount: number;
  /** Outward push of a vertex whose own band is at full level (the per-vertex spectrum texture). */
  spectrumAmount: number;
}

/**
 * The amounts share one budget: added up at their peaks (orbMaxRadius), they
 * must keep the orb inside the framing below, which orbShape.test.ts checks.
 * Raising one means lowering another.
 */
export const ORB_SHAPE: Readonly<OrbShape> = {
  radius: 1,
  restAmount: 0.1,
  amount: 0.16,
  kickAmount: 0.08,
  trebleAmount: 0.05,
  spectrumAmount: 0.1,
};

/**
 * Height of the orb's centre. With the defaults the surface spans
 * 1.5 ± 1.49 in the worst case, i.e. y 0.01 .. 2.99: clear of the floor and
 * under y ≈ 3, so the default camera still sees the ring behind it.
 */
export const ORB_CENTER_Y = 1.5;

/**
 * Largest |snoise| we design for. Sampled over millions of points it stays
 * within ±0.97, so 1 is a safe upper bound.
 */
const NOISE_PEAK = 1;

/**
 * Farthest any point of the surface can get from the centre: both noise
 * layers at their peak, at full bass, full treble, the instant of a beat, and
 * that vertex's band at full level.
 */
export function orbMaxRadius(shape: Readonly<OrbShape>): number {
  return (
    shape.radius +
    NOISE_PEAK * (shape.restAmount + shape.amount + shape.trebleAmount) +
    shape.kickAmount +
    shape.spectrumAmount
  );
}

/**
 * Closest any point can get to the centre: both noise layers at their lowest,
 * with no beat and silent bands (the kick and the spectrum texture only ever
 * push outward). Must stay above 0, or a dent would push through the centre
 * and turn the surface inside out.
 */
export function orbMinRadius(shape: Readonly<OrbShape>): number {
  return shape.radius - NOISE_PEAK * (shape.restAmount + shape.amount + shape.trebleAmount);
}
