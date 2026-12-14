import { describe, expect, it } from 'vitest';
import { ORB_CENTER_Y, ORB_SHAPE, orbMaxRadius, orbMinRadius } from './orbShape';

// Framing limits: the ring has radius 3 with bars up to 2 tall,
// so the orb must stay inside radius 2.5, under y ≈ 3, and above the floor.
const MAX_HORIZONTAL_RADIUS = 2.5;
const CEILING_Y = 3;
const FLOOR_Y = 0;
// How far past the ceiling and floor the default orb may reach in its
// absolute worst case. That case needs full swell, both noise layers at their
// peak, full bass, full treble, a beat and that vertex's band at full level,
// all at once; the defaults (tuned by eye) then reach 0.16 past both limits.
// Accepted on purpose: the orb may dip slightly into the floor grid or rise
// above the ring top for a moment, in exchange for a stronger swell. The
// horizontal limit has no such allowance: the orb must never touch the bars.
const ACCEPTED_OVERSHOOT = 0.2;

describe('orbShape', () => {
  it('adds every term at its peak for the worst-case radius', () => {
    expect(
      orbMaxRadius({
        radius: 1,
        restAmount: 0.1,
        amount: 0.2,
        swellAmount: 0.6,
        kickAmount: 0.3,
        trebleAmount: 0.4,
        spectrumAmount: 0.5,
      }),
    ).toBeCloseTo(3.1);
  });

  it('leaves the swell, the kick and the spectrum texture out of the smallest radius (they only push outward)', () => {
    expect(
      orbMinRadius({
        radius: 1,
        restAmount: 0.1,
        amount: 0.2,
        swellAmount: 0.6,
        kickAmount: 0.3,
        trebleAmount: 0.05,
        spectrumAmount: 0.5,
      }),
    ).toBeCloseTo(0.65);
  });

  it('keeps the default orb inside the ring, and within the accepted overshoot of the ceiling and floor', () => {
    const r = orbMaxRadius(ORB_SHAPE);
    expect(r).toBeLessThanOrEqual(MAX_HORIZONTAL_RADIUS);
    expect(ORB_CENTER_Y + r).toBeLessThanOrEqual(CEILING_Y + ACCEPTED_OVERSHOOT);
    expect(ORB_CENTER_Y - r).toBeGreaterThanOrEqual(FLOOR_Y - ACCEPTED_OVERSHOOT);
  });

  it('never dents the default orb through its own centre', () => {
    expect(orbMinRadius(ORB_SHAPE)).toBeGreaterThan(0.5);
  });
});
