import { describe, expect, it } from 'vitest';
import { acceptShareSources, partitionShareOutcome } from './shareIntake';
import type { ShareSourceLike } from './shareIntake';

function src(uri: string): ShareSourceLike {
  return { uri, name: uri };
}

describe('acceptShareSources', () => {
  it('queues new sources in order and returns them', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([src('a'), src('b')], queue, new Set(), new Set());
    expect(accepted.map((s) => s.uri)).toEqual(['a', 'b']);
    expect(queue.map((s) => s.uri)).toEqual(['a', 'b']);
  });

  it('skips a URI already consumed by an earlier copy', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([src('a'), src('b')], queue, new Set(), new Set(['a']));
    expect(accepted.map((s) => s.uri)).toEqual(['b']);
  });

  it('skips a URI whose copy is in flight', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([src('a')], queue, new Set(['a']), new Set());
    expect(accepted).toEqual([]);
    expect(queue).toEqual([]);
  });

  it('skips a URI already waiting in the queue', () => {
    const queue: ShareSourceLike[] = [src('a')];
    const accepted = acceptShareSources([src('a'), src('b')], queue, new Set(), new Set());
    expect(accepted.map((s) => s.uri)).toEqual(['b']);
    expect(queue.map((s) => s.uri)).toEqual(['a', 'b']);
  });

  it('accepts a repeated URI inside one batch only once', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([src('a'), src('a')], queue, new Set(), new Set());
    expect(accepted).toHaveLength(1);
    expect(queue).toHaveLength(1);
  });

  it('accepts a failed source again once it leaves the queue and flight', () => {
    const queue: ShareSourceLike[] = [];
    acceptShareSources([src('a')], queue, new Set(), new Set());
    queue.splice(0, queue.length);
    const accepted = acceptShareSources([src('a')], queue, new Set(), new Set());
    expect(accepted.map((s) => s.uri)).toEqual(['a']);
  });

  it('ignores sources without a URI', () => {
    const queue: ShareSourceLike[] = [];
    const accepted = acceptShareSources([{ uri: '', name: 'x' }], queue, new Set(), new Set());
    expect(accepted).toEqual([]);
    expect(queue).toEqual([]);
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
