import { describe, expect, it } from 'vitest';
import {
  clampedScrollOffset,
  hasSavedScrollOffset,
  maxScrollOffset,
  nextRestoreStep,
} from './scrollRestore';

describe('maxScrollOffset / clampedScrollOffset', () => {
  it('clamps to the reachable range of tall content', () => {
    expect(maxScrollOffset(1000, 400)).toBe(600);
    expect(clampedScrollOffset(300, 1000, 400)).toBe(300);
    expect(clampedScrollOffset(900, 1000, 400)).toBe(600);
  });

  it('returns zero for content shorter than the viewport', () => {
    expect(maxScrollOffset(300, 400)).toBe(0);
    expect(clampedScrollOffset(500, 300, 400)).toBe(0);
  });

  it('treats an unknown viewport as zero height', () => {
    expect(clampedScrollOffset(500, 1000, 0)).toBe(500);
    expect(clampedScrollOffset(1500, 1000, 0)).toBe(1000);
  });

  it('never returns a negative offset', () => {
    expect(clampedScrollOffset(-50, 1000, 400)).toBe(0);
  });
});

describe('hasSavedScrollOffset', () => {
  it('treats an offset of exactly 0 as a saved position (the top)', () => {
    expect(hasSavedScrollOffset(0)).toBe(true);
    expect(hasSavedScrollOffset(250)).toBe(true);
  });

  it('treats only a missing offset as unsaved', () => {
    expect(hasSavedScrollOffset(null)).toBe(false);
    expect(hasSavedScrollOffset(undefined)).toBe(false);
  });
});

describe('nextRestoreStep', () => {
  it('finishes immediately when the target is reachable', () => {
    expect(
      nextRestoreStep({ target: 300, contentHeight: 1000, viewportHeight: 400, attempt: 1 }),
    ).toEqual({ offset: 300, done: true });
  });

  it('finishes at the top when the content fits the viewport', () => {
    expect(
      nextRestoreStep({ target: 300, contentHeight: 350, viewportHeight: 400, attempt: 1 }),
    ).toEqual({ offset: 0, done: true });
  });

  it('ratchets to the furthest reachable offset while content grows', () => {
    expect(
      nextRestoreStep({ target: 900, contentHeight: 1000, viewportHeight: 400, attempt: 1 }),
    ).toEqual({ offset: 600, done: false });
  });

  it('gives up at the clamped offset once attempts run out', () => {
    expect(
      nextRestoreStep({ target: 900, contentHeight: 1000, viewportHeight: 400, attempt: 8 }),
    ).toEqual({ offset: 600, done: true });
  });

  it('waits out empty content only until the attempt budget ends', () => {
    expect(
      nextRestoreStep({ target: 100, contentHeight: 0, viewportHeight: 400, attempt: 2 }),
    ).toEqual({ offset: 0, done: false });
    expect(
      nextRestoreStep({ target: 100, contentHeight: 0, viewportHeight: 400, attempt: 8 }),
    ).toEqual({ offset: 0, done: true });
  });
});
