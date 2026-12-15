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
  exportFileName,
  extensionOf,
  mimeTypeOf,
  originalNameOfRecord,
  pickedFileName,
  uniqueBackupFileName,
  uniqueExportName,
} from './filenames';
import { writeBackupZip } from './backup';
import type { BackupEntrySource, BackupRangeReader, OpenBackup } from './backup';
import type { Catalog } from './catalog';
import type { TaskStore } from '../planner/tasks';
import { concatChunks, STREAM_CHUNK_BYTES } from './streaming';
import type { ChunkPull } from './streaming';

const MAX_FOLDER_FILES = 500;
const MAX_FOLDER_DEPTH = 4;

/** Largest stored file read whole into memory (backup/re-export paths). */
export const MAX_STORED_BYTES = 512 * 1024 * 1024;

let libraryRootUri: string | null = null;
let migratingLibrary = false;

/** Whether a library migration is currently running in this module. */
export function isMigratingLibrary(): boolean {
  return migratingLibrary;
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
async function copyOntoExistingFile(source: File, dest: File, token?: CancelToken): Promise<void> {
  const sourceHandle = source.open(FileMode.ReadOnly);
  const destHandle = dest.open(FileMode.WriteOnly);
  let aborted = false;
  try {
    for (;;) {
      if (token?.cancelled) {
        aborted = true;
        break;
      }
      const chunk = await sourceHandle.readBytes(1024 * 1024);
      if (chunk.length === 0) break;
      await destHandle.writeBytes(chunk);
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
}

/**
 * Stream-copy fallback for sources the native copy cannot handle
 * (some SAF content:// providers): writes a fresh destination and
 * removes it again when the copy fails or is cancelled, so a partial
 * copy never survives as an orphan.
 */
async function streamCopy(source: File, dest: File, token?: CancelToken): Promise<void> {
  if (dest.exists) dest.delete();
  dest.create();
  try {
    await copyOntoExistingFile(source, dest, token);
  } catch (e) {
    eraseQuiet(dest);
    throw e;
  }
}

async function copyFileRobust(source: File, dest: File, token?: CancelToken): Promise<void> {
  try {
    await source.copy(dest);
    if (token?.cancelled) {
      eraseQuiet(dest);
      throw new Error(IMPORT_CANCELLED);
    }
  } catch (e) {
    if (isImportCancelled(e)) throw e;
    await streamCopy(source, dest, token);
  }
  if (!dest.exists) {
    throw new Error('کپی فایل در کتابخانه ذخیره نشد.');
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
): Promise<File> {
  ensureDirs();
  const source = new File(sourceUri);
  const tmp = new File(libraryDir(), partialNameFor(storedName));
  const dest = new File(libraryDir(), storedName);
  try {
    eraseQuiet(tmp);
    await copyFileRobust(source, tmp, token);
    if (!tmp.exists) {
      throw new Error('کپی فایل در کتابخانه ذخیره نشد.');
    }
    if (source.size > 0 && tmp.size !== source.size) {
      throw new Error('کپی فایل در کتابخانه ذخیره نشد.');
    }
    if (dest.exists) dest.delete();
    await tmp.move(dest);
  } catch (e) {
    // A failed copy must not leave a partial stored file behind.
    eraseQuiet(tmp);
    throw e;
  }
  return dest;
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
let partialCounter = 0;

/** Unique in-progress name next to the destination (same folder, so the publish move stays local). */
function partialNameFor(name: string): string {
  partialCounter += 1;
  return `${name}${PARTIAL_SUFFIX}-${Date.now().toString(36)}-${partialCounter}`;
}

function writerOverTempFile(
  tmp: File,
  dest: File,
  token?: CancelToken,
): ChunkFileWriter {
  const handle = tmp.open(FileMode.WriteOnly) as OpenFileHandle;
  let settled = false;
  const closeHandle = (): void => {
    try {
      handle.close();
    } catch {
      // Closing is best-effort; the result is already decided.
    }
  };
  return {
    async write(chunk: Uint8Array): Promise<void> {
      if (settled) throw new Error('فایل بسته شده است.');
      if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
      // Normalize views: a slice of a larger buffer must not rely on
      // the native writer honoring byteOffset.
      const data =
        chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength
          ? chunk
          : chunk.slice();
      await handle.writeBytes(data);
    },
    async finish(): Promise<File> {
      if (settled) throw new Error('فایل بسته شده است.');
      settled = true;
      closeHandle();
      try {
        if (dest.exists) dest.delete();
        await tmp.move(dest);
      } catch (e) {
        eraseQuiet(tmp);
        throw e;
      }
      return dest;
    },
    async abort(): Promise<void> {
      if (settled) return;
      settled = true;
      closeHandle();
      eraseQuiet(tmp);
    },
  };
}

/**
 * Writer for a stored file: chunks land in a partial sibling file and
 * are published with a move on `finish()`, so a failed or cancelled
 * transfer never replaces the destination with partial bytes (and
 * `abort()` removes the partial file).
 */
export async function openStoredFileWriter(
  storedName: string,
  toTrash: boolean,
  token?: CancelToken,
): Promise<ChunkFileWriter> {
  ensureDirs();
  const dir = toTrash ? trashDir() : libraryDir();
  const tmp = new File(dir, partialNameFor(storedName));
  eraseQuiet(tmp);
  tmp.create();
  return writerOverTempFile(tmp, new File(dir, storedName), token);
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
): Promise<ChunkFileWriter> {
  const dir = new Directory(dirUri);
  const tmpName = partialNameFor(name);
  let tmp: File;
  try {
    tmp = dir.createFile(tmpName, mimeType);
  } catch {
    tmp = new File(dir, tmpName);
    eraseQuiet(tmp);
    tmp.create();
  }
  return writerOverTempFile(tmp, new File(dir, name), token);
}

/**
 * Move the whole library to a new root (a user-picked folder URI, or
 * null for the internal default). Only one migration runs at a time.
 * Every destination is checked before anything is copied, each copy
 * is verified by size and hash, and `persistNewRoot` (when given) is
 * awaited before the in-memory root switches. On any failure only
 * the copies created by this run are removed and the old root stays
 * active; old copies are deleted last, after the switch.
 */
export async function migrateLibrary(
  records: readonly LibraryFile[],
  newRootUri: string | null,
  opts?: { persistNewRoot?: () => Promise<void> | void },
): Promise<void> {
  if (migratingLibrary) {
    throw new Error('انتقال کتابخانه در حال انجام است.');
  }
  migratingLibrary = true;
  const created: File[] = [];
  const cleanupCreated = (): void => {
    for (const dst of created) eraseQuiet(dst);
  };
  try {
    if (newRootUri === libraryRootUri) return;
    const oldRootUri = libraryRootUri;
    const target = dirsFor(newRootUri);
    target.library.create({ intermediates: true, idempotent: true });
    target.trash.create({ intermediates: true, idempotent: true });

    // Pre-flight: plan the copies, then refuse when any destination
    // already exists — nothing is copied or deleted in that case.
    const planned: Array<{ src: File; dst: File }> = [];
    for (const record of records) {
      const src = fileForRecord(record, oldRootUri);
      if (!src.exists) continue;
      planned.push({ src, dst: fileForRecord(record, newRootUri) });
    }
    for (const { dst } of planned) {
      if (dst.exists) {
        throw new Error('فایل مقصد از قبل وجود دارد؛ انتقال انجام نشد.');
      }
    }

    try {
      for (const { src, dst } of planned) {
        created.push(dst);
        await copyFileRobust(src, dst);
        const srcHash = await hashOf(src);
        const dstHash = await hashOf(dst);
        if (!dst.exists || dst.size !== src.size || !srcHash || !dstHash || srcHash !== dstHash) {
          throw new Error('بررسی فایل‌های منتقل‌شده ناموفق بود؛ انتقال انجام نشد.');
        }
      }
      await opts?.persistNewRoot?.();
    } catch (e) {
      cleanupCreated();
      throw e;
    }
    libraryRootUri = newRootUri;
    for (const { src } of planned) eraseQuiet(src);
  } finally {
    migratingLibrary = false;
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

/** Move a record's stored file to trash (toTrash) or back to the library. */
export async function moveRecordFile(file: LibraryFile, toTrash: boolean): Promise<void> {
  ensureDirs();
  const source = recordFile(file);
  if (!source.exists) return;
  const targetDir = toTrash ? trashDir() : libraryDir();
  const dest = new File(targetDir, storedNameOf(file));
  await source.move(dest);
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
      if (expectedFile.exists) {
        results.push({ ...record, available: true });
        continue;
      }
      if (oppositeFile.exists) {
        ensureDirs();
        await oppositeFile.move(expectedFile);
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

/** Permanently delete a record's stored file. Missing files are fine; a failed delete throws. */
export function eraseRecordFile(file: LibraryFile): void {
  const target = recordFile(file);
  if (target.exists) target.delete();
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
 * Run this when no import/restore/download is in flight: an in-flight
 * writer's partial file is unreferenced by definition. Per-file
 * failures are reported in `failed`, never thrown, so startup cleanup
 * cannot mask the error that prompted it.
 */
export async function sweepOrphanedStoredFiles(
  records: readonly LibraryFile[],
  token?: CancelToken,
): Promise<OrphanSweepReport> {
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
    let items: Array<File | Directory>;
    try {
      items = dir.list();
    } catch {
      failed.push(dir.name);
      continue;
    }
    for (const item of items) {
      if (token?.cancelled) return { removed, failed, kept };
      if (!(item instanceof File)) continue;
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
  const target = recordFile(record);
  if (!target.exists) return null;
  if (target.size > MAX_STORED_BYTES) {
    throw new Error('فایل ذخیره‌شده بزرگ‌تر از حد مجاز است.');
  }
  return readFileBytes(target, MAX_STORED_BYTES);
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
  const writer = await openStoredFileWriter(storedName, toTrash, token);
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
  const writer = await openStoredFileWriter(storedName, toTrash, opts?.token);
  try {
    let total = 0;
    for (;;) {
      if (opts?.token?.cancelled) throw new Error(IMPORT_CANCELLED);
      const chunk = await pull();
      if (chunk === null) break;
      total += chunk.length;
      if (opts?.expectedBytes !== undefined && total > opts.expectedBytes) {
        throw new Error('انتقال فایل کامل نرسید.');
      }
      await writer.write(chunk);
    }
    if (opts?.expectedBytes !== undefined && total !== opts.expectedBytes) {
      throw new Error('انتقال فایل کامل نرسید.');
    }
    return await writer.finish();
  } catch (e) {
    await writer.abort();
    throw e;
  }
}

/**
 * Re-openable chunk source over a record's stored bytes for backup
 * export (the writer streams each entry twice, so every `open()`
 * starts a fresh read); null when the copy is missing. A stored file
 * larger than MAX_STORED_BYTES throws instead of being silently
 * truncated.
 */
export async function openStoredFileChunks(
  record: LibraryFile,
  token?: CancelToken,
): Promise<BackupEntrySource | null> {
  const target = recordFile(record);
  if (!target.exists) return null;
  if (target.size > MAX_STORED_BYTES) {
    throw new Error('فایل ذخیره‌شده بزرگ‌تر از حد مجاز است.');
  }
  return {
    size: target.size,
    async *open(): AsyncIterable<Uint8Array> {
      const pull = chunkPullForFile(target, token);
      for (;;) {
        const chunk = await pull();
        if (chunk === null) return;
        yield chunk;
      }
    },
  };
}

/** Random-access range reader over a File (a backup archive on disk). */
export function fileRangeReader(file: File): BackupRangeReader {
  return {
    size: file.size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      if (length <= 0 || offset < 0 || offset >= file.size) return new Uint8Array(0);
      const wanted = Math.min(length, file.size - offset);
      const handle = file.open(FileMode.ReadOnly) as OpenFileHandle;
      try {
        handle.offset = offset;
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (total < wanted) {
          const chunk = await handle.readBytes(Math.min(FILE_CHUNK_BYTES, wanted - total));
          if (chunk.length === 0) break;
          chunks.push(chunk);
          total += chunk.length;
        }
        return concatChunks(chunks);
      } finally {
        try {
          handle.close();
        } catch {
          // Closing is best-effort; the read result is already decided.
        }
      }
    },
  };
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
  const writer = await openStoredFileWriter(destStoredName, toTrash, token);
  try {
    const written = await opened.extractStoredFile(
      storedName,
      { write: (chunk) => writer.write(chunk) },
      token,
    );
    if (written === null) {
      throw new Error('این فایل یک پشتیبان خوانا نیست.');
    }
    return await writer.finish();
  } catch (e) {
    await writer.abort();
    throw e;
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
  const source = recordFile(file);
  if (!source.exists) {
    throw new Error('فایل روی گوشی پیدا نشد.');
  }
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
  try {
    await copyOntoExistingFile(source, dest);
  } catch (e) {
    // A failed save must not leave a partial file in the user's folder.
    eraseQuiet(dest);
    throw e;
  }
  if (source.size > 0 && dest.size > 0 && dest.size !== source.size) {
    eraseQuiet(dest);
    throw new Error('کپی فایل کامل نشد؛ فضای کافی یا مجوز پوشه را بررسی کنید.');
  }
  return dest;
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
  const writer = await openDirectoryFileWriter(dirUri, name, mimeType, token);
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
 */
export async function exportBackupToDirectory(
  dirUri: string,
  catalog: Catalog,
  tasks?: TaskStore,
  opts?: { token?: CancelToken; now?: Date },
): Promise<BackupExportResult> {
  const dir = new Directory(dirUri);
  let takenNames: string[] = [];
  try {
    takenNames = dir.list().map((item) => item.name);
  } catch {
    // Without a listing the timestamped name still stands on its own.
  }
  const name = uniqueBackupFileName(opts?.now ?? new Date(), { taken: takenNames });
  const writer = await openDirectoryFileWriter(dirUri, name, 'application/zip', opts?.token);
  try {
    const { included, missing } = await writeBackupZip(
      catalog,
      (record) => openStoredFileChunks(record, opts?.token),
      { write: (chunk) => writer.write(chunk) },
      { tasks, token: opts?.token },
    );
    const file = await writer.finish();
    return { file, included, missing };
  } catch (e) {
    await writer.abort();
    throw e;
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

/**
 * Collect files under a picked directory, depth-first, capped.
 * `truncated` is set only when a candidate was actually skipped:
 * a file beyond the count cap (`reason: 'count'`) or a file below
 * a folder past the depth cap (`reason: 'depth'`, the first reason
 * encountered wins).
 */
export function collectFilesWithReport(dir: Directory): {
  files: File[];
  truncated: boolean;
  reason: string | null;
} {
  const out: File[] = [];
  let reason: string | null = null;
  let stopped = false;
  const hasFileBelow = (candidate: Directory, levels: number): boolean => {
    if (levels > 32) return true;
    let items: (File | Directory)[];
    try {
      items = candidate.list();
    } catch {
      return false;
    }
    for (const item of items) {
      if (item instanceof File) return true;
      if (item instanceof Directory && hasFileBelow(item, levels + 1)) return true;
    }
    return false;
  };
  const walk = (current: Directory, depth: number): void => {
    if (stopped) return;
    let items: (File | Directory)[];
    try {
      items = current.list();
    } catch {
      return;
    }
    for (const item of items) {
      if (stopped) return;
      if (item instanceof Directory) {
        if (depth < MAX_FOLDER_DEPTH) {
          walk(item, depth + 1);
        } else if (hasFileBelow(item, 0)) {
          reason ??= 'depth';
          stopped = true;
          return;
        }
      } else if (item instanceof File) {
        if (out.length < MAX_FOLDER_FILES) {
          out.push(item);
        } else {
          reason ??= 'count';
          stopped = true;
          return;
        }
      }
    }
  };
  walk(dir, 0);
  return { files: out, truncated: reason !== null, reason };
}

/** Collect files under a picked directory, depth-first, capped. */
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
 * and why (`'count'` / `'depth'`). Null when cancelled.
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
    for (const info of parseZipCentralDirectory(central)) {
      if (!wanted.has(info.name) || info.compressedSize > MAX_ZIP_ENTRY_COMPRESSED) continue;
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
