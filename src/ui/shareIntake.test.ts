import { describe, expect, it } from 'vitest';
import {
  acceptShareSources,
  isShareConsumed,
  markShareConsumed,
  mergeFailedShares,
  partitionShareOutcome,
  pruneConsumedShares,
  shareDrainDisposition,
  shareRetryDelayMs,
  shouldAutoRetryShare,
  SHARE_CONSUMED_WINDOW_MS,
  MAX_SHARE_AUTO_RETRIES,
  MAX_SHARE_BLOCKED_POLLS,
} from './shareIntake';
import type { ConsumedShares, ShareSourceLike } from './shareIntake';

function src(uri: string): ShareSourceLike {
  return { uri, name: uri };
}

function consumed(entries: [string, number][] = []): ConsumedShares {
  return new Map(entries);
}

describe('acceptShareSources', () => {
  it('queues new sources in order and returns them', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([src('a'), src('b')], queue, new Set(), consumed());
    expect(accepted.map((s) => s.uri)).toEqual(['a', 'b']);
    expect(queue.map((s) => s.uri)).toEqual(['a', 'b']);
  });

  it('skips a URI consumed within its delivery window', () => {
    const queue: ShareSourceLike[] = [];
    const now = 1_000;
    const accepted = acceptShareSources(
      [src('a'), src('b')],
      queue,
      new Set(),
      consumed([['a', now + SHARE_CONSUMED_WINDOW_MS]]),
      now,
    );
    expect(accepted.map((s) => s.uri)).toEqual(['b']);
  });

  it('accepts a URI again once its delivery window has passed', () => {
    const queue: ShareSourceLike[] = [];
    const now = 10_000;
    const dedupe = consumed([['a', now - 1]]);
    const accepted = acceptShareSources([src('a')], queue, new Set(), dedupe, now);
    expect(accepted.map((s) => s.uri)).toEqual(['a']);
    expect(dedupe.has('a')).toBe(false);
  });

  it('skips a URI whose copy is in flight', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([src('a')], queue, new Set(['a']), consumed());
    expect(accepted).toEqual([]);
    expect(queue).toEqual([]);
  });

  it('skips a URI already waiting in the queue', () => {
    const queue: ShareSourceLike[] = [src('a')];
    const accepted = acceptShareSources([src('a'), src('b')], queue, new Set(), consumed());
    expect(accepted.map((s) => s.uri)).toEqual(['b']);
    expect(queue.map((s) => s.uri)).toEqual(['a', 'b']);
  });

  it('accepts a repeated URI inside one batch only once', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([src('a'), src('a')], queue, new Set(), consumed());
    expect(accepted).toHaveLength(1);
    expect(queue).toHaveLength(1);
  });

  it('accepts a failed source again once it leaves the queue and flight', () => {
    const queue: ShareSourceLike[] = [];
    acceptShareSources([src('a')], queue, new Set(), consumed());
    queue.splice(0, queue.length);
    const accepted = acceptShareSources([src('a')], queue, new Set(), consumed());
    expect(accepted.map((s) => s.uri)).toEqual(['a']);
  });

  it('ignores sources without a URI', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([{ uri: '', name: 'x' }], queue, new Set(), consumed());
    expect(accepted).toEqual([]);
    expect(queue).toEqual([]);
  });
});

describe('consumed delivery window', () => {
  it('marks a URI consumed until the window ends, then it expires', () => {
    const dedupe = consumed();
    markShareConsumed(dedupe, 'a', 1_000);
    expect(isShareConsumed(dedupe, 'a', 1_000)).toBe(true);
    expect(isShareConsumed(dedupe, 'a', 1_000 + SHARE_CONSUMED_WINDOW_MS - 1)).toBe(true);
    expect(isShareConsumed(dedupe, 'a', 1_000 + SHARE_CONSUMED_WINDOW_MS)).toBe(false);
  });

  it('prunes only expired entries', () => {
    const dedupe = consumed([
      ['old', 10],
      ['fresh', 10_000],
    ]);
    pruneConsumedShares(dedupe, 5_000);
    expect([...dedupe.keys()]).toEqual(['fresh']);
  });
});

describe('partitionShareOutcome', () => {
  it('splits a batch into copied and remaining sources', () => {
    const a = src('a');
    const b = src('b');
    const c = src('c');
    const { succeeded, remaining } = partitionShareOutcome([a, b, c], [c, a]);
    expect(succeeded).toEqual([a, c]);
    expect(remaining).toEqual([b]);
  });

  it('reports an empty batch as fully remaining', () => {
    const { succeeded, remaining } = partitionShareOutcome([], [src('a')]);
    expect(succeeded).toEqual([]);
    expect(remaining).toEqual([]);
  });
});

describe('shareDrainDisposition', () => {
  it('keeps a blocked batch queued (the import never started)', () => {
    expect(shareDrainDisposition({ blocked: true, cancelled: false }, 2)).toBe('blocked');
  });

  it('drops a user-cancelled batch instead of re-queueing it', () => {
    expect(shareDrainDisposition({ blocked: false, cancelled: true }, 2)).toBe('cancelled');
  });

  it('holds a failed batch for a surfaced retry', () => {
    expect(shareDrainDisposition({ blocked: false, cancelled: false }, 1)).toBe('failed');
  });

  it('completes when nothing remains, even after a cancel', () => {
    expect(shareDrainDisposition({ blocked: false, cancelled: true }, 0)).toBe('complete');
    expect(shareDrainDisposition({ blocked: false, cancelled: false }, 0)).toBe('complete');
  });
});

describe('bounded share retries', () => {
  it('allows only the bounded number of automatic retries', () => {
    expect(shouldAutoRetryShare(0)).toBe(true);
    expect(shouldAutoRetryShare(MAX_SHARE_AUTO_RETRIES - 1)).toBe(true);
    expect(shouldAutoRetryShare(MAX_SHARE_AUTO_RETRIES)).toBe(false);
    expect(shouldAutoRetryShare(MAX_SHARE_AUTO_RETRIES + 5)).toBe(false);
    expect(MAX_SHARE_BLOCKED_POLLS).toBeGreaterThan(0);
  });

  it('backs the retry delay off with each attempt', () => {
    expect(shareRetryDelayMs(0)).toBeLessThan(shareRetryDelayMs(1));
    expect(shareRetryDelayMs(1)).toBeLessThan(shareRetryDelayMs(2));
  });
});

describe('mergeFailedShares', () => {
  it('holds each failed URI once, preserving order', () => {
    const merged = mergeFailedShares([src('a')], [src('a'), src('b'), src('b')]);
    expect(merged.map((s) => s.uri)).toEqual(['a', 'b']);
  });
});
