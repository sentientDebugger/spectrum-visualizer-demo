import { describe, expect, it } from 'vitest';
import { ringAngle, ringFacingY, ringSpacing } from './ringLayout';

describe('ringLayout', () => {
  it('spreads bars evenly over the full circle', () => {
    expect(ringAngle(0, 64)).toBe(0);
    expect(ringAngle(16, 64)).toBeCloseTo(Math.PI / 2);
    expect(ringAngle(63, 64)).toBeLessThan(Math.PI * 2);
  });

  it('turns local +z toward the center', () => {
    for (const theta of [0, 0.7, 2, 4.5]) {
      const phi = ringFacingY(theta);
      const facing = [Math.sin(phi), Math.cos(phi)]; // +z rotated about Y: (x, z)
      expect(facing[0]).toBeCloseTo(-Math.cos(theta));
      expect(facing[1]).toBeCloseTo(-Math.sin(theta));
    }
  });

  it('measures neighbour spacing as the chord between them', () => {
    // Four bars on radius 1 form a square with side √2.
    expect(ringSpacing(1, 4)).toBeCloseTo(Math.SQRT2);
  });
});
