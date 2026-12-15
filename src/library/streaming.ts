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
