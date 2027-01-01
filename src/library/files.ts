/**
 * On-device file storage (expo-file-system).
 *
 * Layout under the library root:
 *   <root>/library/<storedName>   active files
 *   <root>/trash/<storedName>     trashed files (restorable)
 *
 * The root defaults to the app's document directory (darspack/) and can
 * be moved to a user-picked folder (see migrateLibrary). Imports copy
 * the picked/shared file into the library; the original is never
 * touched. Opening a file hands it to the platform viewer.
 */
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { LibraryFile } from '../core/types';
import {
  createBoundedInflater,
  decodeUtf8Lenient,
  findZipEocd,
  OFFICE_PART_SAMPLE_BYTES,
  officeTextFromEntries,
  officeWantedParts,
  parseZipCentralDirectory,
  pdfSampleText,
  zipEntryDataOffset,
  type ZipEntryInfo,
} from './contentText';
import {
  MAX_FILE_NAME_BYTES,
  exportFileName,
  extensionOf,
  mimeTypeOf,
  originalNameOfRecord,
  pickedFileName,
  truncateToUtf8Bytes,
  uniqueBackupFileName,
  uniqueExportName,
  utf8ByteLength,
} from './filenames';
import { BACKUP_CANCELLED, MAX_BACKUP_BYTES, MAX_BACKUP_TOTAL_BYTES, writeBackupZip } from './backup';
import {
  acquireLibraryOperation,
  activeLibraryOperationKind,
  activeLibraryOperationToken,
  releaseLibraryOperation,
  type LibraryOperationHandle,
} from './libraryOperationLock';
import type { BackupEntrySource, BackupRangeReader, OpenBackup } from './backup';
import type { Catalog } from './catalog';
import type { TaskStore } from '../planner/tasks';
import { encodeChunkPullBase64, isChunkStreamTooLarge, pullFromAsyncIterable, STREAM_CHUNK_BYTES } from './streaming';
import type { ChunkPull } from './streaming';

/** Folder-import caps: count, depth, per-file size, and summed size. */
export const MAX_FOLDER_FILES = 500;
export const MAX_FOLDER_DEPTH = 4;
/** Largest directory list scans inspected while collecting folder files. */
export const MAX_FOLDER_ENTRIES = 20000;
/** Largest number of directories visited while collecting folder files. */
export const MAX_FOLDER_DIRECTORIES = 1000;

/** Largest stored file read whole into memory (backup/re-export paths). */
export const MAX_STORED_BYTES = 512 * 1024 * 1024;
/** Per-file cap for folder imports (the stored-file cap above). */
export const MAX_FOLDER_FILE_BYTES = MAX_STORED_BYTES;
/** Summed cap for folder imports, matching the backup total cap. */
export const MAX_FOLDER_TOTAL_BYTES = MAX_BACKUP_TOTAL_BYTES;

const STORED_TOO_LARGE_MESSAGE = 'فایل ذخیره‌شده بزرگ‌تر از حد مجاز است.';
const STORED_SIZE_CHANGED_MESSAGE = 'اندازهٔ فایل ذخیره‌شده تغییر کرد.';
const TRANSFER_INCOMPLETE_MESSAGE = 'انتقال فایل کامل نرسید.';

let libraryRootUri: string | null = null;
let migratingLibrary = false;
let activeLibraryFileOperations = 0;

/** Whether a library migration is currently running in this module. */
export function isMigratingLibrary(): boolean {
  return migratingLibrary;
}

/**
 * Counted gate for long file operations in this module. While any
 * operation is active (or a migration is running), the orphan sweep
 * deletes nothing and a migration refuses to start, so in-flight
 * partial files are never swept and a root switch never races a copy.
 */
export function isLibraryFileOperationActive(): boolean {
  return migratingLibrary || activeLibraryFileOperations > 0;
}

/**
 * Begin a long file operation. Returns false when a migration is
 * running; concurrent operations are counted, not refused.
 */
export function beginLibraryFileOperation(): boolean {
  if (migratingLibrary) return false;
  activeLibraryFileOperations += 1;
  return true;
}

/** End one operation begun with `beginLibraryFileOperation`. */
export function endLibraryFileOperation(): void {
  if (activeLibraryFileOperations > 0) activeLibraryFileOperations -= 1;
}

function beginLibraryFileOperationOrThrow(): void {
  if (!beginLibraryFileOperation()) {
    throw new Error('انتقال کتابخانه در حال انجام است.');
  }
}

function saneMaxBytes(maxBytes: number): number {
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new Error(STORED_TOO_LARGE_MESSAGE);
  }
  return Math.trunc(maxBytes);
}

function saneExpectedBytes(expectedBytes: number | undefined): number | undefined {
  if (expectedBytes === undefined) return undefined;
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) {
    throw new Error(TRANSFER_INCOMPLETE_MESSAGE);
  }
  return expectedBytes;
}

/** Backup-stream cancellation surfaces as the import cancellation marker. */
function normalizeCancelError(e: unknown): unknown {
  return e instanceof Error && e.message === BACKUP_CANCELLED ? new Error(IMPORT_CANCELLED) : e;
}

/** SAF folder URI of the current library root, or null for the internal default. */
export function getLibraryRootUri(): string | null {
  return libraryRootUri;
}

export function setLibraryRoot(uri: string | null): void {
  libraryRootUri = uri;
}

interface LibraryDirs {
  library: Directory;
  trash: Directory;
}

function dirsFor(rootUri: string | null): LibraryDirs {
  const root = rootUri ? new Directory(rootUri) : new Directory(Paths.document, 'darspack');
  return {
    library: new Directory(root, 'library'),
    trash: new Directory(root, 'trash'),
  };
}

export function libraryDir(): Directory {
  return dirsFor(libraryRootUri).library;
}

export function trashDir(): Directory {
  return dirsFor(libraryRootUri).trash;
}

export function ensureDirs(): void {
  // `intermediates` matters: without it, creating darspack/library fails
  // while the darspack parent does not exist yet — and no destination
  // folder means every import copy fails. `idempotent` makes repeat
  // calls safe instead of relying on swallowed errors.
  for (const dir of [libraryDir(), trashDir()]) {
    dir.create({ intermediates: true, idempotent: true });
  }
}

function storedNameOf(file: LibraryFile): string {
  return file.storedName ?? `${file.id}-file`;
}

function fileForRecord(file: LibraryFile, rootUri: string | null): File {
  const dirs = dirsFor(rootUri);
  return new File(file.deletedAt ? dirs.trash : dirs.library, storedNameOf(file));
}

function recordFile(file: LibraryFile): File {
  return fileForRecord(file, libraryRootUri);
}

function eraseQuiet(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Best-effort cleanup.
  }
}

/** Whether the stored copy of a record is present right now. */
export function recordExists(file: LibraryFile): boolean {
  try {
    ensureDirs();
    return recordFile(file).exists;
  } catch {
    return false;
  }
}

/** Cooperative cancellation token for long copy operations. */
export interface CancelToken {
  cancelled: boolean;
}

/** Error message used to signal a user-cancelled copy (never shown). */
export const IMPORT_CANCELLED = 'darspack.importcancelled';

function isImportCancelled(e: unknown): boolean {
  return e instanceof Error && e.message === IMPORT_CANCELLED;
}

/**
 * Race a promise against a cancel token. Native operations (copy,
 * digest) cannot be interrupted once started; this lets the caller
 * stop waiting immediately on cancel while the native work finishes
 * in the background, with `cleanup` run once it settles.
 */
export async function raceWithCancellation<T>(
  promise: Promise<T>,
  token: CancelToken,
  cleanup?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setInterval(() => {
          if (token.cancelled) {
            if (cleanup) promise.then(cleanup, cleanup);
            reject(new Error(IMPORT_CANCELLED));
          }
        }, 100);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearInterval(timer);
  }
}

/**
 * Stream a source file onto an already-created destination in chunks,
 * so large files are never held in memory whole. Checks the cancel
 * token between chunks; the caller decides what happens to a partial
 * destination.
 */
async function copyOntoExistingFile(
  source: File,
  dest: File,
  token?: CancelToken,
  maxBytes?: number,
): Promise<number> {
  const sourceHandle = source.open(FileMode.ReadOnly);
  const destHandle = dest.open(FileMode.WriteOnly);
  let aborted = false;
  let written = 0;
  try {
    for (;;) {
      if (token?.cancelled) {
        aborted = true;
        break;
      }
      const chunk = await sourceHandle.readBytes(1024 * 1024);
      if (chunk.length === 0) break;
      // Counted cap: an oversized stream is refused before the chunk
      // that crosses the cap reaches the destination.
      if (maxBytes !== undefined && written + chunk.length > maxBytes) {
        throw new Error(STORED_TOO_LARGE_MESSAGE);
      }
      await destHandle.writeBytes(chunk);
      written += chunk.length;
    }
  } finally {
    try {
      sourceHandle.close();
    } catch {
      // Closing is best-effort; the copy result is already decided.
    }
    try {
      destHandle.close();
    } catch {
      // Closing is best-effort; the copy result is already decided.
    }
  }
  if (aborted) {
    throw new Error(IMPORT_CANCELLED);
  }
  return written;
}

/**
 * Stream-copy fallback for sources the native copy cannot handle
 * (some SAF content:// providers): writes a fresh destination and
 * removes it again when the copy fails or is cancelled, so a partial
 * copy never survives as an orphan.
 */
async function streamCopy(
  source: File,
  dest: File,
  token?: CancelToken,
  maxBytes?: number,
): Promise<void> {
  if (dest.exists) dest.delete();
  dest.create();
  try {
    await copyOntoExistingFile(source, dest, token, maxBytes);
  } catch (e) {
    eraseQuiet(dest);
    throw e;
  }
}

interface CopyRobustOptions {
  /** Largest copy accepted, counted while streaming. */
  maxBytes?: number;
  /** Stream (counted) instead of the native copy. */
  forceStream?: boolean;
}

async function copyFileRobust(
  source: File,
  dest: File,
  token?: CancelToken,
  opts?: CopyRobustOptions,
): Promise<void> {
  if (opts?.forceStream) {
    await streamCopy(source, dest, token, opts.maxBytes);
  } else {
    try {
      await source.copy(dest);
      if (token?.cancelled) {
        eraseQuiet(dest);
        throw new Error(IMPORT_CANCELLED);
      }
    } catch (e) {
      if (isImportCancelled(e)) throw e;
      // A streamed fallback must re-check cancellation itself, and
      // must never mask a refusal of an oversized native copy.
      if (e instanceof Error && e.message === STORED_TOO_LARGE_MESSAGE) throw e;
      await streamCopy(source, dest, token, opts?.maxBytes);
    }
  }
  if (!dest.exists) {
    throw new Error('کپی فایل در کتابخانه ذخیره نشد.');
  }
  if (opts?.maxBytes !== undefined && dest.size > opts.maxBytes) {
    throw new Error(STORED_TOO_LARGE_MESSAGE);
  }
}

/**
 * Copy a picked/shared source file into the library under
 * `storedName`. The copy lands in a partial sibling first and is
 * published by move, so an interrupted import never leaves a partial
 * file under the stored name (the orphan sweep removes the partial).
 */
export async function copyIntoLibrary(
  sourceUri: string,
  storedName: string,
  token?: CancelToken,
  opts?: { maxBytes?: number },
): Promise<File> {
  const cap = saneMaxBytes(opts?.maxBytes ?? MAX_STORED_BYTES);
  beginLibraryFileOperationOrThrow();
  try {
    ensureDirs();
    const source = new File(sourceUri);
    const sourceSize = source.size;
    // A declared size over the cap is refused before any byte is
    // copied. A size reported as 0 is unknown, not empty: the copy
    // then streams with the cap counted chunk by chunk.
    if (Number.isFinite(sourceSize) && sourceSize > cap) {
      throw new Error(STORED_TOO_LARGE_MESSAGE);
    }
    const tmp = new File(libraryDir(), partialNameFor(storedName));
    const dest = new File(libraryDir(), storedName);
    try {
      eraseQuiet(tmp);
      await copyFileRobust(source, tmp, token, {
        maxBytes: cap,
        forceStream: !(sourceSize > 0),
      });
      if (!tmp.exists) {
        throw new Error('کپی فایل در کتابخانه ذخیره نشد.');
      }
      if (tmp.size > cap) {
        throw new Error(STORED_TOO_LARGE_MESSAGE);
      }
      // The copy is published only when its size agrees with the
      // source size captured before copying began.
      if (sourceSize > 0 && tmp.size !== sourceSize) {
        throw new Error('کپی فایل در کتابخانه ذخیره نشد.');
      }
      await publishPartialFile(tmp, dest, libraryDir());
    } catch (e) {
      // A failed copy must not leave a partial stored file behind.
      eraseQuiet(tmp);
      throw e;
    }
    return dest;
  } finally {
    endLibraryFileOperation();
  }
}

// --- chunked file streaming ---------------------------------------------------

/** Chunk size for streaming file reads/writes (1 MiB). */
export const FILE_CHUNK_BYTES = STREAM_CHUNK_BYTES;

interface OpenFileHandle {
  offset: number;
  readBytes(length: number): Promise<Uint8Array>;
  writeBytes(data: Uint8Array): Promise<void>;
  close(): void;
}

/**
 * A pull source over a file's contents: bounded reads, the handle is
 * closed at end of input (and on cancel/error), and the token is
 * checked between chunks.
 */
export function chunkPullForFile(file: File, token?: CancelToken): ChunkPull {
  let handle: OpenFileHandle | null = null;
  let finished = false;
  const closeHandle = (): void => {
    if (handle) {
      try {
        handle.close();
      } catch {
        // Closing is best-effort; the result is already decided.
      }
      handle = null;
    }
  };
  return async () => {
    if (finished) return null;
    if (token?.cancelled) {
      finished = true;
      closeHandle();
      throw new Error(IMPORT_CANCELLED);
    }
    if (!handle) handle = file.open(FileMode.ReadOnly) as OpenFileHandle;
    let chunk: Uint8Array;
    try {
      chunk = await handle.readBytes(FILE_CHUNK_BYTES);
    } catch (e) {
      finished = true;
      closeHandle();
      throw e;
    }
    if (chunk.length === 0) {
      finished = true;
      closeHandle();
      return null;
    }
    return chunk;
  };
}

/** Sink over a fresh file, published atomically by `finish()`. */
export interface ChunkFileWriter {
  write(chunk: Uint8Array): Promise<void>;
  finish(): Promise<File>;
  abort(): Promise<void>;
}

const PARTIAL_SUFFIX = '.darspack-partial';
/** Suffix for set-aside destination copies during a replace; never swept. */
export const PARTIAL_BACKUP_MARKER = '.darspack-replaced';
let backupNameCounter = 0;
let partialCounter = 0;

/**
 * Unique in-progress name next to the destination (same folder, so
 * the publish move stays local). The base is shortened when needed
 * so the whole sibling name stays within the file name limit even
 * for a longest-possible destination name; stamp and counter keep
 * every partial name unique.
 */
function partialNameFor(name: string): string {
  partialCounter += 1;
  const suffix = `${PARTIAL_SUFFIX}-${Date.now().toString(36)}-${partialCounter}`;
  const room = Math.max(0, MAX_FILE_NAME_BYTES - utf8ByteLength(suffix));
  return `${truncateToUtf8Bytes(name, room)}${suffix}`;
}

function replaceBackupNameFor(name: string): string {
  backupNameCounter += 1;
  const suffix = `${PARTIAL_BACKUP_MARKER}-${Date.now().toString(36)}-${backupNameCounter}`;
  const room = Math.max(0, MAX_FILE_NAME_BYTES - utf8ByteLength(suffix));
  return `${truncateToUtf8Bytes(name, room)}${suffix}`;
}

/**
 * Move `source` onto `dest` without deleting `dest` first: try a
 * direct move (overwriting where supported), and otherwise set
 * `dest` aside under a non-swept backup name, move `source` in, and
 * restore the set-aside copy if the second move fails.
 */
async function moveReplacingSafely(source: File, dest: File, dir: Directory): Promise<void> {
  if (source.uri === dest.uri) return;
  try {
    await source.move(dest);
    return;
  } catch (directError) {
    if (!dest.exists) throw directError;
  }
  let backup: File | null = null;
  for (let attempt = 0; attempt < 100 && !backup; attempt += 1) {
    const candidate = new File(dir, replaceBackupNameFor(dest.name));
    if (!candidate.exists) backup = candidate;
  }
  if (!backup) throw new Error('could not allocate a backup name for replacement');
  await dest.move(backup);
  try {
    await source.move(dest);
  } catch (secondError) {
    try {
      await backup.move(dest);
    } catch {
      // The previous copy stays under its non-swept backup name.
    }
    throw secondError;
  }
  eraseQuiet(backup);
}

/**
 * Publish a finished partial file over its destination. The move is
 * tried first (overwrite semantics); when the platform refuses to
 * move onto an existing destination, the old destination is set
 * aside under a unique sibling name, the partial is moved in, and
 * the set-aside copy is removed — restoring it when the second move
 * fails, so a failed publish never loses the previous destination.
 */
async function publishPartialFile(tmp: File, dest: File, dir: Directory): Promise<void> {
  try {
    await tmp.move(dest);
    return;
  } catch (directError) {
    if (!dest.exists) {
      eraseQuiet(tmp);
      throw directError;
    }
    let backup: File | null = null;
    for (let attempt = 0; attempt < 100 && !backup; attempt += 1) {
      const candidate = new File(dir, replaceBackupNameFor(dest.name));
      if (!candidate.exists) backup = candidate;
    }
    if (!backup) {
      eraseQuiet(tmp);
      throw directError;
    }
    try {
      await dest.move(backup);
    } catch {
      eraseQuiet(tmp);
      throw directError;
    }
    try {
      await tmp.move(dest);
    } catch (secondError) {
      try {
        await backup.move(dest);
      } catch {
        // The previous copy stays under its backup name rather than
        // being deleted; the publish error is the one that matters.
        throw secondError;
      }
      eraseQuiet(tmp);
      throw secondError;
    }
    eraseQuiet(backup);
  }
}

interface TempWriterOptions {
  /** Exact byte count the finished file must hold before publishing. */
  expectedBytes?: number;
  dir: Directory;
  /** Called once when the writer settles (finish or abort). */
  onSettled?: () => void;
}

function writerOverTempFile(
  tmp: File,
  dest: File,
  token?: CancelToken,
  opts?: TempWriterOptions,
): ChunkFileWriter {
  const handle = tmp.open(FileMode.WriteOnly) as OpenFileHandle;
  let settled = false;
  let gateReleased = false;
  let writtenBytes = 0;
  const closeHandle = (): void => {
    try {
      handle.close();
    } catch {
      // Closing is best-effort; the result is already decided.
    }
  };
  const releaseGateOnce = (): void => {
    if (gateReleased) return;
    gateReleased = true;
    opts?.onSettled?.();
  };
  return {
    async write(chunk: Uint8Array): Promise<void> {
      if (settled) throw new Error('فایل بسته شده است.');
      if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
      // A declared size is enforced before the bytes are written at
      // all, so an oversized stream never reaches the partial file.
      if (opts?.expectedBytes !== undefined && writtenBytes + chunk.length > opts.expectedBytes) {
        throw new Error(TRANSFER_INCOMPLETE_MESSAGE);
      }
      // Normalize views: a slice of a larger buffer must not rely on
      // the native writer honoring byteOffset.
      const data =
        chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength
          ? chunk
          : chunk.slice();
      await handle.writeBytes(data);
      writtenBytes += data.length;
    },
    async finish(): Promise<File> {
      if (settled) throw new Error('فایل بسته شده است.');
      settled = true;
      try {
        closeHandle();
        // The destination is published only when what actually
        // arrived matches the declared size (when one was given)
        // and the bytes counted on the way in.
        if (opts?.expectedBytes !== undefined && writtenBytes !== opts.expectedBytes) {
          throw new Error(TRANSFER_INCOMPLETE_MESSAGE);
        }
        const onDisk = tmp.size;
        if (onDisk > 0 && onDisk !== writtenBytes) {
          throw new Error(TRANSFER_INCOMPLETE_MESSAGE);
        }
        if (opts?.dir) {
          await publishPartialFile(tmp, dest, opts.dir);
        } else {
          await tmp.move(dest);
        }
        return dest;
      } catch (e) {
        eraseQuiet(tmp);
        throw e;
      } finally {
        releaseGateOnce();
      }
    },
    async abort(): Promise<void> {
      if (settled) {
        releaseGateOnce();
        return;
      }
      settled = true;
      closeHandle();
      eraseQuiet(tmp);
      releaseGateOnce();
    },
  };
}

export interface StoredFileWriterOptions {
  /**
   * Exact byte count the finished file must hold. Enforced while
   * writing and again before publishing, so a file whose actual
   * size contradicts the declared size is never published.
   */
  expectedBytes?: number;
}

/**
 * Writer for a stored file: chunks land in a partial sibling file and
 * are published with a move on `finish()`, so a failed or cancelled
 * transfer never replaces the destination with partial bytes (and
 * `abort()` removes the partial file). Opening the writer holds the
 * file-operation gate until it settles, so the sweep never removes
 * its partial file underneath it.
 */
export async function openStoredFileWriter(
  storedName: string,
  toTrash: boolean,
  token?: CancelToken,
  opts?: StoredFileWriterOptions,
): Promise<ChunkFileWriter> {
  const expectedBytes = saneExpectedBytes(opts?.expectedBytes);
  beginLibraryFileOperationOrThrow();
  let tmp: File | undefined;
  try {
    ensureDirs();
    const dir = toTrash ? trashDir() : libraryDir();
    tmp = new File(dir, partialNameFor(storedName));
    eraseQuiet(tmp);
    tmp.create();
    return writerOverTempFile(tmp, new File(dir, storedName), token, {
      expectedBytes,
      dir,
      onSettled: endLibraryFileOperation,
    });
  } catch (e) {
    if (tmp) eraseQuiet(tmp);
    endLibraryFileOperation();
    throw e;
  }
}

/**
 * Writer for a file in a user-picked folder (a SAF `content://` tree
 * on Android): same partial-then-publish contract as the stored
 * writer, replacing any existing destination only on `finish()`.
 */
export async function openDirectoryFileWriter(
  dirUri: string,
  name: string,
  mimeType: string,
  token?: CancelToken,
  opts?: StoredFileWriterOptions,
): Promise<ChunkFileWriter> {
  const expectedBytes = saneExpectedBytes(opts?.expectedBytes);
  beginLibraryFileOperationOrThrow();
  let tmp: File | undefined;
  try {
    const dir = new Directory(dirUri);
    const tmpName = partialNameFor(name);
    try {
      tmp = dir.createFile(tmpName, mimeType);
    } catch {
      tmp = new File(dir, tmpName);
      eraseQuiet(tmp);
      tmp.create();
    }
    return writerOverTempFile(tmp, new File(dir, name), token, {
      expectedBytes,
      dir,
      onSettled: endLibraryFileOperation,
    });
  } catch (e) {
    if (tmp) eraseQuiet(tmp);
    endLibraryFileOperation();
    throw e;
  }
}

/**
 * Move the whole library to a new root (a user-picked folder URI, or
 * null for the internal default). Only one migration runs at a time,
 * and it refuses to start while any file operation is active.
 * Every destination is checked before anything is copied, each copy
 * is verified by size and hash, and `persistNewRoot` (when given) is
 * awaited before the in-memory root switches. On any failure only
 * the copies created by this run are removed and the old root stays
 * active; old copies are deleted last, after the switch.
 */
export async function migrateLibrary(
  records: readonly LibraryFile[],
  newRootUri: string | null,
  opts?: { persistNewRoot?: () => Promise<void> | void; token?: CancelToken },
): Promise<void> {
  // Operation registry: a migration never starts over another
  // running library operation (including in the gaps between the
  // other operation's files), and takes the registry itself when
  // the caller has not already done so for this migration.
  const activeKind = activeLibraryOperationKind();
  let ownHandle: LibraryOperationHandle | null = null;
  if (activeKind === null) {
    ownHandle = acquireLibraryOperation('migration');
  } else if (activeKind !== 'migration' && activeKind !== 'ai') {
    // An assistant run already holds the registry exclusively, so
    // its moveLibrary tool may migrate under that hold; every other
    // running operation refuses the migration outright.
    throw new Error('انتقال کتابخانه در حال انجام است.');
  }
  const registryToken = ownHandle?.token ?? activeLibraryOperationToken();
  const throwIfCancelled = (): void => {
    if (opts?.token?.cancelled || registryToken?.cancelled) {
      throw new Error(IMPORT_CANCELLED);
    }
  };
  try {
    if (migratingLibrary || activeLibraryFileOperations > 0) {
      throw new Error('انتقال کتابخانه در حال انجام است.');
    }
    if (!beginLibraryFileOperation()) {
      throw new Error('انتقال کتابخانه در حال انجام است.');
    }
    migratingLibrary = true;
    const created: File[] = [];
    const cleanupCreated = (): void => {
      for (const dst of created) eraseQuiet(dst);
    };
    try {
      if (newRootUri === libraryRootUri) return;
      throwIfCancelled();
      const oldRootUri = libraryRootUri;
      const target = dirsFor(newRootUri);
      target.library.create({ intermediates: true, idempotent: true });
      target.trash.create({ intermediates: true, idempotent: true });

      // Pre-flight: plan the copies, then refuse when any destination
      // already exists — nothing is copied or deleted in that case.
      const planned: Array<{ record: LibraryFile; src: File; dst: File }> = [];
      const plannedIds = new Set<number>();
      for (const record of records) {
        const src = fileForRecord(record, oldRootUri);
        if (!src.exists) continue;
        planned.push({ record, src, dst: fileForRecord(record, newRootUri) });
        plannedIds.add(record.id);
      }
      for (const { dst } of planned) {
        if (dst.exists) {
          throw new Error('فایل مقصد از قبل وجود دارد؛ انتقال انجام نشد.');
        }
      }

      try {
        for (const { src, dst } of planned) {
          throwIfCancelled();
          created.push(dst);
          await copyFileRobust(src, dst, opts?.token);
          throwIfCancelled();
          const srcHash = await hashOf(src);
          const dstHash = await hashOf(dst);
          if (!dst.exists || dst.size !== src.size || !srcHash || !dstHash || srcHash !== dstHash) {
            throw new Error('بررسی فایل‌های منتقل‌شده ناموفق بود؛ انتقال انجام نشد.');
          }
        }
        // Last cancellation point and final re-check, immediately
        // before the new root is persisted: a record whose file
        // appeared in the old root while copying was not part of
        // the verified set, so the switch would strand it there.
        throwIfCancelled();
        for (const record of records) {
          if (plannedIds.has(record.id)) continue;
          if (fileForRecord(record, oldRootUri).exists) {
            throw new Error('فهرست فایل‌ها هنگام انتقال تغییر کرد؛ انتقال انجام نشد.');
          }
        }
        await opts?.persistNewRoot?.();
      } catch (e) {
        cleanupCreated();
        throw e;
      }
      // The new root is persisted, so the switch is committed from
      // here: deleting the just-created copies would strand the
      // settings on a root whose files were removed.
      libraryRootUri = newRootUri;
      for (const { src } of planned) eraseQuiet(src);
      // Preserve anything left in the old root (unreferenced files,
      // partials, set-aside backups and old holding items) by moving
      // it into the new root's holding folder instead of stranding
      // it on an unreachable root or deleting it. Best-effort after
      // commit: the switch itself must never roll back here.
      try {
        const targetHolding = holdingDirFor(newRootUri);
        for (const oldDir of [dirsFor(oldRootUri).library, dirsFor(oldRootUri).trash, holdingDirFor(oldRootUri)]) {
          if (oldDir.uri === targetHolding.uri) continue;
          let leftovers: Array<File | Directory>;
          try {
            leftovers = oldDir.list();
          } catch {
            continue;
          }
          for (const leftover of leftovers) {
            if (leftover instanceof File) await moveIntoHolding(leftover, targetHolding);
          }
        }
      } catch {
        // Leftovers stay in the old root rather than failing a committed move.
      }
    } finally {
      migratingLibrary = false;
      endLibraryFileOperation();
    }
  } finally {
    releaseLibraryOperation(ownHandle);
  }
}

/** SHA-256 hex of a stored file, or null when it cannot be read. */
export async function hashOf(file: File): Promise<string | null> {
  try {
    return await file.digest('SHA-256');
  } catch {
    return null;
  }
}

/**
 * Move a record's stored file to trash (toTrash) or back to the
 * library, under the file-operation gate. A copy already in the
 * target folder is a success with nothing to move; when copies sit
 * in both folders, the target-side copy is the stale duplicate and
 * is removed first so the move never lands on itself or an
 * existing destination.
 */
export async function moveRecordFile(file: LibraryFile, toTrash: boolean): Promise<void> {
  beginLibraryFileOperationOrThrow();
  try {
    ensureDirs();
    // The source folder is derived from the requested direction, not
    // from the record's current `deletedAt`: callers commit the new
    // state before moving the file, so using `deletedAt` would resolve
    // source and destination to the same folder and delete the only
    // copy before the move.
    const sourceDir = toTrash ? libraryDir() : trashDir();
    const targetDir = toTrash ? trashDir() : libraryDir();
    const name = storedNameOf(file);
    const source = new File(sourceDir, name);
    if (!source.exists) return;
    const dest = new File(targetDir, name);
    if (source.uri === dest.uri) return;
    await moveReplacingSafely(source, dest, targetDir);
  } finally {
    endLibraryFileOperation();
  }
}

/**
 * Reconcile each record with the file on disk: present in the folder
 * matching its state (active/trashed) means available; present only
 * in the opposite folder is moved across and counts as available;
 * absent counts as unavailable. A per-record failure never throws —
 * availability then falls back to the expected-folder check.
 */
export async function reconcileLibraryFiles(
  records: readonly LibraryFile[],
): Promise<LibraryFile[]> {
  const results: LibraryFile[] = [];
  for (const record of records) {
    let expectedFile: File | null = null;
    try {
      const dirs = dirsFor(libraryRootUri);
      const expectedDir = record.deletedAt ? dirs.trash : dirs.library;
      const oppositeDir = record.deletedAt ? dirs.library : dirs.trash;
      expectedFile = new File(expectedDir, storedNameOf(record));
      const oppositeFile = new File(oppositeDir, storedNameOf(record));
      const expectedExists = expectedFile.exists;
      const oppositeExists = oppositeFile.exists;
      if (expectedExists && oppositeExists) {
        // Both folders hold a copy: only a hash-verified identical
        // duplicate is deleted. A differing or unhashable copy is
        // moved into the holding folder (never deleted) so unique
        // bytes cannot be lost by folder reconciliation.
        const expectedHash = await hashOf(expectedFile);
        const oppositeHash = await hashOf(oppositeFile);
        if (expectedHash && oppositeHash && expectedHash === oppositeHash) {
          eraseQuiet(oppositeFile);
        } else {
          await moveIntoHolding(oppositeFile, holdingDir());
        }
        results.push({ ...record, available: true });
        continue;
      }
      if (expectedExists) {
        results.push({ ...record, available: true });
        continue;
      }
      if (oppositeExists) {
        // Moving across folders is a file operation: never during
        // a migration, which owns both roots while it runs.
        if (!beginLibraryFileOperation()) {
          results.push({ ...record, available: false });
          continue;
        }
        try {
          ensureDirs();
          await oppositeFile.move(expectedFile);
        } finally {
          endLibraryFileOperation();
        }
        results.push({ ...record, available: true });
        continue;
      }
      results.push({ ...record, available: false });
    } catch {
      let available = false;
      if (expectedFile) {
        try {
          available = expectedFile.exists;
        } catch {
          available = false;
        }
      }
      results.push({ ...record, available });
    }
  }
  return results;
}

/**
 * Permanently delete a record's stored file from both folders, so
 * an opposite-folder copy cannot survive an erase. Missing files
 * are fine; a failed delete throws after both folders were tried.
 */
export function eraseRecordFile(file: LibraryFile): void {
  beginLibraryFileOperationOrThrow();
  try {
    const dirs = dirsFor(libraryRootUri);
    const storedName = storedNameOf(file);
    let firstError: unknown = null;
    for (const dir of [recordFile(file), new File(file.deletedAt ? dirs.library : dirs.trash, storedName)]) {
      try {
        if (dir.exists) dir.delete();
      } catch (e) {
        firstError ??= e;
      }
    }
    if (firstError) throw firstError;
  } finally {
    endLibraryFileOperation();
  }
}

/** Best-effort removal of one stored copy by name; true when a file was removed. */
export function removeStoredCopy(storedName: string, toTrash: boolean): boolean {
  try {
    const target = new File(toTrash ? trashDir() : libraryDir(), storedName);
    if (!target.exists) return false;
    target.delete();
    return true;
  } catch {
    return false;
  }
}

export interface OrphanSweepReport {
  /** Stored names removed (unreferenced files in library/trash). */
  removed: string[];
  /** Names whose removal failed (or a folder that could not be listed). */
  failed: string[];
  /** Referenced files found in place. */
  kept: number;
}

/**
 * Remove unreferenced files from the library and trash folders:
 * partial copies left by killed transfers, stored files whose record
 * is gone, and stale in-progress (`.darspack-partial-*`) files. Only
 * plain files directly inside the two library folders are touched —
 * subfolders and anything outside are never entered, and a name any
 * record references (active or trashed) is always kept.
 *
 * While a file operation (or a migration) is active in this module
 * the sweep is a no-op that removes nothing: an in-flight writer's
 * partial file is unreferenced by definition and must never be
 * deleted underneath it. Per-file failures are reported in
 * `failed`, never thrown, so startup cleanup cannot mask the error
 * that prompted it.
 */
export async function sweepOrphanedStoredFiles(
  records: readonly LibraryFile[],
  token?: CancelToken,
): Promise<OrphanSweepReport> {
  if (isLibraryFileOperationActive()) {
    return { removed: [], failed: [], kept: 0 };
  }
  const referenced = new Set<string>();
  for (const record of records) referenced.add(storedNameOf(record));
  const removed: string[] = [];
  const failed: string[] = [];
  let kept = 0;
  try {
    ensureDirs();
  } catch {
    // The per-folder listing below reports the failure instead.
  }
  for (const dir of [libraryDir(), trashDir()]) {
    if (isLibraryFileOperationActive()) return { removed, failed, kept };
    let items: Array<File | Directory>;
    try {
      items = dir.list();
    } catch {
      failed.push(dir.name);
      continue;
    }
    for (const item of items) {
      if (isLibraryFileOperationActive() || token?.cancelled) return { removed, failed, kept };
      if (!(item instanceof File)) continue;
      if (item.name.includes(PARTIAL_BACKUP_MARKER)) continue;
      if (referenced.has(item.name)) {
        kept += 1;
        continue;
      }
      try {
        item.delete();
        removed.push(item.name);
      } catch {
        failed.push(item.name);
      }
    }
  }
  return { removed, failed, kept };
}

function holdingDir(): Directory {
  return holdingDirFor(libraryRootUri);
}

function holdingDirFor(rootUri: string | null): Directory {
  return rootUri
    ? new Directory(new Directory(rootUri), 'holding')
    : new Directory(Paths.document, 'darspack', 'holding');
}

/**
 * Move a file into a holding directory under a free name without
 * ever deleting either the source on failure or an existing file at
 * the destination. Best-effort: returns false when the move fails.
 */
async function moveIntoHolding(file: File, targetDir: Directory): Promise<boolean> {
  try {
    targetDir.create({ intermediates: true, idempotent: true });
    let dest = new File(targetDir, file.name);
    for (let n = 1; dest.exists && n < 1000; n += 1) {
      dest = new File(targetDir, `${file.name}.held-${n}`);
    }
    if (dest.exists) return false;
    await file.move(dest);
    return true;
  } catch {
    return false;
  }
}

/**
 * Names of the plain files currently in the library and trash
 * folders, or null when either folder cannot be listed. Callers
 * deciding whether a catalog load can be trusted treat null as
 * "unknown contents", never as an empty folder.
 */
export function listStoredEntryNames(): string[] | null {
  const names: string[] = [];
  for (const dir of [libraryDir(), trashDir()]) {
    try {
      for (const item of dir.list()) {
        if (item instanceof File) names.push(item.name);
      }
    } catch {
      return null;
    }
  }
  return names;
}

export interface QuarantineReport {
  /** Unreferenced file names moved into the holding folder. */
  moved: string[];
  /** Names that could not be moved. */
  failed: string[];
}

/**
 * Move every stored file no record references out of the library
 * and trash folders into a sibling holding folder, so a later
 * orphan sweep cannot delete files whose catalog history is
 * uncertain. Referenced files and subfolders are untouched; a
 * name already present in the holding folder is kept there and
 * the stored copy is reported as failed rather than overwritten.
 */
export async function quarantineOrphanedStoredFiles(
  records: readonly LibraryFile[],
  opts?: { isBusy?: () => boolean },
): Promise<QuarantineReport> {
  const moved: string[] = [];
  const failed: string[] = [];
  if (!beginLibraryFileOperation()) return { moved, failed: ['migration-in-progress'] };
  try {
    const referenced = new Set<string>();
    for (const record of records) referenced.add(storedNameOf(record));
    const targetDir = holdingDir();
    try {
      targetDir.create({ intermediates: true, idempotent: true });
    } catch {
      return { moved, failed: ['holding'] };
    }
    for (const dir of [libraryDir(), trashDir()]) {
      let items: Array<File | Directory>;
      try {
        items = dir.list();
      } catch {
        failed.push(dir.name);
        continue;
      }
      for (const item of items) {
        if (!(item instanceof File) || referenced.has(item.name)) continue;
        // Re-check caller activity before every yielded move so an
        // import or file operation that started mid-quarantine stops
        // the pass immediately instead of having its files moved.
        if (opts?.isBusy?.()) {
          failed.push(item.name);
          return { moved, failed };
        }
        const dest = new File(targetDir, item.name);
        try {
          if (dest.exists) {
            failed.push(item.name);
            continue;
          }
          await item.move(dest);
          moved.push(item.name);
        } catch {
          failed.push(item.name);
        }
      }
    }
    return { moved, failed };
  } finally {
    endLibraryFileOperation();
  }
}

/** The stored File for a record (current library root). */
export function storedFileFor(record: LibraryFile): File {
  return recordFile(record);
}

/**
 * Read a record's stored bytes whole (backup); null when missing.
 * A stored file larger than MAX_STORED_BYTES throws instead of
 * being silently truncated or skipped.
 */
export async function readStoredBytes(record: LibraryFile): Promise<Uint8Array | null> {
  return readStoredBytesBounded(record, MAX_STORED_BYTES);
}

/**
 * Read a record's stored bytes whole, bounded by the actual on-disk
 * size: the size checked here comes from the file itself, never from
 * the record, and a file over `maxBytes` (or one whose size changed
 * under the read) throws instead of being truncated or trusted.
 * Null when the copy is missing.
 */
export async function readStoredBytesBounded(
  record: LibraryFile,
  maxBytes: number,
  token?: CancelToken,
): Promise<Uint8Array | null> {
  const cap = saneMaxBytes(maxBytes);
  const target = recordFile(record);
  if (!target.exists) return null;
  const actual = target.size;
  if (Number.isFinite(actual) && actual > cap) {
    throw new Error(STORED_TOO_LARGE_MESSAGE);
  }
  let bytes: Uint8Array;
  if (actual > 0) {
    bytes = await readFileBytes(target, cap, token);
    if (bytes.length !== actual) throw new Error(STORED_SIZE_CHANGED_MESSAGE);
  } else {
    // Size unknown (reported as 0): read one byte past the cap so an
    // oversized file is detected instead of silently truncated.
    bytes = await readFileBytes(target, cap + 1, token);
    if (bytes.length > cap) throw new Error(STORED_TOO_LARGE_MESSAGE);
  }
  return bytes;
}

/**
 * Read a record's stored file as base64 text, streamed chunk by
 * chunk and bounded by the actual on-disk size (never the record's
 * cached size). Null when the copy is missing; a file over
 * `maxBytes` throws before its bytes are encoded.
 */
export async function readStoredFileBase64(
  record: LibraryFile,
  maxBytes: number,
  token?: CancelToken,
): Promise<string | null> {
  const cap = saneMaxBytes(maxBytes);
  const target = recordFile(record);
  if (!target.exists) return null;
  const actual = target.size;
  if (Number.isFinite(actual) && actual > cap) {
    throw new Error(STORED_TOO_LARGE_MESSAGE);
  }
  const pull = chunkPullForFile(target, token);
  let streamed = 0;
  const countingPull: ChunkPull = async () => {
    const chunk = await pull();
    if (chunk) streamed += chunk.length;
    return chunk;
  };
  let encoded: string;
  try {
    encoded = await encodeChunkPullBase64(countingPull, cap, token);
  } catch (e) {
    if (isChunkStreamTooLarge(e)) throw new Error(STORED_TOO_LARGE_MESSAGE);
    throw e;
  }
  if (actual > 0 && streamed !== actual) throw new Error(STORED_SIZE_CHANGED_MESSAGE);
  return encoded;
}

/**
 * Write bytes as a stored file (backup restore), returning the File.
 * Bytes land in a partial sibling first and are published by move, so
 * a failed write leaves neither a partial destination nor a temp file.
 */
export async function writeStoredFile(
  storedName: string,
  toTrash: boolean,
  bytes: Uint8Array,
  token?: CancelToken,
): Promise<File> {
  beginLibraryFileOperationOrThrow();
  try {
    const writer = await openStoredFileWriter(storedName, toTrash, token, {
      expectedBytes: bytes.length,
    });
    try {
      for (let offset = 0; offset < bytes.length; offset += FILE_CHUNK_BYTES) {
        if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
        await writer.write(bytes.subarray(offset, Math.min(bytes.length, offset + FILE_CHUNK_BYTES)));
      }
      return await writer.finish();
    } catch (e) {
      await writer.abort();
      throw e;
    }
  } finally {
    endLibraryFileOperation();
  }
}

/**
 * Stream chunks into a stored file (sync download, backup restore):
 * the destination is published only once the source is exhausted, the
 * optional expected size matches what actually arrived, and any
 * failure/cancel removes the partial file.
 */
export async function writeStoredFileFromSource(
  storedName: string,
  toTrash: boolean,
  pull: ChunkPull,
  opts?: { token?: CancelToken; expectedBytes?: number },
): Promise<File> {
  // The declared size is validated before anything is written.
  const expectedBytes = saneExpectedBytes(opts?.expectedBytes);
  beginLibraryFileOperationOrThrow();
  try {
    const writer = await openStoredFileWriter(storedName, toTrash, opts?.token, { expectedBytes });
    try {
      let total = 0;
      for (;;) {
        if (opts?.token?.cancelled) throw new Error(IMPORT_CANCELLED);
        const chunk = await pull();
        if (chunk === null) break;
        if (chunk.length === 0) continue;
        if (expectedBytes !== undefined && total + chunk.length > expectedBytes) {
          throw new Error(TRANSFER_INCOMPLETE_MESSAGE);
        }
        total += chunk.length;
        await writer.write(chunk);
      }
      if (expectedBytes !== undefined && total !== expectedBytes) {
        throw new Error(TRANSFER_INCOMPLETE_MESSAGE);
      }
      return await writer.finish();
    } catch (e) {
      await writer.abort();
      throw normalizeCancelError(e);
    }
  } finally {
    endLibraryFileOperation();
  }
}

/**
 * Re-openable chunk source over a record's stored bytes for backup
 * export (every `open()` starts a fresh read); null when the copy
 * is missing. A stored file larger than MAX_STORED_BYTES throws
 * instead of being silently truncated. The reported size is the
 * actual on-disk size, never the record's cached size.
 */
export async function openStoredFileChunks(
  record: LibraryFile,
  token?: CancelToken,
): Promise<BackupEntrySource | null> {
  const target = recordFile(record);
  if (!target.exists) return null;
  const declaredSize = target.size;
  if (declaredSize > MAX_STORED_BYTES) {
    throw new Error(STORED_TOO_LARGE_MESSAGE);
  }
  return {
    // A size reported as 0 is unknown, not empty: declaring 0 would
    // make the archive writer reject the streamed bytes as a size
    // change, so no size is declared in that case and the streamed
    // total below enforces the cap instead.
    size: declaredSize > 0 ? declaredSize : undefined,
    async *open(): AsyncIterable<Uint8Array> {
      const pull = chunkPullForFile(target, token);
      let streamed = 0;
      for (;;) {
        const chunk = await pull();
        if (chunk === null) return;
        streamed += chunk.length;
        if (streamed > MAX_STORED_BYTES) {
          throw new Error(STORED_TOO_LARGE_MESSAGE);
        }
        yield chunk;
      }
    },
  };
}

/**
 * A chunked upload source over a record's stored copy: the size is
 * the actual on-disk size and the pull streams the file in bounded
 * chunks, so callers never need the record's cached size or the
 * whole file in memory. Null when the copy is missing.
 */
export async function storedFileChunkSource(
  record: LibraryFile,
  token?: CancelToken,
): Promise<{ size: number; pull: ChunkPull } | null> {
  const source = await openStoredFileChunks(record, token);
  if (!source) return null;
  return {
    size: source.size ?? 0,
    pull: pullFromAsyncIterable(source.open(), token),
  };
}

/**
 * Random-access range reader over a File (a backup archive on disk).
 * One handle is reused for every read; reads are serialized through
 * a promise chain so concurrent callers cannot move each other's
 * offset. A failed read closes the handle and the next read reopens.
 */
function rangeReaderForSize(file: File, readerSize: number): BackupRangeReader {
  let handle: OpenFileHandle | null = null;
  let chain: Promise<void> = Promise.resolve();
  const doRead = async (offset: number, length: number): Promise<Uint8Array> => {
    if (length <= 0 || offset < 0 || offset >= readerSize) return new Uint8Array(0);
    const wanted = Math.min(length, readerSize - offset);
    if (!handle) handle = file.open(FileMode.ReadOnly) as OpenFileHandle;
    try {
      handle.offset = offset;
      const out = new Uint8Array(wanted);
      let total = 0;
      while (total < wanted) {
        const chunk = await handle.readBytes(Math.min(FILE_CHUNK_BYTES, wanted - total));
        if (chunk.length === 0) break;
        out.set(chunk, total);
        total += chunk.length;
      }
      return total === wanted ? out : out.slice(0, total);
    } catch (e) {
      try {
        handle?.close();
      } catch {
        // Closing is best-effort; the read result is already decided.
      }
      handle = null;
      throw e;
    }
  };
  return {
    size: readerSize,
    read(offset: number, length: number): Promise<Uint8Array> {
      const run = chain.then(() => doRead(offset, length));
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    close(): void {
      const closeHandle = (): void => {
        if (handle) {
          try {
            handle.close();
          } catch {
            // Closing is best-effort.
          }
          handle = null;
        }
      };
      chain = chain.then(closeHandle, closeHandle);
    },
  };
}

/**
 * Range reader trusting the file's declared size. Some providers
 * report a size of 0 for a non-empty file; such a reader reports 0
 * and its reads come back empty. Prefer `openFileRangeReader` when
 * the declared size may be 0.
 */
export function fileRangeReader(file: File): BackupRangeReader {
  return rangeReaderForSize(file, file.size);
}

/**
 * Probe a file's true size by seeking: 1-byte reads binary-search
 * the end of file, so the contents are never loaded whole. Stops
 * one byte past the backup archive cap — a larger file reports
 * that sentinel size and is refused by the archive reader's own
 * cap check.
 */
async function probeFileSize(file: File): Promise<number> {
  const handle = file.open(FileMode.ReadOnly) as OpenFileHandle;
  const hasByteAt = async (offset: number): Promise<boolean> => {
    handle.offset = offset;
    const chunk = await handle.readBytes(1);
    return chunk.length > 0;
  };
  try {
    let present = 0; // bytes [0, present) are known to exist
    let emptyAt = 1; // offset `emptyAt` is the current empty bound candidate
    while (emptyAt <= MAX_BACKUP_BYTES && (await hasByteAt(emptyAt))) {
      present = emptyAt + 1;
      emptyAt *= 2;
    }
    if (emptyAt > MAX_BACKUP_BYTES) {
      if (await hasByteAt(MAX_BACKUP_BYTES)) return MAX_BACKUP_BYTES + 1;
      emptyAt = MAX_BACKUP_BYTES;
    }
    while (present < emptyAt) {
      const mid = present + Math.floor((emptyAt - present) / 2);
      if (await hasByteAt(mid)) present = mid + 1;
      else emptyAt = mid;
    }
    return present;
  } finally {
    try {
      handle.close();
    } catch {
      // Closing is best-effort; the probe result is already decided.
    }
  }
}

/**
 * Range reader whose size is probed from the file itself when the
 * declared size is 0 (unknown), so a picked backup from such a
 * provider opens instead of being read as an empty archive.
 */
export async function openFileRangeReader(file: File): Promise<BackupRangeReader> {
  const declared = file.size;
  if (Number.isFinite(declared) && declared > 0) {
    return rangeReaderForSize(file, Math.trunc(declared));
  }
  return rangeReaderForSize(file, await probeFileSize(file));
}

/**
 * Extract one backup entry straight into its stored file (partial-
 * then-publish, so a corrupt entry never lands as a stored copy).
 * `storedName` is the entry name inside the archive; the destination
 * copy gets `destStoredName` instead.
 */
export async function restoreBackupEntryToStored(
  opened: OpenBackup,
  storedName: string,
  destStoredName: string,
  toTrash: boolean,
  token?: CancelToken,
): Promise<File> {
  beginLibraryFileOperationOrThrow();
  try {
    // The entry's declared size travels into the writer, so the
    // restored copy is published only when the extracted byte count
    // (already CRC-checked by the extractor) matches it exactly.
    // The returned File's size is the authoritative restored size.
    const entry = opened.entries.find((candidate) => candidate.name === `files/${storedName}`);
    const writer = await openStoredFileWriter(destStoredName, toTrash, token, {
      expectedBytes: entry?.uncompressedSize,
    });
    try {
      const written = await opened.extractStoredFile(
        storedName,
        { write: (chunk) => writer.write(chunk) },
        token,
      );
      if (written === null) {
        throw new Error('این فایل یک پشتیبان خوانا نیست.');
      }
      if (entry && written !== entry.uncompressedSize) {
        throw new Error('این فایل یک پشتیبان خوانا نیست.');
      }
      return await writer.finish();
    } catch (e) {
      await writer.abort();
      throw normalizeCancelError(e);
    }
  } finally {
    endLibraryFileOperation();
  }
}

/** URI of a record's stored copy (its on-device address). */
export function recordFileUri(file: LibraryFile): string {
  return recordFile(file).uri;
}

function mimeForRecord(file: LibraryFile, target: File): string | undefined {
  const mime =
    mimeTypeOf(originalNameOfRecord(file)) ||
    mimeTypeOf(file.name) ||
    mimeTypeOf(storedNameOf(file)) ||
    target.type;
  return mime || undefined;
}

async function shareFileUri(uri: string, mime: string | undefined, title: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('اشتراک‌گذاری روی این گوشی در دسترس نیست.');
  }
  const options: { dialogTitle: string; mimeType?: string } = { dialogTitle: title };
  if (mime) options.mimeType = mime;
  await Sharing.shareAsync(uri, options);
}

/**
 * First name based on `name` that is free in `dir`, checked against
 * both a directory listing and a per-candidate existence probe.
 */
function uniqueNameInDirectory(dir: Directory, name: string): string {
  let listedNames: Set<string> | null = null;
  try {
    listedNames = new Set(dir.list().map((item) => item.name));
  } catch {
    listedNames = null;
  }
  return uniqueExportName(name, (candidate) => {
    if (listedNames && listedNames.has(candidate)) return true;
    try {
      return new File(dir, candidate).exists;
    } catch {
      return false;
    }
  });
}

/**
 * Copy of a stored file in the cache directory under the record's
 * original (export) name. The receiving app derives the shared/opened
 * file's name from this copy's name, so it must carry the original
 * name — never the stored name and never a generated cache name.
 * Left in the cache (system-purgeable); never deleted right after
 * hand-off because the receiving app may still be reading it.
 */
async function namedCacheCopyOf(file: LibraryFile, source: File): Promise<File> {
  const destName = uniqueNameInDirectory(Paths.cache, exportFileName(file));
  const dest = new File(Paths.cache, destName);
  await copyFileRobust(source, dest);
  return dest;
}

/** Share a record's file through the system share sheet, under its original name. */
export async function shareRecordFile(file: LibraryFile): Promise<void> {
  const target = recordFile(file);
  if (!target.exists) {
    throw new Error('فایل روی گوشی پیدا نشد.');
  }
  const copy = await namedCacheCopyOf(file, target);
  await shareFileUri(copy.uri, mimeForRecord(file, target), file.name);
}

/**
 * Open a stored file in the platform viewer (external app on Android).
 *
 * The MIME type is passed explicitly: deriving it from the stored
 * file fails for some locations (SAF folders, Persian names), which
 * leaves Android with no app to open the file. When no viewer
 * handles the type, fall back to an original-named cache copy and
 * finally to the share sheet, so the file stays reachable either way.
 */
export async function openRecordFile(file: LibraryFile): Promise<void> {
  const target = recordFile(file);
  if (!target.exists) {
    throw new Error('فایل روی گوشی پیدا نشد.');
  }
  const mime = mimeForRecord(file, target);
  let lastError: unknown = null;
  try {
    await target.preview({ title: file.name, mimeType: mime });
    return;
  } catch (e) {
    lastError = e;
  }
  try {
    const copy = await namedCacheCopyOf(file, target);
    try {
      await copy.preview({ title: file.name, mimeType: mime });
      return;
    } catch (e) {
      lastError = e;
    }
    await shareFileUri(copy.uri, mime, file.name);
    return;
  } catch (e) {
    lastError = e;
  }
  throw lastError instanceof Error ? lastError : new Error('باز کردن فایل ناموفق بود.');
}

/** Subfolder created inside the picker-chosen folder for saved files. */
export const DARS_PACK_DOWNLOADS_FOLDER = 'DarsPack';

/** System folder picker (used once to choose the Downloads folder). */
export async function pickDownloadsDirectory(): Promise<Directory | null> {
  const dir = await Directory.pickDirectoryAsync();
  return dir ?? null;
}

/** Whether a saved SAF tree URI already points at the DarsPack subfolder. */
export function isDarsPackDownloadsUri(uri: string): boolean {
  return uri.replace(/\/+$/, '').toLowerCase().endsWith(`/${DARS_PACK_DOWNLOADS_FOLDER.toLowerCase()}`);
}

/**
 * Ensure saved files go into a `DarsPack` subfolder of the chosen folder
 * (normally Downloads/DarsPack), not into the folder's root. Existing
 * URIs from older builds are migrated the same way.
 */
export async function ensureDarsPackDownloadsDirectory(dirUri: string): Promise<Directory> {
  const base = new Directory(isDarsPackDownloadsUri(dirUri) ? dirUri : dirUri.replace(/\/+$/, ''));
  const target = isDarsPackDownloadsUri(dirUri) ? base : base.createDirectory(DARS_PACK_DOWNLOADS_FOLDER);
  if (!target.exists) target.create({ idempotent: true });
  return target;
}

/**
 * Try to reach the public Downloads folder without the system picker:
 * Android 11+ refuses a picker grant for the Downloads root itself
 * ("Use this folder" stays disabled), but on some builds the folder is
 * reachable directly or through its well-known SAF tree. Each candidate
 * is verified by actually creating/locating the DarsPack subfolder;
 * failures fall through to the picker in the caller.
 */
export async function findDownloadsDirectory(): Promise<Directory | null> {
  const candidates = [
    'file:///storage/emulated/0/Download',
    'content://com.android.externalstorage.documents/tree/primary%3ADownload',
  ];
  for (const uri of candidates) {
    try {
      const target = await ensureDarsPackDownloadsDirectory(uri);
      // Access can look fine until a write is attempted; prove it with a
      // listing, which throws without a real grant.
      target.list();
      return target;
    } catch {
      // Not reachable this way on this device — try the next candidate.
    }
  }
  return null;
}

/**
 * Copy a record's stored file into a user-picked folder (the system
 * Downloads folder) under its original name, keeping the extension
 * from the stored name when the original lost it. The destination
 * name is uniquified so an existing file there is never replaced.
 * The picked folder is a SAF `content://` tree on Android, so the
 * destination is created through the directory API and filled by
 * streaming.
 */
export async function saveRecordToDirectory(file: LibraryFile, dirUri: string): Promise<File> {
  beginLibraryFileOperationOrThrow();
  try {
    const source = recordFile(file);
    if (!source.exists) {
      throw new Error('فایل روی گوشی پیدا نشد.');
    }
    const sourceSize = source.size;
    const dir = new Directory(dirUri);
    let destName = uniqueNameInDirectory(dir, exportFileName(file));
    const mime = mimeTypeOf(destName) || mimeForRecord(file, source) || null;
    let dest: File;
    try {
      dest = dir.createFile(destName, mime);
    } catch {
      destName = uniqueNameInDirectory(dir, destName);
      dest = new File(dir, destName);
      dest.create();
    }
    let written: number;
    try {
      written = await copyOntoExistingFile(source, dest);
    } catch (e) {
      // A failed save must not leave a partial file in the user's folder.
      eraseQuiet(dest);
      throw e;
    }
    if (
      (sourceSize > 0 && written !== sourceSize) ||
      (source.size > 0 && dest.size > 0 && dest.size !== source.size)
    ) {
      eraseQuiet(dest);
      throw new Error('کپی فایل کامل نشد؛ فضای کافی یا مجوز پوشه را بررسی کنید.');
    }
    return dest;
  } finally {
    endLibraryFileOperation();
  }
}

/**
 * Write in-memory bytes into a user-picked folder (a SAF `content://`
 * tree on Android, same contract as saveRecordToDirectory) under a
 * fixed name, replacing any existing file with that name. Bytes land
 * in a partial sibling first; the destination is replaced only once
 * the whole write succeeded, and a failure removes the partial file.
 */
export async function writeBytesToDirectory(
  dirUri: string,
  name: string,
  bytes: Uint8Array,
  mimeType: string,
  token?: CancelToken,
): Promise<File> {
  beginLibraryFileOperationOrThrow();
  try {
    const writer = await openDirectoryFileWriter(dirUri, name, mimeType, token, {
      expectedBytes: bytes.length,
    });
    try {
      for (let offset = 0; offset < bytes.length; offset += FILE_CHUNK_BYTES) {
        if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
        await writer.write(bytes.subarray(offset, Math.min(bytes.length, offset + FILE_CHUNK_BYTES)));
      }
      return await writer.finish();
    } catch (e) {
      await writer.abort();
      throw e;
    }
  } finally {
    endLibraryFileOperation();
  }
}

export interface BackupExportResult {
  file: File;
  included: number;
  missing: number;
}

/**
 * Stream a whole backup ZIP into a user-picked folder under a unique
 * timestamped name (`darspack-backup-YYYY-MM-DD-HHmmss.zip`, suffixed
 * when taken): stored files stream from disk through the archive
 * writer, and a failed export removes its partial file instead of
 * leaving a corrupt backup under the final name.
 *
 * The final name is reserved by creating its placeholder file in the
 * same synchronous pass that picks it, rechecking existence at
 * create time, so two exports in the same second can never settle
 * on the same destination. The reservation is removed again when
 * the export fails; on success the writer's publish replaces it.
 * The archive writer enforces the restore size limit (headers and
 * descriptors included), so an oversized library fails the export
 * and cleans up its partial instead of producing a backup that
 * restore would reject.
 */
export async function exportBackupToDirectory(
  dirUri: string,
  catalog: Catalog,
  tasks?: TaskStore,
  opts?: { token?: CancelToken; now?: Date },
): Promise<BackupExportResult> {
  beginLibraryFileOperationOrThrow();
  let writer: ChunkFileWriter | undefined;
  let reservedFile: File | null = null;
  try {
    const dir = new Directory(dirUri);
    let takenNames: string[] = [];
    const refreshTakenNames = (): void => {
      try {
        takenNames = [...new Set([...takenNames, ...dir.list().map((item) => item.name)])];
      } catch {
        // Without a listing the per-candidate probe below still applies.
      }
    };
    refreshTakenNames();
    const now = opts?.now ?? new Date();
    let name = '';
    for (let attempt = 0; attempt < 1000 && !name; attempt += 1) {
      const candidate = uniqueBackupFileName(now, { taken: takenNames });
      let exists = takenNames.includes(candidate);
      if (!exists) {
        try {
          exists = new File(dir, candidate).exists;
        } catch {
          exists = false;
        }
      }
      if (exists) {
        takenNames.push(candidate);
        continue;
      }
      let created: File;
      try {
        created = dir.createFile(candidate, 'application/zip');
      } catch {
        const manual = new File(dir, candidate);
        let manualCreated = false;
        try {
          if (!manual.exists) {
            manual.create();
            manualCreated = true;
          }
        } catch {
          manualCreated = false;
        }
        if (!manualCreated) {
          takenNames.push(candidate);
          refreshTakenNames();
          continue;
        }
        created = manual;
      }
      if (created.name && created.name !== candidate) {
        // The provider created the file under a different display
        // name; that name is taken for our purposes.
        eraseQuiet(created);
        takenNames.push(candidate);
        refreshTakenNames();
        continue;
      }
      reservedFile = created;
      name = candidate;
    }
    if (!name) {
      throw new Error('نام یکتای پشتیبان پیدا نشد.');
    }
    writer = await openDirectoryFileWriter(dirUri, name, 'application/zip', opts?.token);
    const activeWriter = writer;
    const { included, missing } = await writeBackupZip(
      catalog,
      (record) => openStoredFileChunks(record, opts?.token),
      { write: (chunk) => activeWriter.write(chunk) },
      { tasks, token: opts?.token },
    );
    const file = await writer.finish();
    return { file, included, missing };
  } catch (e) {
    if (writer) {
      try {
        await writer.abort();
      } catch {
        // The export error below is the one that matters.
      }
    }
    if (reservedFile) eraseQuiet(reservedFile);
    throw normalizeCancelError(e);
  } finally {
    endLibraryFileOperation();
  }
}

export interface PickedSource {
  uri: string;
  name: string;
}

/** System file picker, multi-select. Returns null when cancelled. */
export async function pickFiles(): Promise<PickedSource[] | null> {
  const result = await File.pickFileAsync({ multipleFiles: true, mimeTypes: ['*/*'] });
  if (result.canceled) return null;
  const picked = result.result as File[];
  if (!Array.isArray(picked) || picked.length === 0) return null;
  return picked.map((file) => ({ uri: file.uri, name: pickedFileName(file.name, file.uri) }));
}

export interface FolderFilesReport {
  files: File[];
  truncated: boolean;
  /** Why candidates were skipped: 'count', 'depth', or 'size'. */
  reason: string | null;
}

/**
 * Collect files under a picked directory, breadth-first by depth and
 * capped in count, depth, per-file size, summed size, directories
 * visited, and entries scanned — a huge or deep tree is reported as
 * truncated instead of stalling the picker. Breadth-first order
 * collects shallow files before deep ones, so a deep branch full of
 * files can never starve the files sitting next to it.
 * `truncated` is set when a candidate was actually skipped: a file
 * beyond the count cap (`reason: 'count'`), a file below a folder
 * past the depth cap (`reason: 'depth'`), a file past a size cap
 * (`reason: 'size'`), or unvisited folders left over when a scan
 * budget ran out (`reason: 'count'`). The first reason encountered
 * wins. Skipped files are never dropped silently.
 */
export function collectFilesWithReport(dir: Directory): FolderFilesReport {
  const out: File[] = [];
  let reason: string | null = null;
  let totalBytes = 0;
  let visitedDirectories = 0;
  let scannedEntries = 0;
  let stopped = false;

  const queue: Array<{ dir: Directory; depth: number }> = [{ dir, depth: 0 }];
  let queueHead = 0;
  const tooDeep: Directory[] = [];

  while (queueHead < queue.length && !stopped) {
    const current = queue[queueHead] as { dir: Directory; depth: number };
    queueHead += 1;
    if (visitedDirectories >= MAX_FOLDER_DIRECTORIES) {
      reason ??= 'count';
      stopped = true;
      break;
    }
    visitedDirectories += 1;
    let items: (File | Directory)[];
    try {
      items = current.dir.list();
    } catch {
      continue;
    }
    for (const item of items) {
      scannedEntries += 1;
      if (scannedEntries > MAX_FOLDER_ENTRIES) {
        reason ??= 'count';
        stopped = true;
        break;
      }
      if (item instanceof Directory) {
        if (current.depth < MAX_FOLDER_DEPTH) {
          queue.push({ dir: item, depth: current.depth + 1 });
        } else {
          tooDeep.push(item);
        }
      } else if (item instanceof File) {
        const knownSize =
          Number.isFinite(item.size) && item.size > 0 ? Math.trunc(item.size) : 0;
        if (knownSize > MAX_FOLDER_FILE_BYTES) {
          reason ??= 'size';
          continue;
        }
        if (knownSize > 0 && totalBytes + knownSize > MAX_FOLDER_TOTAL_BYTES) {
          reason ??= 'size';
          continue;
        }
        if (out.length < MAX_FOLDER_FILES) {
          out.push(item);
          totalBytes += knownSize;
        } else {
          reason ??= 'count';
          stopped = true;
          break;
        }
      }
    }
  }

  // Folders past the depth cap are probed for files with their own
  // bounded scan, so reporting depth truncation cannot stall on a
  // huge deep tree either. An inconclusive probe (budget spent)
  // reports depth truncation rather than claiming completeness.
  if (!stopped && tooDeep.length > 0) {
    let probeDirectories = 0;
    let probeEntries = 0;
    let probeExhausted = false;
    const hasFileBelow = (root: Directory): boolean => {
      const stack: Directory[] = [root];
      while (stack.length > 0) {
        if (probeDirectories >= MAX_FOLDER_DIRECTORIES) {
          probeExhausted = true;
          return false;
        }
        probeDirectories += 1;
        const candidate = stack.pop() as Directory;
        let items: (File | Directory)[];
        try {
          items = candidate.list();
        } catch {
          continue;
        }
        for (const item of items) {
          probeEntries += 1;
          if (probeEntries > MAX_FOLDER_ENTRIES) {
            probeExhausted = true;
            return false;
          }
          if (item instanceof File) return true;
          if (item instanceof Directory) stack.push(item);
        }
      }
      return false;
    };
    for (const candidate of tooDeep) {
      if (hasFileBelow(candidate)) {
        reason ??= 'depth';
        break;
      }
      if (probeExhausted) break;
    }
    if (reason === null && probeExhausted) reason = 'depth';
  }

  return { files: out, truncated: reason !== null, reason };
}

/** Collect files under a picked directory, breadth-first, capped. */
export function collectFiles(dir: Directory): File[] {
  return collectFilesWithReport(dir).files;
}

/** System file picker for a single ZIP backup. Returns null when cancelled. */
export async function pickBackupFile(): Promise<PickedSource | null> {
  const result = await File.pickFileAsync({ multipleFiles: false, mimeTypes: ['application/zip'] });
  if (result.canceled) return null;
  const picked = result.result as File;
  if (!picked || !picked.uri) return null;
  return { uri: picked.uri, name: pickedFileName(picked.name, picked.uri) };
}

/**
 * System folder picker with collection details: every file inside
 * the picked folder (capped), plus whether candidates were skipped
 * and why (`'count'` / `'depth'` / `'size'`). Null when cancelled.
 */
export async function pickFolderFilesDetailed(): Promise<{
  sources: PickedSource[];
  truncated: boolean;
  reason: string | null;
} | null> {
  const dir = await Directory.pickDirectoryAsync();
  if (!dir) return null;
  const report = collectFilesWithReport(dir);
  return {
    sources: report.files.map((file) => ({ uri: file.uri, name: pickedFileName(file.name, file.uri) })),
    truncated: report.truncated,
    reason: report.reason,
  };
}

/** System folder picker; returns every file inside it (capped), or null when cancelled. */
export async function pickFolderFiles(): Promise<PickedSource[] | null> {
  const detailed = await pickFolderFilesDetailed();
  return detailed ? detailed.sources : null;
}

// --- content sampling for detection -------------------------------------------

const TEXT_SUFFIXES: readonly string[] = ['.txt', '.md', '.csv', '.json', '.log'];
const OFFICE_SUFFIXES: readonly string[] = ['.docx', '.pptx', '.odt', '.odp'];
// Tail window for the ZIP end-of-central-directory search (record +
// maximum comment + Zip64 locator).
const ZIP_TAIL_BYTES = 66000;
const MAX_ZIP_CENTRAL_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_ENTRY_COMPRESSED = 32 * 1024 * 1024;

/** Read up to `maxBytes` from the start of a file, in chunks. */
export async function readFileBytes(file: File, maxBytes: number, token?: CancelToken): Promise<Uint8Array> {
  // Known-size files are read into one exact-size buffer — no second
  // concatenated copy of the same bytes.
  const knownSize = file.size;
  if (Number.isFinite(knownSize) && knownSize > 0) {
    const capacity = Math.min(knownSize, Math.max(0, maxBytes));
    const handle = file.open(FileMode.ReadOnly);
    const out = new Uint8Array(capacity);
    let total = 0;
    try {
      while (total < capacity) {
        if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
        const chunk = await handle.readBytes(capacity - total);
        if (chunk.length === 0) break;
        out.set(chunk, total);
        total += chunk.length;
      }
    } finally {
      try {
        handle.close();
      } catch {
        // Best-effort close.
      }
    }
    return total === capacity ? out : out.slice(0, total);
  }
  const handle = file.open(FileMode.ReadOnly);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
      const want = Math.min(512 * 1024, maxBytes - total);
      const chunk = await handle.readBytes(want);
      if (chunk.length === 0) break;
      chunks.push(chunk);
      total += chunk.length;
    }
  } finally {
    try {
      handle.close();
    } catch {
      // Best-effort close.
    }
  }
  const first = chunks[0];
  if (chunks.length === 1 && first) return first;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Read one wanted Office part, bounded to `maxPartBytes` of output:
 * stored parts are read only that far, deflated parts are fed to a
 * capped inflater slice by slice and feeding stops once the budget
 * is filled — the rest of the part is never read or decompressed.
 */
async function readOfficePart(
  handle: { offset: number; readBytes(length: number): Promise<Uint8Array> },
  info: ZipEntryInfo,
  maxPartBytes: number,
  token?: CancelToken,
): Promise<Uint8Array | null> {
  if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
  handle.offset = info.localOffset;
  const headerLen = zipEntryDataOffset(await handle.readBytes(30));
  if (headerLen === null) return null;
  handle.offset = info.localOffset + headerLen;
  if (info.method === 0) {
    const wanted = Math.min(info.compressedSize, maxPartBytes);
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < wanted) {
      if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
      const chunk = await handle.readBytes(wanted - total);
      if (chunk.length === 0) break;
      chunks.push(chunk);
      total += chunk.length;
    }
    const first = chunks[0];
    if (chunks.length === 1 && first) return first;
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }
  if (info.method !== 8) return null;
  const inflater = createBoundedInflater(maxPartBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  let remaining = info.compressedSize;
  while (remaining > 0 && total < maxPartBytes && !inflater.exceeded) {
    if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
    const compressed = await handle.readBytes(Math.min(64 * 1024, remaining));
    if (compressed.length === 0) break;
    remaining -= compressed.length;
    for (const out of inflater.push(compressed, remaining === 0)) {
      chunks.push(out);
      total += out.length;
    }
    if (inflater.failed) return null;
  }
  if (inflater.failed) return null;
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/**
 * Read only the wanted Office parts out of a ZIP archive: the central
 * directory (from the archive tail) locates them, and each part is
 * seek-read and inflated on its own — the rest of the archive (media,
 * embedded files) is never read or decompressed.
 */
async function readOfficeParts(file: File, ext: string, token?: CancelToken): Promise<Map<string, Uint8Array>> {
  const wanted = new Set(officeWantedParts(ext));
  const entries = new Map<string, Uint8Array>();
  const size = file.size;
  if (!size || wanted.size === 0) return entries;
  const handle = file.open(FileMode.ReadOnly) as OpenFileHandle;
  try {
    const tailLen = Math.min(size, ZIP_TAIL_BYTES);
    handle.offset = size - tailLen;
    const tail = await handle.readBytes(tailLen);
    const eocd = findZipEocd(tail, size - tailLen);
    if (!eocd || eocd.cdSize > MAX_ZIP_CENTRAL_BYTES) return entries;
    handle.offset = eocd.cdOffset;
    const central = await handle.readBytes(eocd.cdSize);
    const seen = new Set<string>();
    for (const info of parseZipCentralDirectory(central)) {
      if (!wanted.has(info.name) || info.compressedSize > MAX_ZIP_ENTRY_COMPRESSED) continue;
      // First occurrence of a part wins; later duplicates of the
      // same part are not read again.
      if (seen.has(info.name)) continue;
      seen.add(info.name);
      const part = await readOfficePart(handle, info, OFFICE_PART_SAMPLE_BYTES, token);
      if (part) entries.set(info.name, part);
    }
  } finally {
    try {
      handle.close();
    } catch {
      // Best-effort close.
    }
  }
  return entries;
}

/**
 * A small text sample of a stored file for content detection: plain
 * text start, PDF /Title + first streams, or Office title + body.
 * '' when the file has no readable text layer. Throws only when the
 * cancel token fires (so imports can abandon the sample at once).
 */
export async function sampleTextFor(file: File, name: string, token?: CancelToken): Promise<string> {
  const ext = extensionOf(name);
  try {
    if (TEXT_SUFFIXES.includes(ext)) {
      const bytes = await readFileBytes(file, textExtractReadBytes(4000, file.size), token);
      return decodeUtf8Lenient(bytes).slice(0, 4000);
    }
    if (ext === '.pdf') {
      const bytes = await readFileBytes(file, pdfExtractReadBytes(4000, file.size), token);
      return pdfSampleText(bytes);
    }
    if (OFFICE_SUFFIXES.includes(ext)) {
      const entries = await readOfficeParts(file, ext, token);
      return officeTextFromEntries(entries, ext);
    }
  } catch (e) {
    if (isImportCancelled(e)) throw e;
    return '';
  }
  return '';
}

// --- deeper extraction for the AI assistant ---------------------------------

export interface ExtractedText {
  text: string;
  /** True when the source held more text than the budget returned. */
  truncated: boolean;
}

export const AI_READ_DEFAULT_CHARS = 16000;
const AI_READ_MAX_CHARS = 32000;
const AI_PDF_PREFIX_MIN_BYTES = 2 * 1024 * 1024;
const AI_PDF_PREFIX_MAX_BYTES = 8 * 1024 * 1024;
const AI_PDF_BYTES_PER_CHAR = 256;

/** Clamp a caller-requested character budget to the supported range. */
export function clampReadChars(maxChars: number | undefined): number {
  if (typeof maxChars !== 'number' || !Number.isFinite(maxChars)) return AI_READ_DEFAULT_CHARS;
  return Math.max(1000, Math.min(AI_READ_MAX_CHARS, Math.trunc(maxChars)));
}

/**
 * Bytes worth reading for `budgetChars` of plain text: plain and
 * Persian UTF-8 yield at most one character per byte and at least one
 * per four, so four bytes per wanted character (plus slack) bounds
 * the read while still filling the budget for well-formed text. A
 * non-positive `fileSize` means unknown — read up to the cap.
 */
export function textExtractReadBytes(budgetChars: number, fileSize: number): number {
  const cap = budgetChars * 4 + 8192;
  return fileSize > 0 ? Math.min(fileSize, cap) : cap;
}

/**
 * Bytes worth reading for `budgetChars` of PDF text: the /Title and
 * the first content streams the sampler needs live in the prefix,
 * scaled to the budget between a 2 MiB floor and an 8 MiB ceiling.
 * A non-positive `fileSize` means unknown — read up to the ceiling.
 */
export function pdfExtractReadBytes(budgetChars: number, fileSize: number): number {
  const wanted = Math.max(
    AI_PDF_PREFIX_MIN_BYTES,
    Math.min(AI_PDF_PREFIX_MAX_BYTES, budgetChars * AI_PDF_BYTES_PER_CHAR),
  );
  return fileSize > 0 ? Math.min(fileSize, wanted) : wanted;
}

/**
 * A deeper text extraction than the import-time sample: plain-text
 * and PDF prefixes sized to the character budget (never the whole
 * file), and the same selective Office parts with a bigger output
 * budget. Bounded in every dimension; `truncated` tells the caller
 * more text may exist. '' text with truncated=false means no
 * readable text layer (scans, images).
 */
export async function extractTextDeep(
  file: File,
  name: string,
  maxChars: number = AI_READ_DEFAULT_CHARS,
  token?: CancelToken,
): Promise<ExtractedText> {
  const budget = clampReadChars(maxChars);
  const ext = extensionOf(name);
  try {
    if (TEXT_SUFFIXES.includes(ext)) {
      const size = file.size;
      const bytes = await readFileBytes(file, textExtractReadBytes(budget, size), token);
      const decoded = decodeUtf8Lenient(bytes);
      return {
        text: decoded.slice(0, budget),
        truncated: decoded.length > budget || size > bytes.length,
      };
    }
    if (ext === '.pdf') {
      const size = file.size;
      const bytes = await readFileBytes(file, pdfExtractReadBytes(budget, size), token);
      const text = pdfSampleText(bytes, budget);
      return { text, truncated: text.length >= budget || size > bytes.length };
    }
    if (OFFICE_SUFFIXES.includes(ext)) {
      const entries = await readOfficeParts(file, ext, token);
      const text = officeTextFromEntries(entries, ext, budget);
      return { text, truncated: text.length >= budget };
    }
  } catch (e) {
    if (isImportCancelled(e)) throw e;
    return { text: '', truncated: false };
  }
  return { text: '', truncated: false };
}
