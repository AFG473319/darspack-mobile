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
import { matchKey } from '../core/normalize';
import type { LibraryFile } from '../core/types';
import {
  decodeUtf8Lenient,
  findZipEocd,
  inflateZipEntry,
  officeTextFromEntries,
  officeWantedParts,
  parseZipCentralDirectory,
  pdfSampleText,
  zipEntryDataOffset,
} from './contentText';
import {
  baseName,
  ensureExtension,
  extensionOf,
  mimeTypeOf,
  sanitizeFileName,
} from './filenames';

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
 * removes it again when the copy is cancelled.
 */
async function streamCopy(source: File, dest: File, token?: CancelToken): Promise<void> {
  if (dest.exists) dest.delete();
  dest.create();
  try {
    await copyOntoExistingFile(source, dest, token);
  } catch (e) {
    if (isImportCancelled(e)) eraseQuiet(dest);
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

/** URI of a record's stored copy (its on-device address). */
export function recordFileUri(file: LibraryFile): string {
  return recordFile(file).uri;
}

function mimeForRecord(file: LibraryFile, target: File): string | undefined {
  const mime =
    mimeTypeOf(file.name) ||
    mimeTypeOf(file.originalName ?? '') ||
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

/** Share a record's stored file through the system share sheet. */
export async function shareRecordFile(file: LibraryFile): Promise<void> {
  const target = recordFile(file);
  if (!target.exists) {
    throw new Error('فایل روی گوشی پیدا نشد.');
  }
  await shareFileUri(target.uri, mimeForRecord(file, target), file.name);
}

/**
 * ASCII-named copy of a stored file in the cache directory. Some
 * viewers and providers mishandle stored names with Persian text or
 * spaces, so the open/share fallback hands them this plain name.
 * Left in the cache (system-purgeable); never deleted right after
 * hand-off because the receiving app may still be reading it.
 */
async function cacheCopyOf(file: LibraryFile, source: File): Promise<File> {
  const ext = extensionOf(file.name) || extensionOf(file.originalName ?? '') || extensionOf(storedNameOf(file));
  const dest = new File(Paths.cache, `darspack-${file.id}-${Date.now()}${ext}`);
  await copyFileRobust(source, dest);
  return dest;
}

/**
 * Open a stored file in the platform viewer (external app on Android).
 *
 * The MIME type is passed explicitly: deriving it from the stored
 * file fails for some locations (SAF folders, Persian names), which
 * leaves Android with no app to open the file. When no viewer
 * handles the type, fall back to a plainly-named cache copy and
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
    const copy = await cacheCopyOf(file, target);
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
 * Downloads folder) under its display name, keeping the extension
 * from the stored name when the display name lost it. The picked
 * folder is a SAF `content://` tree on Android, so the destination
 * is created through the directory API and filled by streaming.
 */
export async function saveRecordToDirectory(file: LibraryFile, dirUri: string): Promise<File> {
  const source = recordFile(file);
  if (!source.exists) {
    throw new Error('فایل روی گوشی پیدا نشد.');
  }
  const ext =
    extensionOf(file.name) ||
    extensionOf(file.originalName ?? '') ||
    extensionOf(storedNameOf(file));
  const destName = ensureExtension(sanitizeFileName(file.name), ext);
  const mime = mimeTypeOf(destName) || mimeForRecord(file, source) || null;
  const dir = new Directory(dirUri);
  let dest: File;
  try {
    dest = dir.createFile(destName, mime);
  } catch {
    dest = new File(dir, destName);
    if (dest.exists) dest.delete();
    dest.create();
  }
  await copyOntoExistingFile(source, dest);
  if (source.size > 0 && dest.size > 0 && dest.size !== source.size) {
    throw new Error('کپی فایل کامل نشد؛ فضای کافی یا مجوز پوشه را بررسی کنید.');
  }
  return dest;
}

/**
 * Write in-memory bytes into a user-picked folder (a SAF `content://`
 * tree on Android, same contract as saveRecordToDirectory) under a
 * fixed name, replacing any existing file with that name.
 */
export async function writeBytesToDirectory(
  dirUri: string,
  name: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<File> {
  const dir = new Directory(dirUri);
  let dest: File;
  try {
    dest = dir.createFile(name, mimeType);
  } catch {
    dest = new File(dir, name);
    if (dest.exists) dest.delete();
    dest.create();
  }
  await dest.write(bytes);
  return dest;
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
const TEXT_SUFFIXES: readonly string[] = ['.txt', '.md', '.csv', '.json', '.log'];
const OFFICE_SUFFIXES: readonly string[] = ['.docx', '.pptx', '.odt', '.odp'];
// Tail window for the ZIP end-of-central-directory search (record +
// maximum comment + Zip64 locator).
const ZIP_TAIL_BYTES = 66000;
const MAX_ZIP_CENTRAL_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_ENTRY_COMPRESSED = 32 * 1024 * 1024;

/** Read up to `maxBytes` from the start of a file, in chunks. */
export async function readFileBytes(file: File, maxBytes: number, token?: CancelToken): Promise<Uint8Array> {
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
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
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
  const handle = file.open(FileMode.ReadOnly);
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
      if (token?.cancelled) throw new Error(IMPORT_CANCELLED);
      handle.offset = info.localOffset;
      const headerLen = zipEntryDataOffset(await handle.readBytes(30));
      if (headerLen === null) continue;
      handle.offset = info.localOffset + headerLen;
      const compressed = await handle.readBytes(info.compressedSize);
      const inflated = inflateZipEntry(compressed, info.method, info.uncompressedSize);
      if (inflated) entries.set(info.name, inflated);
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
      const bytes = await readFileBytes(file, TEXT_PREFIX_BYTES, token);
      return decodeUtf8Lenient(bytes).slice(0, 4000);
    }
    if (ext === '.pdf') {
      const bytes = await readFileBytes(file, PDF_PREFIX_BYTES, token);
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
const AI_TEXT_PREFIX_BYTES = 1024 * 1024;
const AI_PDF_PREFIX_BYTES = 16 * 1024 * 1024;

/** Clamp a caller-requested character budget to the supported range. */
export function clampReadChars(maxChars: number | undefined): number {
  if (typeof maxChars !== 'number' || !Number.isFinite(maxChars)) return AI_READ_DEFAULT_CHARS;
  return Math.max(1000, Math.min(AI_READ_MAX_CHARS, Math.trunc(maxChars)));
}

/**
 * A deeper text extraction than the import-time sample: larger PDF
 * prefix, larger plain-text prefix, and the same selective Office
 * parts with a bigger output budget. Bounded in every dimension;
 * `truncated` tells the caller more text exists. '' text with
 * truncated=false means no readable text layer (scans, images).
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
      const bytes = await readFileBytes(file, Math.min(size || AI_TEXT_PREFIX_BYTES, AI_TEXT_PREFIX_BYTES), token);
      const decoded = decodeUtf8Lenient(bytes);
      return {
        text: decoded.slice(0, budget),
        truncated: decoded.length > budget || size > bytes.length,
      };
    }
    if (ext === '.pdf') {
      const size = file.size;
      const bytes = await readFileBytes(file, Math.min(size || AI_PDF_PREFIX_BYTES, AI_PDF_PREFIX_BYTES), token);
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

// --- granted-folder access (system picker trees) -----------------------------
//
// Android scoped storage never exposes ungranted folders: the only
// entry point is the system picker (Directory.pickDirectoryAsync),
// which grants exactly one tree. Everything below addresses paths
// relative to that granted root, built segment-by-segment from the
// root Directory, so no caller-supplied path can escape it. A lost
// grant (reboot without a persistable grant, revoked in system
// settings) surfaces as a thrown list/read — callers map that to a
// re-pick request instead of retrying blindly.

/**
 * Split a model-supplied relative path into clean segments, or null
 * when it tries to escape the granted root ('..', absolute paths,
 * NUL bytes). Empty result = the root itself.
 */
export function sanitizeRelativePath(path: string): string[] | null {
  if (typeof path !== 'string' || path.includes('\0')) return null;
  const segments: string[] = [];
  for (const segment of path.split(/[\\/]+/)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return null;
    segments.push(segment);
  }
  return segments;
}

/** Directory at a granted-root-relative path (root when path is empty/invalid-free). */
export function externalDirAt(rootUri: string, relPath: string): Directory | null {
  const segments = sanitizeRelativePath(relPath);
  if (segments === null) return null;
  let dir = new Directory(rootUri);
  for (const segment of segments) dir = new Directory(dir, segment);
  return dir;
}

/** File at a granted-root-relative path; null for the root itself or an escaping path. */
export function externalFileAt(rootUri: string, relPath: string): File | null {
  const segments = sanitizeRelativePath(relPath);
  if (segments === null || segments.length === 0) return null;
  let dir = new Directory(rootUri);
  for (const segment of segments.slice(0, -1)) dir = new Directory(dir, segment);
  return new File(dir, segments[segments.length - 1] as string);
}

export interface ExternalEntry {
  /** Path relative to the granted root ('/'-joined). */
  path: string;
  name: string;
  type: 'file' | 'folder';
  size: number;
}

const MAX_EXTERNAL_VISITED = 2000;
const MAX_EXTERNAL_DEPTH = 4;

/** One folder level inside the granted tree. Throws when the grant is gone. */
export function listExternalDir(rootUri: string, relPath = ''): ExternalEntry[] {
  const dir = externalDirAt(rootUri, relPath);
  if (!dir) throw new Error('path escapes the granted folder');
  const prefix = sanitizeRelativePath(relPath) ?? [];
  const entries: ExternalEntry[] = [];
  for (const item of dir.list()) {
    const isFolder = item instanceof Directory;
    const name = item.name;
    const path = [...prefix, name].join('/');
    entries.push({ path, name, type: isFolder ? 'folder' : 'file', size: isFolder ? 0 : (item as File).size });
  }
  entries.sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1,
  );
  return entries;
}

/**
 * Bounded recursive name search inside the granted tree. Caps mirror
 * the folder-import caps (depth and visited entries) so a huge tree
 * cannot stall the chat; `capped` says the bounds were hit.
 */
export function searchExternalFiles(
  rootUri: string,
  query: string,
  maxResults = 100,
): { entries: ExternalEntry[]; capped: boolean } {
  const needle = matchKey(query);
  const limit = Math.max(1, Math.min(300, Math.trunc(maxResults) || 100));
  const out: ExternalEntry[] = [];
  let visited = 0;
  let capped = false;
  const walk = (dir: Directory, prefix: string[], depth: number): void => {
    if (capped) return;
    let items: (File | Directory)[];
    try {
      items = dir.list();
    } catch {
      capped = true; // grant lost mid-walk: report what we have
      return;
    }
    for (const item of items) {
      if (capped) return;
      visited += 1;
      if (visited > MAX_EXTERNAL_VISITED || out.length >= limit) {
        capped = true;
        return;
      }
      const path = [...prefix, item.name].join('/');
      if (item instanceof Directory) {
        if (matchKey(item.name).includes(needle)) {
          out.push({ path, name: item.name, type: 'folder', size: 0 });
        }
        if (depth < MAX_EXTERNAL_DEPTH) walk(item, [...prefix, item.name], depth + 1);
      } else if (matchKey(item.name).includes(needle)) {
        out.push({ path, name: item.name, type: 'file', size: item.size });
      }
    }
  };
  walk(new Directory(rootUri), [], 0);
  return { entries: out, capped };
}

/** Best-effort display name of a picker-granted root URI. */
export function externalRootName(rootUri: string): string {
  try {
    const decoded = decodeURIComponent(rootUri);
    const treePart = decoded.split('/tree/')[1] ?? decoded;
    const last = treePart.split('/').filter(Boolean).pop() ?? treePart;
    return last.includes(':') ? (last.split(':')[1] ?? last) : last;
  } catch {
    return 'پوشهٔ انتخاب‌شده';
  }
}
