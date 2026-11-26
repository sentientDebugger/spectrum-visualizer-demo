import { describe, expect, it } from 'vitest';
import { bloomStrength, kickedFov, wrapHue } from './polish';

describe('bloomStrength', () => {
  it('is the base when silent', () => {
    expect(bloomStrength(0.3, 0.5, 0.4, 0, 0)).toBeCloseTo(0.3);
  });
  it('adds level and beat contributions linearly', () => {
    expect(bloomStrength(0.3, 0.5, 0.4, 0.5, 1)).toBeCloseTo(0.3 + 0.25 + 0.4);
  });
});

describe('kickedFov', () => {
  it('leaves the base fov at rest and narrows on a beat', () => {
    expect(kickedFov(60, 4, 0)).toBe(60);
    expect(kickedFov(60, 4, 1)).toBe(56);
    expect(kickedFov(60, 4, 0.5)).toBe(58);
  });
  it('a kick of 0 turns the effect off', () => {
    expect(kickedFov(60, 0, 1)).toBe(60);
  });
});

describe('wrapHue', () => {
  it('keeps values in [0, 1)', () => {
    expect(wrapHue(0.25)).toBeCloseTo(0.25);
    expect(wrapHue(1.1)).toBeCloseTo(0.1);
    expect(wrapHue(-0.2)).toBeCloseTo(0.8);
    expect(wrapHue(1)).toBe(0);
    expect(wrapHue(-0.5)).toBeGreaterThanOrEqual(0);
  });
});
