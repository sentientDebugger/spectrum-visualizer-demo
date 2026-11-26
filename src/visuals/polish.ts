// Pure "feel" math (bloom strength, beat zoom, hue wrapping), kept free of
// Three.js so it can be unit tested.

/** Bloom strength: a resting glow, plus more when loud, plus a flash on each beat. */
export function bloomStrength(
  base: number,
  levelGain: number,
  beatGain: number,
  level: number,
  beatPulse: number,
): number {
  return base + level * levelGain + beatPulse * beatGain;
}

/** Camera fov (degrees) for a beat: `baseFov` at rest, `kickDegrees` narrower at beatPulse = 1. */
export function kickedFov(baseFov: number, kickDegrees: number, beatPulse: number): number {
  return baseFov - kickDegrees * beatPulse;
}

/** Wraps a hue to [0, 1). Hue is a position on a colour wheel, so 1.1 is the same as 0.1. */
export function wrapHue(hue: number): number {
  return hue - Math.floor(hue);
}
