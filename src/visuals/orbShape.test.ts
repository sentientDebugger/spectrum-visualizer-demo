import { describe, expect, it } from 'vitest';
import { ORB_CENTER_Y, ORB_SHAPE, orbMaxRadius, orbMinRadius } from './orbShape';

// Framing limits: the ring has radius 3 with bars up to 2 tall,
// so the orb must stay inside radius 2.5, under y ≈ 3, and above the floor.
const MAX_HORIZONTAL_RADIUS = 2.5;
const CEILING_Y = 3;
const FLOOR_Y = 0;

describe('orbShape', () => {
  it('adds every term at its peak for the worst-case radius', () => {
    expect(
      orbMaxRadius({ radius: 1, restAmount: 0.1, amount: 0.2, kickAmount: 0.3, trebleAmount: 0.4, spectrumAmount: 0.5 }),
    ).toBeCloseTo(2.5);
  });

  it('leaves the kick and the spectrum texture out of the smallest radius (they only push outward)', () => {
    expect(
      orbMinRadius({ radius: 1, restAmount: 0.1, amount: 0.2, kickAmount: 0.3, trebleAmount: 0.05, spectrumAmount: 0.5 }),
    ).toBeCloseTo(0.65);
  });

  it('keeps the default orb inside the ring, under the ceiling and above the floor', () => {
    const r = orbMaxRadius(ORB_SHAPE);
    expect(r).toBeLessThanOrEqual(MAX_HORIZONTAL_RADIUS);
    expect(ORB_CENTER_Y + r).toBeLessThanOrEqual(CEILING_Y);
    expect(ORB_CENTER_Y - r).toBeGreaterThanOrEqual(FLOOR_Y);
  });

  it('never dents the default orb through its own centre', () => {
    expect(orbMinRadius(ORB_SHAPE)).toBeGreaterThan(0.5);
  });
});
