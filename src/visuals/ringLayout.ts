/** Pure placement math for the spectrum ring, kept free of Three.js so it is easy to test. */

/** Angle (radians, 0..2π) of bar `i` of `n` around the circle. */
export function ringAngle(i: number, n: number): number {
  return (i / n) * Math.PI * 2;
}

/**
 * Rotation about the Y axis that makes a box's local +z point at the circle's
 * center when the box sits at (r·cosθ, 0, r·sinθ).
 *
 * Rotating +z by φ about Y gives (sin φ, 0, cos φ). We want the inward
 * direction (−cos θ, 0, −sin θ), which solves to φ = −θ − π/2.
 */
export function ringFacingY(theta: number): number {
  return -theta - Math.PI / 2;
}

/** Straight-line distance between the centers of two neighbouring bars. */
export function ringSpacing(radius: number, n: number): number {
  return 2 * radius * Math.sin(Math.PI / n);
}
