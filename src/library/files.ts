/**
 * On-device file storage (expo-file-system).
 *
 * Layout inside the app's document directory:
 *   darspack/library/<storedName>   active files
 *   darspack/trash/<storedName>     trashed files (restorable)
 *
 * Imports copy the picked/shared file into the library; the original is
 * never touched. Opening a file hands it to the platform viewer.
 */
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import type { LibraryFile } from '../core/types';
import { baseName } from './filenames';

const MAX_FOLDER_FILES = 500;
const MAX_FOLDER_DEPTH = 4;

export function libraryDir(): Directory {
  return new Directory(Paths.document, 'darspack', 'library');
}

export function trashDir(): Directory {
  return new Directory(Paths.document, 'darspack', 'trash');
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

function recordFile(file: LibraryFile): File {
  const dir = file.deletedAt ? trashDir() : libraryDir();
  return new File(dir, storedNameOf(file));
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

/**
 * Stream-copy fallback for sources the native copy cannot handle
 * (some SAF content:// providers): read the source through a read-only
 * handle and write the destination in chunks, so large files are never
 * held in memory whole.
 */
async function streamCopy(source: File, dest: File): Promise<void> {
  if (dest.exists) dest.delete();
  dest.create();
  const sourceHandle = source.open(FileMode.ReadOnly);
  const destHandle = dest.open(FileMode.WriteOnly);
  try {
    for (;;) {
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
}

/** Copy a picked/shared source file into the library under `storedName`. */
export async function copyIntoLibrary(sourceUri: string, storedName: string): Promise<File> {
  ensureDirs();
  const source = new File(sourceUri);
  const dest = new File(libraryDir(), storedName);
  try {
    await source.copy(dest);
  } catch {
    await streamCopy(source, dest);
  }
  if (!dest.exists) {
    throw new Error('کپی فایل در کتابخانه ذخیره نشد.');
  }
  return dest;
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

/** System folder picker; returns every file inside it (capped), or null when cancelled. */
export async function pickFolderFiles(): Promise<PickedSource[] | null> {
  const dir = await Directory.pickDirectoryAsync();
  if (!dir) return null;
  const files = collectFiles(dir);
  if (files.length === 0) return [];
  return files.map((file) => ({ uri: file.uri, name: file.name || baseName(file.uri) }));
}
