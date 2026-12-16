/**
 * Shared chunk primitives for bounded-memory transfer paths.
 *
 * Large transfers (backup export/restore, LAN sync) move bytes as a
 * sequence of bounded chunks instead of whole buffers: a pull source
 * hands out one chunk at a time, a sink consumes one chunk at a time.
 * Cancellation is cooperative — loops check the token between chunks.
 */

/** Cooperative cancellation token checked between chunks. */
export interface CancelTokenLike {
  readonly cancelled: boolean;
}

/** Error message used to signal a cancelled chunked operation. */
export const OPERATION_CANCELLED = 'darspack.cancelled';

/** True when `e` is the cancellation error of a chunked operation. */
export function isOperationCancelled(e: unknown): boolean {
  return e instanceof Error && e.message === OPERATION_CANCELLED;
}

/** Throw the cancellation error when `token` has fired. */
export function throwIfCancelled(token: CancelTokenLike | undefined): void {
  if (token?.cancelled) throw new Error(OPERATION_CANCELLED);
}

/** Pull the next chunk, or null at end of input. Never returns an empty chunk. */
export type ChunkPull = () => Promise<Uint8Array | null>;

/** Consume one chunk (already size-bounded by the pull side). */
export type ChunkSink = (chunk: Uint8Array) => Promise<void>;

/** Chunk size for file/network streaming loops (1 MiB). */
export const STREAM_CHUNK_BYTES = 1024 * 1024;

/** Error message used when a chunk stream grows past its byte budget. */
export const CHUNK_STREAM_TOO_LARGE = 'darspack.chunkstreamtoolarge';

/** True when `e` signals a chunk stream past its byte budget. */
export function isChunkStreamTooLarge(e: unknown): boolean {
  return e instanceof Error && e.message === CHUNK_STREAM_TOO_LARGE;
}

function resolveMaxBytes(maxBytes: number | undefined): number {
  if (maxBytes === undefined) return Number.POSITIVE_INFINITY;
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new RangeError('maxBytes must be a finite non-negative number');
  }
  return Math.trunc(maxBytes);
}

/**
 * Adapt an async iterable of chunks to a pull source. Empty chunks are
 * skipped (a pull never returns one); the token is checked before
 * each step and the iterator is returned when it fires.
 */
export function pullFromAsyncIterable(
  source: AsyncIterable<Uint8Array>,
  token?: CancelTokenLike,
): ChunkPull {
  const iterator = source[Symbol.asyncIterator]();
  let finished = false;
  return async () => {
    if (finished) return null;
    try {
      for (;;) {
        throwIfCancelled(token);
        const step = await iterator.next();
        if (step.done) {
          finished = true;
          return null;
        }
        const chunk = step.value;
        if (chunk && chunk.length > 0) return chunk;
      }
    } catch (e) {
      finished = true;
      try {
        await iterator.return?.();
      } catch {
        // The original error is the one that matters.
      }
      throw e;
    }
  };
}

/** Adapt a pull source to an async iterable of chunks. */
export function asyncIterableFromPull(
  pull: ChunkPull,
  token?: CancelTokenLike,
): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]: () => {
      let finished = false;
      const iterator: AsyncIterator<Uint8Array> = {
        async next(): Promise<IteratorResult<Uint8Array>> {
          if (finished) return { done: true, value: undefined };
          try {
            for (;;) {
              throwIfCancelled(token);
              const chunk = await pull();
              if (chunk === null) {
                finished = true;
                return { done: true, value: undefined };
              }
              if (chunk.length > 0) return { done: false, value: chunk };
            }
          } catch (e) {
            finished = true;
            throw e;
          }
        },
        async return(): Promise<IteratorResult<Uint8Array>> {
          finished = true;
          return { done: true, value: undefined };
        },
      };
      return iterator;
    },
  };
}

/**
 * Drain a pull source into one buffer, rejecting the moment the
 * streamed total would pass `maxBytes` (before the crossing chunk is
 * kept). For callers that truly need the bytes whole — a fetch
 * implementation without a streaming body, for example — this is the
 * single concatenation, with the cap enforced while pulling.
 */
export async function collectChunkPull(
  pull: ChunkPull,
  maxBytes: number,
  token?: CancelTokenLike,
): Promise<Uint8Array> {
  const cap = resolveMaxBytes(maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    throwIfCancelled(token);
    const chunk = await pull();
    if (chunk === null) break;
    if (chunk.length === 0) continue;
    if (total + chunk.length > cap) throw new Error(CHUNK_STREAM_TOO_LARGE);
    chunks.push(chunk);
    total += chunk.length;
  }
  return concatChunks(chunks);
}

/**
 * Drain a pull source into `sink` chunk by chunk, enforcing `maxBytes`
 * before any crossing chunk reaches the sink. Returns the byte count.
 */
export async function drainChunkPullToSink(
  pull: ChunkPull,
  sink: ChunkSink,
  maxBytes?: number,
  token?: CancelTokenLike,
): Promise<number> {
  const cap = resolveMaxBytes(maxBytes);
  let total = 0;
  for (;;) {
    throwIfCancelled(token);
    const chunk = await pull();
    if (chunk === null) break;
    if (chunk.length === 0) continue;
    if (total + chunk.length > cap) throw new Error(CHUNK_STREAM_TOO_LARGE);
    total += chunk.length;
    await sink(chunk);
  }
  return total;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Encode a pull source to base64 without holding the bytes whole or
 * building a binary-string copy first: chunks are carried over in
 * groups of three bytes, so peak extra memory is the output string
 * itself plus one chunk. `maxBytes` is enforced as chunks arrive.
 */
export async function encodeChunkPullBase64(
  pull: ChunkPull,
  maxBytes: number,
  token?: CancelTokenLike,
): Promise<string> {
  const cap = resolveMaxBytes(maxBytes);
  const parts: string[] = [];
  let line = '';
  const pushText = (text: string): void => {
    line += text;
    if (line.length >= 16384) {
      parts.push(line);
      line = '';
    }
  };
  const pushTriples = (data: Uint8Array, usable: number): void => {
    for (let i = 0; i < usable; i += 3) {
      const a = data[i] ?? 0;
      const b = data[i + 1] ?? 0;
      const c = data[i + 2] ?? 0;
      line +=
        (BASE64_ALPHABET[a >> 2] ?? '') +
        (BASE64_ALPHABET[((a & 3) << 4) | (b >> 4)] ?? '') +
        (BASE64_ALPHABET[((b & 15) << 2) | (c >> 6)] ?? '') +
        (BASE64_ALPHABET[c & 63] ?? '');
      if (line.length >= 16384) {
        parts.push(line);
        line = '';
      }
    }
  };
  let total = 0;
  let carry = new Uint8Array(0);
  for (;;) {
    throwIfCancelled(token);
    const chunk = await pull();
    if (chunk === null) break;
    if (chunk.length === 0) continue;
    if (total + chunk.length > cap) throw new Error(CHUNK_STREAM_TOO_LARGE);
    total += chunk.length;
    let data = chunk;
    if (carry.length > 0) {
      const merged = new Uint8Array(carry.length + chunk.length);
      merged.set(carry, 0);
      merged.set(chunk, carry.length);
      data = merged;
    }
    const usable = data.length - (data.length % 3);
    if (usable > 0) pushTriples(data, usable);
    carry = data.slice(usable);
  }
  if (carry.length === 1) {
    const a = carry[0] ?? 0;
    pushText(`${BASE64_ALPHABET[a >> 2] ?? ''}${BASE64_ALPHABET[(a & 3) << 4] ?? ''}==`);
  } else if (carry.length === 2) {
    const a = carry[0] ?? 0;
    const b = carry[1] ?? 0;
    pushText(
      `${BASE64_ALPHABET[a >> 2] ?? ''}${BASE64_ALPHABET[((a & 3) << 4) | (b >> 4)] ?? ''}${
        BASE64_ALPHABET[(b & 15) << 2] ?? ''
      }=`,
    );
  }
  if (line) parts.push(line);
  return parts.join('');
}

/** Concatenate chunks into one array (the legacy whole-buffer paths). */
export function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * A pull source over an in-memory byte array, handing out views of at
 * most `chunkSize` bytes so feeding a streaming writer never copies.
 */
export function pullFromBytes(bytes: Uint8Array, chunkSize: number = STREAM_CHUNK_BYTES): ChunkPull {
  const size = Math.max(1, Math.trunc(chunkSize) || STREAM_CHUNK_BYTES);
  let offset = 0;
  return async () => {
    if (offset >= bytes.length) return null;
    const end = Math.min(bytes.length, offset + size);
    const chunk = bytes.subarray(offset, end);
    offset = end;
    return chunk;
  };
}
