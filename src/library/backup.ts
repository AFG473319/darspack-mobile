/**
 * Library backup ZIP (پشتیبان کتابخانه).
 *
 * Layout mirroring the desktop backup's stored-names lesson — the
 * catalog inside points at the same stored names the ZIP carries, so
 * files and catalog always travel together:
 *
 *   manifest.json          format tag + file list
 *   catalog.json           the full metadata catalog (active + trash)
 *   tasks.json             the planner task store (when provided)
 *   files/<storedName>     each stored file's bytes
 *
 * Files the catalog lists but whose stored copy is gone are skipped
 * (reported by the caller), never fatal to the backup. Backups made
 * before the planner existed have no tasks.json and parse with
 * `tasks: null`; entries unknown to older builds are ignored.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { parseCatalog, serializeCatalog } from './catalog';
import type { Catalog } from './catalog';
import { parseTaskStore, serializeTaskStore } from '../planner/tasks';
import type { TaskStore } from '../planner/tasks';
import type { LibraryFile } from '../core/types';

export const BACKUP_FORMAT = 'darspack-mobile-backup';
export const BACKUP_VERSION = 1;

export interface ParsedBackup {
  catalog: Catalog;
  /** storedName → bytes, for every file entry present in the ZIP. */
  files: Map<string, Uint8Array>;
  missing: number;
  /** Planner tasks carried by the backup, or null when it has none. */
  tasks: TaskStore | null;
}

interface BackupManifest {
  format: string;
  version: number;
  createdAt: string;
  files: Array<{ storedName: string; trashed: boolean }>;
}

export async function buildBackupZip(
  catalog: Catalog,
  readBytes: (record: LibraryFile) => Promise<Uint8Array | null>,
  tasks?: TaskStore,
): Promise<{ bytes: Uint8Array; included: number; missing: number }> {
  const entries: Record<string, Uint8Array> = {};
  const manifestFiles: BackupManifest['files'] = [];
  let included = 0;
  let missing = 0;

  for (const record of catalog.files) {
    const storedName = record.storedName ?? `${record.id}-file`;
    const bytes = await readBytes(record);
    if (!bytes) {
      missing += 1;
      continue;
    }
    entries[`files/${storedName}`] = bytes;
    manifestFiles.push({ storedName, trashed: Boolean(record.deletedAt) });
    included += 1;
  }

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    files: manifestFiles,
  };
  entries['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  entries['catalog.json'] = strToU8(serializeCatalog(catalog));
  if (tasks) {
    entries['tasks.json'] = strToU8(serializeTaskStore(tasks));
  }

  // Level 0 (store): school PDFs are already compressed, and storing
  // keeps memory/CPU bounded for large libraries.
  return { bytes: zipSync(entries, { level: 0 }), included, missing };
}

export function parseBackupZip(bytes: Uint8Array): ParsedBackup {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error('این فایل یک پشتیبان خوانا نیست.');
  }

  const manifestBytes = entries['manifest.json'];
  if (!manifestBytes) {
    throw new Error('این فایل پشتیبان درس‌پک نیست (manifest پیدا نشد).');
  }
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(strFromU8(manifestBytes)) as BackupManifest;
  } catch {
    throw new Error('manifest پشتیبان خوانا نیست.');
  }
  if (manifest.format !== BACKUP_FORMAT) {
    throw new Error('این فایل پشتیبان درس‌پک نیست.');
  }

  const catalogBytes = entries['catalog.json'];
  if (!catalogBytes) {
    throw new Error('فهرست کتابخانه داخل پشتیبان پیدا نشد.');
  }
  const catalog = parseCatalog(strFromU8(catalogBytes));

  const files = new Map<string, Uint8Array>();
  let missing = 0;
  for (const record of catalog.files) {
    const storedName = record.storedName ?? `${record.id}-file`;
    const data = entries[`files/${storedName}`];
    if (data) files.set(storedName, data);
    else missing += 1;
  }

  const tasksBytes = entries['tasks.json'];
  const tasks = tasksBytes ? parseTaskStore(strFromU8(tasksBytes)) : null;
  return { catalog, files, missing, tasks };
}
