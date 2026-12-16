import { describe, expect, it } from 'vitest';

import {
  CHUNK_STREAM_TOO_LARGE,
  OPERATION_CANCELLED,
  asyncIterableFromPull,
  collectChunkPull,
  drainChunkPullToSink,
  encodeChunkPullBase64,
  pullFromAsyncIterable,
  pullFromBytes,
  type ChunkPull,
} from './streaming';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function pullOf(parts: Uint8Array[]): ChunkPull {
  let index = 0;
  return async () => parts[index++] ?? null;
}

describe('pullFromAsyncIterable', () => {
  it('yields chunks, skips empty ones, and ends with null', async () => {
    async function* source(): AsyncGenerator<Uint8Array> {
      yield enc('ab');
      yield new Uint8Array(0);
      yield enc('cde');
    }
    const pull = pullFromAsyncIterable(source());
    expect(await pull()).toEqual(enc('ab'));
    expect(await pull()).toEqual(enc('cde'));
    expect(await pull()).toBeNull();
    expect(await pull()).toBeNull();
  });

  it('returns the iterator when the token fires', async () => {
    let returnCalls = 0;
    const source: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ done: false as const, value: enc('ab') }),
        return: async () => {
          returnCalls += 1;
          return { done: true as const, value: undefined };
        },
      }),
    };
    const pull = pullFromAsyncIterable(source, { cancelled: true });
    await expect(pull()).rejects.toThrow(OPERATION_CANCELLED);
    expect(returnCalls).toBe(1);
  });
});

describe('asyncIterableFromPull', () => {
  it('round-trips a pull source', async () => {
    const seen: Uint8Array[] = [];
    for await (const chunk of asyncIterableFromPull(pullFromBytes(enc('abcdef'), 2))) {
      seen.push(chunk);
    }
    expect(seen.map((c) => new TextDecoder().decode(c))).toEqual(['ab', 'cd', 'ef']);
  });

  it('stops at the token instead of pulling further', async () => {
    const token = { cancelled: false };
    const pull = pullOf([enc('ab'), enc('cd'), enc('ef')]);
    let count = 0;
    await expect(
      (async () => {
        for await (const chunk of asyncIterableFromPull(pull, token)) {
          void chunk;
          count += 1;
          token.cancelled = true;
        }
      })(),
    ).rejects.toThrow(OPERATION_CANCELLED);
    expect(count).toBe(1);
  });
});

describe('collectChunkPull / drainChunkPullToSink budgets', () => {
  it('collects within the cap and rejects past it without keeping the crossing chunk', async () => {
    await expect(collectChunkPull(pullOf([enc('ab'), enc('cde')]), 5)).resolves.toEqual(enc('abcde'));
    await expect(collectChunkPull(pullOf([enc('ab'), enc('cde')]), 4)).rejects.toThrow(
      CHUNK_STREAM_TOO_LARGE,
    );
  });

  it('rejects an invalid cap up front', async () => {
    await expect(collectChunkPull(pullOf([]), -1)).rejects.toThrow(RangeError);
    await expect(collectChunkPull(pullOf([]), Number.NaN)).rejects.toThrow(RangeError);
  });

  it('drains to the sink and never delivers a crossing chunk', async () => {
    const delivered: Uint8Array[] = [];
    const sink = async (chunk: Uint8Array): Promise<void> => {
      delivered.push(chunk);
    };
    await expect(
      drainChunkPullToSink(pullOf([enc('ab'), enc('cdef')]), sink, 5),
    ).rejects.toThrow(CHUNK_STREAM_TOO_LARGE);
    expect(delivered.map((c) => new TextDecoder().decode(c))).toEqual(['ab']);

    const total = await drainChunkPullToSink(pullOf([enc('ab'), enc('cde')]), sink, 5);
    expect(total).toBe(5);
    expect(delivered).toHaveLength(3);
  });
});

describe('encodeChunkPullBase64', () => {
  it('matches the standard encoding at every chunk alignment', async () => {
    for (let length = 0; length <= 10; length += 1) {
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i += 1) bytes[i] = (i * 37 + length * 11) & 0xff;
      const expected = Buffer.from(bytes).toString('base64');
      for (const step of [1, 2, 3, 4, 7]) {
        const encoded = await encodeChunkPullBase64(pullFromBytes(bytes, step), 1024);
        expect(encoded).toBe(expected);
      }
    }
  });

  it('encodes text vectors with padding', async () => {
    await expect(encodeChunkPullBase64(pullFromBytes(enc('f'), 1), 8)).resolves.toBe('Zg==');
    await expect(encodeChunkPullBase64(pullFromBytes(enc('fo'), 1), 8)).resolves.toBe('Zm8=');
    await expect(encodeChunkPullBase64(pullFromBytes(enc('foo'), 2), 8)).resolves.toBe('Zm9v');
  });

  it('enforces the byte cap while pulling', async () => {
    await expect(
      encodeChunkPullBase64(pullOf([enc('abcd'), enc('efgh')]), 6),
    ).rejects.toThrow(CHUNK_STREAM_TOO_LARGE);
    await expect(
      encodeChunkPullBase64(pullOf([enc('ab')]), 8, { cancelled: true }),
    ).rejects.toThrow(OPERATION_CANCELLED);
  });
});
