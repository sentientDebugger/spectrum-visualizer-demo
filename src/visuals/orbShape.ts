/**
 * Size and displacement numbers for the pulsing orb, kept free of Three.js so
 * the framing math is easy to test. PulsingOrb copies them into its shader
 * uniforms; orb.vert.glsl combines them as
 *
 *   displacement = big · (restAmount + bass · amount)
 *                + beatPulse · kickAmount
 *                + fine · treble · trebleAmount
 *
 * where `big` and `fine` are simplex noise samples in about −1..1.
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
}

export const ORB_SHAPE: Readonly<OrbShape> = {
  radius: 1,
  restAmount: 0.1,
  amount: 0.22,
  kickAmount: 0.08,
  trebleAmount: 0.05,
};

/**
 * Height of the orb's centre. With the defaults the surface spans
 * 1.5 ± 1.45 in the worst case, i.e. y 0.05 .. 2.95: clear of the floor and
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
 * layers at their peak, at full bass, full treble and the instant of a beat.
 */
export function orbMaxRadius(shape: Readonly<OrbShape>): number {
  return (
    shape.radius +
    NOISE_PEAK * (shape.restAmount + shape.amount + shape.trebleAmount) +
    shape.kickAmount
  );
}

/**
 * Closest any point can get to the centre: both noise layers at their lowest,
 * with no beat (the kick only ever pushes outward). Must stay above 0, or a
 * dent would push through the centre and turn the surface inside out.
 */
export function orbMinRadius(shape: Readonly<OrbShape>): number {
  return shape.radius - NOISE_PEAK * (shape.restAmount + shape.amount + shape.trebleAmount);
}
