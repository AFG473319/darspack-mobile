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
import type { LibraryFile } from '../core/types';
import { decodeUtf8Lenient, officeSampleText, pdfSampleText } from './contentText';
import { baseName, extensionOf } from './filenames';

const MAX_FOLDER_FILES = 500;
const MAX_FOLDER_DEPTH = 4;

let libraryRootUri: string | null = null;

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
 * Stream-copy fallback for sources the native copy cannot handle
 * (some SAF content:// providers): read the source through a read-only
 * handle and write the destination in chunks, so large files are never
 * held in memory whole. Checks the cancel token between chunks and
 * removes the partial destination when cancelled.
 */
async function streamCopy(source: File, dest: File, token?: CancelToken): Promise<void> {
  if (dest.exists) dest.delete();
  dest.create();
  const sourceHandle = source.open(FileMode.ReadOnly);
  const destHandle = dest.open(FileMode.WriteOnly);
  let aborted = false;
  try {
    for (;;) {
      if (token?.cancelled) {
        aborted = true;
        break;
      }
      const chunk = await sourceHandle.readBytes(64 * 1024);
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
    eraseQuiet(dest);
    throw new Error(IMPORT_CANCELLED);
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

/** Copy a picked/shared source file into the library under `storedName`. */
export async function copyIntoLibrary(
  sourceUri: string,
  storedName: string,
  token?: CancelToken,
): Promise<File> {
  ensureDirs();
  const source = new File(sourceUri);
  const dest = new File(libraryDir(), storedName);
  await copyFileRobust(source, dest, token);
  return dest;
}

/**
 * Move the whole library to a new root (a user-picked folder URI, or
 * null for the internal default): every stored file is copied first,
 * the root switches only when all copies succeeded, and the old copies
 * are removed last. A failure mid-way removes the partial new copies
 * and keeps the old root active.
 */
export async function migrateLibrary(
  records: readonly LibraryFile[],
  newRootUri: string | null,
): Promise<void> {
  if (newRootUri === libraryRootUri) return;
  const target = dirsFor(newRootUri);
  target.library.create({ intermediates: true, idempotent: true });
  target.trash.create({ intermediates: true, idempotent: true });

  const moved: Array<{ src: File; dst: File }> = [];
  try {
    for (const record of records) {
      const src = fileForRecord(record, libraryRootUri);
      if (!src.exists) continue;
      const dst = fileForRecord(record, newRootUri);
      await copyFileRobust(src, dst);
      moved.push({ src, dst });
    }
  } catch (e) {
    for (const { dst } of moved) eraseQuiet(dst);
    throw e;
  }
  libraryRootUri = newRootUri;
  for (const { src } of moved) eraseQuiet(src);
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

/** Permanently delete a record's stored file. Missing files are fine. */
export function eraseRecordFile(file: LibraryFile): void {
  try {
    const target = recordFile(file);
    if (target.exists) target.delete();
  } catch {
    // Best-effort: the catalog record is dropped either way by the caller.
  }
}

/** The stored File for a record (current library root). */
export function storedFileFor(record: LibraryFile): File {
  return recordFile(record);
}

/** Read a record's stored bytes whole (backup); null when missing. */
export async function readStoredBytes(record: LibraryFile): Promise<Uint8Array | null> {
  const target = recordFile(record);
  if (!target.exists) return null;
  try {
    return await readFileBytes(target, 512 * 1024 * 1024);
  } catch {
    return null;
  }
}

/** Write bytes as a stored file (backup restore), returning the File. */
export async function writeStoredFile(
  storedName: string,
  toTrash: boolean,
  bytes: Uint8Array,
): Promise<File> {
  ensureDirs();
  const dir = toTrash ? trashDir() : libraryDir();
  const dest = new File(dir, storedName);
  if (dest.exists) dest.delete();
  dest.create();
  await dest.write(bytes);
  return dest;
}

/** Open a stored file in the platform viewer (external app on Android). */
export async function openRecordFile(file: LibraryFile): Promise<void> {
  const target = recordFile(file);
  if (!target.exists) {
    throw new Error('فایل روی گوشی پیدا نشد.');
  }
  await target.preview();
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
  return picked.map((file) => ({ uri: file.uri, name: file.name || baseName(file.uri) }));
}

/** Collect files under a picked directory, depth-first, capped. */
export function collectFiles(dir: Directory): File[] {
  const out: File[] = [];
  const walk = (current: Directory, depth: number): void => {
    if (out.length >= MAX_FOLDER_FILES) return;
    let items: (File | Directory)[];
    try {
      items = current.list();
    } catch {
      return;
    }
    for (const item of items) {
      if (out.length >= MAX_FOLDER_FILES) return;
      if (item instanceof Directory) {
        if (depth < MAX_FOLDER_DEPTH) walk(item, depth + 1);
      } else if (item instanceof File) {
        out.push(item);
      }
    }
  };
  walk(dir, 0);
  return out;
}

/** System file picker for a single ZIP backup. Returns null when cancelled. */
export async function pickBackupFile(): Promise<PickedSource | null> {
  const result = await File.pickFileAsync({ multipleFiles: false, mimeTypes: ['application/zip'] });
  if (result.canceled) return null;
  const picked = result.result as File;
  if (!picked || !picked.uri) return null;
  return { uri: picked.uri, name: picked.name || baseName(picked.uri) };
}

/** System folder picker; returns every file inside it (capped), or null when cancelled. */
export async function pickFolderFiles(): Promise<PickedSource[] | null> {
  const dir = await Directory.pickDirectoryAsync();
  if (!dir) return null;
  const files = collectFiles(dir);
  if (files.length === 0) return [];
  return files.map((file) => ({ uri: file.uri, name: file.name || baseName(file.uri) }));
}

// --- content sampling for detection -------------------------------------------

const TEXT_PREFIX_BYTES = 256 * 1024;
const PDF_PREFIX_BYTES = 4 * 1024 * 1024;
const OFFICE_MAX_BYTES = 64 * 1024 * 1024;
const TEXT_SUFFIXES: readonly string[] = ['.txt', '.md', '.csv', '.json', '.log'];
const OFFICE_SUFFIXES: readonly string[] = ['.docx', '.pptx', '.odt', '.odp'];

/** Read up to `maxBytes` from the start of a file, in chunks. */
export async function readFileBytes(file: File, maxBytes: number): Promise<Uint8Array> {
  const handle = file.open(FileMode.ReadOnly);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const want = Math.min(64 * 1024, maxBytes - total);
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
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * A small text sample of a stored file for content detection: plain
 * text start, PDF /Title + first streams, or Office title + body.
 * '' when the file has no readable text layer. Never throws.
 */
export async function sampleTextFor(file: File, name: string): Promise<string> {
  const ext = extensionOf(name);
  try {
    if (TEXT_SUFFIXES.includes(ext)) {
      const bytes = await readFileBytes(file, TEXT_PREFIX_BYTES);
      return decodeUtf8Lenient(bytes).slice(0, 4000);
    }
    if (ext === '.pdf') {
      const bytes = await readFileBytes(file, PDF_PREFIX_BYTES);
      return pdfSampleText(bytes);
    }
    if (OFFICE_SUFFIXES.includes(ext)) {
      const bytes = await readFileBytes(file, OFFICE_MAX_BYTES);
      return officeSampleText(bytes, ext);
    }
  } catch {
    return '';
  }
  return '';
}
