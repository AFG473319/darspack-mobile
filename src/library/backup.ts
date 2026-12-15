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
 *
 * Two shapes are offered. `writeBackupZip` streams store-only entries
 * to a caller-provided sink one chunk at a time, and `openBackup`
 * reads a backup through a small range reader, extracting entries
 * one at a time from the central directory — neither holds the whole
 * archive or every entry in memory. Entry sources yield their bytes
 * in chunks and can be opened twice (the writer measures each entry
 * before writing its header). `buildBackupZip` / `parseBackupZip`
 * keep the whole-archive signatures for callers that already hold
 * the bytes; they delegate to the same writer and extractor.
 */
import { strFromU8, strToU8 } from 'fflate';
import { parseCatalog, serializeCatalog } from './catalog';
import type { Catalog } from './catalog';
import {
  createBoundedInflater,
  findZipEocd,
  parseZipCentralDirectory,
  zipEntryDataOffset,
  type ZipEntryInfo,
} from './contentText';
import { parseTaskStore, serializeTaskStore } from '../planner/tasks';
import type { TaskStore } from '../planner/tasks';
import type { LibraryFile } from '../core/types';

export const BACKUP_FORMAT = 'darspack-mobile-backup';
export const BACKUP_VERSION = 1;

/** Largest whole backup ZIP accepted on restore. */
export const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
/** Largest single entry (uncompressed) allowed in a backup. */
export const MAX_BACKUP_ENTRY_BYTES = 512 * 1024 * 1024;
/** Largest summed uncompressed entry size allowed in a backup. */
export const MAX_BACKUP_TOTAL_BYTES = 1024 * 1024 * 1024;
/** Chunk size for streaming backup reads and writes. */
export const BACKUP_CHUNK_BYTES = 1024 * 1024;
/** Largest central directory read when opening a backup. */
export const MAX_BACKUP_CENTRAL_BYTES = 16 * 1024 * 1024;
/** Largest single metadata entry (manifest/catalog/tasks) read whole. */
export const MAX_BACKUP_METADATA_BYTES = 32 * 1024 * 1024;

const BACKUP_TOO_LARGE_MESSAGE = 'حجم پشتیبان بزرگ‌تر از حد مجاز است.';
const BACKUP_UNREADABLE_MESSAGE = 'این فایل یک پشتیبان خوانا نیست.';
const BACKUP_SIZE_CHANGED_MESSAGE = 'اندازهٔ فایل هنگام ساخت پشتیبان تغییر کرد.';

/** Error message used to signal a cancelled backup operation (never shown). */
export const BACKUP_CANCELLED = 'darspack.backupcancelled';

/** Cooperative cancellation token for streaming backup operations. */
export interface BackupCancelToken {
  cancelled: boolean;
}

function checkBackupToken(token: BackupCancelToken | undefined): void {
  if (token?.cancelled) throw new Error(BACKUP_CANCELLED);
}

function assertWithinBudget(
  uncompressedSize: number,
  runningTotal: number,
  maxEntryBytes: number,
  maxTotalBytes: number,
): void {
  if (uncompressedSize > maxEntryBytes || runningTotal + uncompressedSize > maxTotalBytes) {
    throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  }
}

/**
 * Reject a set of declared entry sizes when any single entry exceeds
 * MAX_BACKUP_ENTRY_BYTES or the summed size exceeds
 * MAX_BACKUP_TOTAL_BYTES.
 */
export function assertBackupEntriesWithinBudget(
  entries: readonly { uncompressedSize: number }[],
): void {
  let total = 0;
  for (const entry of entries) {
    assertEntryWithinBudget(entry.uncompressedSize, total);
    total += entry.uncompressedSize;
  }
}

function assertEntryWithinBudget(uncompressedSize: number, runningTotal: number): void {
  assertWithinBudget(uncompressedSize, runningTotal, MAX_BACKUP_ENTRY_BYTES, MAX_BACKUP_TOTAL_BYTES);
}

function resolveCap(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function resolveChunkBytes(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return BACKUP_CHUNK_BYTES;
  return Math.min(Math.trunc(value), 16 * 1024 * 1024);
}

// --- CRC-32 (ZIP polynomial, incremental) ------------------------------------

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function updateCrc(state: number, data: Uint8Array): number {
  let crc = state;
  for (let i = 0; i < data.length; i += 1) {
    crc = (CRC_TABLE[(crc ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return crc >>> 0;
}

/** CRC-32 of `data` (the ZIP/checksum value, unsigned). */
export function crc32(data: Uint8Array): number {
  return (updateCrc(0xffffffff, data) ^ 0xffffffff) >>> 0;
}

// --- streaming writer ----------------------------------------------------------

/** Destination for streamed backup bytes (a temp file, a folder file, …). */
export interface BackupChunkSink {
  write(chunk: Uint8Array): Promise<void> | void;
}

/**
 * One entry's bytes as a re-openable chunk source. `open()` must
 * yield the same bytes on every call: the writer reads the entry
 * once to measure it (size + CRC for the header) and once to write.
 */
export interface BackupEntrySource {
  readonly size?: number;
  open(): AsyncIterable<Uint8Array>;
}

/** A chunk source over bytes already in memory, sliced to `chunkBytes`. */
export function byteChunkSource(
  bytes: Uint8Array,
  chunkBytes: number = BACKUP_CHUNK_BYTES,
): BackupEntrySource {
  const step = resolveChunkBytes(chunkBytes);
  return {
    size: bytes.length,
    async *open(): AsyncIterable<Uint8Array> {
      for (let offset = 0; offset < bytes.length; offset += step) {
        yield bytes.subarray(offset, offset + step);
      }
    },
  };
}

export interface BackupWriteOptions {
  tasks?: TaskStore;
  token?: BackupCancelToken;
  chunkBytes?: number;
  createdAt?: Date;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

export interface ParsedBackup {
  catalog: Catalog;
  /** storedName → bytes, for every file entry present in the ZIP. */
  files: Map<string, Uint8Array>;
  missing: number;
  /** Planner tasks carried by the backup, or null when it has none. */
  tasks: TaskStore | null;
}

export interface BackupManifest {
  format: string;
  version: number;
  createdAt: string;
  files: Array<{ storedName: string; trashed: boolean }>;
}

const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_VERSION = 20;
const MAX_BACKUP_ENTRIES = 0xfffe;

interface CentralRecord {
  nameBytes: Uint8Array;
  crc: number;
  size: number;
  localOffset: number;
  time: number;
  date: number;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const valid = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date(0);
  const year = Math.min(2107, Math.max(1980, valid.getUTCFullYear()));
  const dosDate = ((year - 1980) << 9) | ((valid.getUTCMonth() + 1) << 5) | valid.getUTCDate();
  const dosTime =
    (valid.getUTCHours() << 11) | (valid.getUTCMinutes() << 5) | (valid.getUTCSeconds() >> 1);
  return { time: dosTime, date: dosDate };
}

function localHeader(record: CentralRecord): Uint8Array {
  const bytes = new Uint8Array(30);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, ZIP_VERSION, true);
  view.setUint16(6, ZIP_FLAG_UTF8, true);
  view.setUint16(8, 0, true); // store
  view.setUint16(10, record.time, true);
  view.setUint16(12, record.date, true);
  view.setUint32(14, record.crc, true);
  view.setUint32(18, record.size, true);
  view.setUint32(22, record.size, true);
  view.setUint16(26, record.nameBytes.length, true);
  view.setUint16(28, 0, true);
  return bytes;
}

function centralHeader(record: CentralRecord): Uint8Array {
  const bytes = new Uint8Array(46);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, ZIP_VERSION, true);
  view.setUint16(6, ZIP_VERSION, true);
  view.setUint16(8, ZIP_FLAG_UTF8, true);
  view.setUint16(10, 0, true); // store
  view.setUint16(12, record.time, true);
  view.setUint16(14, record.date, true);
  view.setUint32(16, record.crc, true);
  view.setUint32(20, record.size, true);
  view.setUint32(24, record.size, true);
  view.setUint16(28, record.nameBytes.length, true);
  view.setUint32(42, record.localOffset, true);
  return bytes;
}

/**
 * Stream a store-only backup ZIP to `sink`, chunk by chunk. Entry
 * bytes are read twice (measure, then write) and never held whole
 * by this function. On any throw the archive in the sink is partial
 * and belongs to the caller to discard.
 */
export async function writeBackupZip(
  catalog: Catalog,
  readEntry: (record: LibraryFile) => Promise<BackupEntrySource | null> | BackupEntrySource | null,
  sink: BackupChunkSink,
  opts: BackupWriteOptions = {},
): Promise<{ included: number; missing: number; archiveBytes: number }> {
  const token = opts.token;
  const chunkBytes = resolveChunkBytes(opts.chunkBytes);
  const maxEntryBytes = resolveCap(opts.maxEntryBytes, MAX_BACKUP_ENTRY_BYTES);
  const maxTotalBytes = resolveCap(opts.maxTotalBytes, MAX_BACKUP_TOTAL_BYTES);
  const createdAt =
    opts.createdAt instanceof Date && !Number.isNaN(opts.createdAt.getTime())
      ? opts.createdAt
      : new Date();
  const { time, date } = dosDateTime(createdAt);

  let archiveBytes = 0;
  let totalBytes = 0;
  const centrals: CentralRecord[] = [];

  const emit = async (bytes: Uint8Array): Promise<void> => {
    if (bytes.length === 0) return;
    await sink.write(bytes);
    archiveBytes += bytes.length;
  };

  const emitChunked = async (bytes: Uint8Array): Promise<void> => {
    for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
      checkBackupToken(token);
      await emit(bytes.subarray(offset, offset + chunkBytes));
    }
  };

  const writeEntry = async (name: string, source: BackupEntrySource): Promise<void> => {
    checkBackupToken(token);
    if (centrals.length >= MAX_BACKUP_ENTRIES) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
    const nameBytes = strToU8(name);
    if (nameBytes.length > 0xffff) throw new Error(BACKUP_TOO_LARGE_MESSAGE);

    // First pass: size, CRC, and the entry/total budgets, enforced as
    // the bytes stream past rather than after reading the whole entry.
    let size = 0;
    let crcState = 0xffffffff;
    for await (const chunk of source.open()) {
      checkBackupToken(token);
      assertWithinBudget(size + chunk.length, totalBytes, maxEntryBytes, maxTotalBytes);
      crcState = updateCrc(crcState, chunk);
      size += chunk.length;
    }
    if (source.size !== undefined && source.size !== size) {
      throw new Error(BACKUP_SIZE_CHANGED_MESSAGE);
    }
    const crc = (crcState ^ 0xffffffff) >>> 0;
    const localOffset = archiveBytes;
    if (localOffset > 0xfffffffe || size > 0xfffffffe) throw new Error(BACKUP_TOO_LARGE_MESSAGE);

    const record: CentralRecord = { nameBytes, crc, size, localOffset, time, date };
    await emit(localHeader(record));
    await emit(nameBytes);

    // Second pass: write the bytes, verifying the source is stable.
    let written = 0;
    let writtenCrcState = 0xffffffff;
    for await (const chunk of source.open()) {
      checkBackupToken(token);
      writtenCrcState = updateCrc(writtenCrcState, chunk);
      await emitChunked(chunk);
      written += chunk.length;
    }
    if (written !== size || ((writtenCrcState ^ 0xffffffff) >>> 0) !== crc) {
      throw new Error(BACKUP_SIZE_CHANGED_MESSAGE);
    }

    totalBytes += size;
    centrals.push(record);
  };

  const manifestFiles: BackupManifest['files'] = [];
  let included = 0;
  let missing = 0;
  for (const record of catalog.files) {
    const source = await readEntry(record);
    if (!source) {
      missing += 1;
      continue;
    }
    const storedName = record.storedName ?? `${record.id}-file`;
    await writeEntry(`files/${storedName}`, source);
    manifestFiles.push({ storedName, trashed: Boolean(record.deletedAt) });
    included += 1;
  }

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: createdAt.toISOString(),
    files: manifestFiles,
  };
  await writeEntry('manifest.json', byteChunkSource(strToU8(JSON.stringify(manifest, null, 2))));
  await writeEntry('catalog.json', byteChunkSource(strToU8(serializeCatalog(catalog))));
  if (opts.tasks) {
    await writeEntry('tasks.json', byteChunkSource(strToU8(serializeTaskStore(opts.tasks))));
  }

  const cdOffset = archiveBytes;
  if (cdOffset > 0xfffffffe) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  for (const record of centrals) {
    checkBackupToken(token);
    await emit(centralHeader(record));
    await emit(record.nameBytes);
  }
  const cdSize = archiveBytes - cdOffset;
  if (cdSize > 0xfffffffe) throw new Error(BACKUP_TOO_LARGE_MESSAGE);

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, centrals.length, true);
  eocdView.setUint16(10, centrals.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, cdOffset, true);
  await emit(eocd);
  return { included, missing, archiveBytes };
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Whole-archive form: build the backup ZIP in memory and return its
 * bytes. Delegates to `writeBackupZip` with a collecting sink, so
 * entries are still measured and written chunk by chunk.
 */
export async function buildBackupZip(
  catalog: Catalog,
  readBytes: (record: LibraryFile) => Promise<Uint8Array | null>,
  tasks?: TaskStore,
): Promise<{ bytes: Uint8Array; included: number; missing: number }> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const result = await writeBackupZip(
    catalog,
    async (record) => {
      const bytes = await readBytes(record);
      return bytes ? byteChunkSource(bytes) : null;
    },
    {
      write(chunk: Uint8Array): void {
        chunks.push(chunk);
        total += chunk.length;
      },
    },
    { tasks },
  );
  return { bytes: concatChunks(chunks, total), included: result.included, missing: result.missing };
}

// --- range-based reader ----------------------------------------------------------

/** Random-access reads over a backup archive (a file, or memory). */
export interface BackupRangeReader {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array> | Uint8Array;
}

/** A range reader over bytes already in memory. */
export function memoryBackupRangeReader(bytes: Uint8Array): BackupRangeReader {
  return {
    size: bytes.length,
    read(offset: number, length: number): Uint8Array {
      if (offset >= bytes.length || length <= 0) return new Uint8Array(0);
      return bytes.subarray(offset, Math.min(bytes.length, offset + length));
    },
  };
}

export interface BackupOpenOptions {
  token?: BackupCancelToken;
  chunkBytes?: number;
  maxArchiveBytes?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxMetadataBytes?: number;
  maxCentralBytes?: number;
}

interface ResolvedOpenOptions {
  token?: BackupCancelToken;
  chunkBytes: number;
  maxArchiveBytes: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxMetadataBytes: number;
  maxCentralBytes: number;
}

function resolveOpenOptions(opts: BackupOpenOptions): ResolvedOpenOptions {
  return {
    token: opts.token,
    chunkBytes: resolveChunkBytes(opts.chunkBytes),
    maxArchiveBytes: resolveCap(opts.maxArchiveBytes, MAX_BACKUP_BYTES),
    maxEntryBytes: resolveCap(opts.maxEntryBytes, MAX_BACKUP_ENTRY_BYTES),
    maxTotalBytes: resolveCap(opts.maxTotalBytes, MAX_BACKUP_TOTAL_BYTES),
    maxMetadataBytes: resolveCap(opts.maxMetadataBytes, MAX_BACKUP_METADATA_BYTES),
    maxCentralBytes: resolveCap(opts.maxCentralBytes, MAX_BACKUP_CENTRAL_BYTES),
  };
}

/** An opened backup: validated metadata plus per-entry extraction. */
export interface OpenBackup {
  catalog: Catalog;
  tasks: TaskStore | null;
  missing: number;
  manifest: BackupManifest;
  entries: readonly ZipEntryInfo[];
  extractEntry(
    info: ZipEntryInfo,
    sink: BackupChunkSink,
    token?: BackupCancelToken,
  ): Promise<number>;
  extractStoredFile(
    storedName: string,
    sink: BackupChunkSink,
    token?: BackupCancelToken,
  ): Promise<number | null>;
}

async function readExactly(
  reader: BackupRangeReader,
  offset: number,
  length: number,
  resolved: ResolvedOpenOptions,
): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  let total = 0;
  while (total < length) {
    checkBackupToken(resolved.token);
    const chunk = await reader.read(offset + total, Math.min(resolved.chunkBytes, length - total));
    if (chunk.length === 0) break;
    const take = Math.min(chunk.length, length - total);
    out.set(chunk.subarray(0, take), total);
    total += take;
  }
  if (total !== length) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  return out;
}

async function readCentralDirectory(
  reader: BackupRangeReader,
  resolved: ResolvedOpenOptions,
): Promise<ZipEntryInfo[]> {
  if (!Number.isFinite(reader.size) || reader.size < 0) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  if (reader.size > resolved.maxArchiveBytes) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  if (reader.size < 22) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const tailLength = Math.min(reader.size, 128 * 1024);
  const tail = await readExactly(reader, reader.size - tailLength, tailLength, resolved);
  const eocd = findZipEocd(tail, reader.size - tailLength);
  if (!eocd) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (eocd.cdSize > resolved.maxCentralBytes) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  if (eocd.cdOffset < 0 || eocd.cdOffset + eocd.cdSize > reader.size) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  const central = await readExactly(reader, eocd.cdOffset, eocd.cdSize, resolved);
  const entries = parseZipCentralDirectory(central);
  let total = 0;
  for (const entry of entries) {
    assertWithinBudget(entry.uncompressedSize, total, resolved.maxEntryBytes, resolved.maxTotalBytes);
    total += entry.uncompressedSize;
  }
  return entries;
}

async function extractEntryToSink(
  reader: BackupRangeReader,
  info: ZipEntryInfo,
  sink: BackupChunkSink,
  resolved: ResolvedOpenOptions,
): Promise<number> {
  checkBackupToken(resolved.token);
  if (info.uncompressedSize > resolved.maxEntryBytes) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  if (info.method !== 0 && info.method !== 8) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const header = await readExactly(reader, info.localOffset, 30, resolved);
  const headerLength = zipEntryDataOffset(header);
  if (headerLength === null) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const dataOffset = info.localOffset + headerLength;

  let written = 0;
  let crcState = 0xffffffff;
  const emit = async (chunk: Uint8Array): Promise<void> => {
    if (chunk.length === 0) return;
    crcState = updateCrc(crcState, chunk);
    written += chunk.length;
    await sink.write(chunk);
  };

  if (info.method === 0) {
    let remaining = info.compressedSize;
    let position = dataOffset;
    while (remaining > 0) {
      checkBackupToken(resolved.token);
      const chunk = await reader.read(position, Math.min(resolved.chunkBytes, remaining));
      if (chunk.length === 0) throw new Error(BACKUP_UNREADABLE_MESSAGE);
      await emit(chunk);
      position += chunk.length;
      remaining -= chunk.length;
    }
  } else {
    const inflater = createBoundedInflater(info.uncompressedSize);
    let remaining = info.compressedSize;
    let position = dataOffset;
    while (remaining > 0 && !inflater.exceeded) {
      checkBackupToken(resolved.token);
      const chunk = await reader.read(position, Math.min(64 * 1024, remaining));
      if (chunk.length === 0) break;
      position += chunk.length;
      remaining -= chunk.length;
      const produced = inflater.push(chunk, remaining === 0);
      for (const out of produced) {
        await emit(out);
      }
      if (inflater.exceeded) throw new Error(BACKUP_UNREADABLE_MESSAGE);
      if (inflater.failed) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
    if (inflater.failed) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }

  if (written !== info.uncompressedSize) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (((crcState ^ 0xffffffff) >>> 0) !== (info.crc32 >>> 0)) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  return written;
}

async function extractMetadataEntry(
  reader: BackupRangeReader,
  info: ZipEntryInfo,
  resolved: ResolvedOpenOptions,
): Promise<Uint8Array> {
  if (info.uncompressedSize > resolved.maxMetadataBytes) {
    throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  await extractEntryToSink(
    reader,
    info,
    {
      write(chunk: Uint8Array): void {
        if (total + chunk.length > resolved.maxMetadataBytes) {
          throw new Error(BACKUP_TOO_LARGE_MESSAGE);
        }
        chunks.push(chunk);
        total += chunk.length;
      },
    },
    resolved,
  );
  return concatChunks(chunks, total);
}

/**
 * Open a backup through a range reader: validate sizes from the
 * central directory, then read only the small metadata entries.
 * Stored files stay in the archive until `extractStoredFile` streams
 * one entry at a time to a sink.
 */
export async function openBackup(
  reader: BackupRangeReader,
  opts: BackupOpenOptions = {},
): Promise<OpenBackup> {
  const resolved = resolveOpenOptions(opts);
  const entries = await readCentralDirectory(reader, resolved);
  const byName = new Map<string, ZipEntryInfo>();
  for (const entry of entries) byName.set(entry.name, entry);

  const manifestInfo = byName.get('manifest.json');
  if (!manifestInfo) {
    throw new Error('این فایل پشتیبان درس‌پک نیست (manifest پیدا نشد).');
  }
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(strFromU8(await extractMetadataEntry(reader, manifestInfo, resolved))) as BackupManifest;
  } catch (e) {
    if (e instanceof Error && e.message === BACKUP_TOO_LARGE_MESSAGE) throw e;
    if (e instanceof Error && e.message === BACKUP_CANCELLED) throw e;
    if (e instanceof Error && e.message === BACKUP_UNREADABLE_MESSAGE) throw e;
    throw new Error('manifest پشتیبان خوانا نیست.');
  }
  if (manifest.format !== BACKUP_FORMAT) {
    throw new Error('این فایل پشتیبان درس‌پک نیست.');
  }

  const catalogInfo = byName.get('catalog.json');
  if (!catalogInfo) {
    throw new Error('فهرست کتابخانه داخل پشتیبان پیدا نشد.');
  }
  const catalog = parseCatalog(strFromU8(await extractMetadataEntry(reader, catalogInfo, resolved)));

  const tasksInfo = byName.get('tasks.json');
  const tasks = tasksInfo
    ? parseTaskStore(strFromU8(await extractMetadataEntry(reader, tasksInfo, resolved)))
    : null;

  let missing = 0;
  for (const record of catalog.files) {
    const storedName = record.storedName ?? `${record.id}-file`;
    if (!byName.has(`files/${storedName}`)) missing += 1;
  }

  const withToken = (token: BackupCancelToken | undefined): ResolvedOpenOptions =>
    token ? { ...resolved, token } : resolved;

  return {
    catalog,
    tasks,
    missing,
    manifest,
    entries,
    extractEntry: (info, sink, token) =>
      extractEntryToSink(reader, info, sink, withToken(token)),
    extractStoredFile: async (storedName, sink, token) => {
      const info = byName.get(`files/${storedName}`);
      if (!info) return null;
      return extractEntryToSink(reader, info, sink, withToken(token));
    },
  };
}

// --- whole-archive synchronous form ----------------------------------------------

function syncChunkSize(value: number): number {
  return resolveChunkBytes(value);
}

function extractEntrySync(
  bytes: Uint8Array,
  info: ZipEntryInfo,
  sink: BackupChunkSink,
  chunkBytes: number,
): number {
  if (info.uncompressedSize > MAX_BACKUP_ENTRY_BYTES) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  if (info.method !== 0 && info.method !== 8) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (info.localOffset < 0 || info.localOffset + 30 > bytes.length) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  const headerLength = zipEntryDataOffset(bytes.subarray(info.localOffset, info.localOffset + 30));
  if (headerLength === null) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const dataStart = info.localOffset + headerLength;
  const dataEnd = dataStart + info.compressedSize;
  if (dataEnd > bytes.length) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const data = bytes.subarray(dataStart, dataEnd);

  let written = 0;
  let crcState = 0xffffffff;
  const emit = (chunk: Uint8Array): void => {
    crcState = updateCrc(crcState, chunk);
    written += chunk.length;
    void sink.write(chunk);
  };

  if (info.method === 0) {
    const step = syncChunkSize(chunkBytes);
    for (let offset = 0; offset < data.length; offset += step) {
      emit(data.subarray(offset, offset + step));
    }
  } else {
    const inflater = createBoundedInflater(info.uncompressedSize);
    const SLICE_BYTES = 64 * 1024;
    if (data.length === 0) {
      inflater.push(data, true);
    } else {
      for (let offset = 0; offset < data.length; offset += SLICE_BYTES) {
        const end = Math.min(data.length, offset + SLICE_BYTES);
        for (const out of inflater.push(data.subarray(offset, end), end === data.length)) {
          emit(out);
        }
        if (inflater.exceeded || inflater.failed) break;
      }
    }
    if (inflater.exceeded || inflater.failed) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }

  if (written !== info.uncompressedSize) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (((crcState ^ 0xffffffff) >>> 0) !== (info.crc32 >>> 0)) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  return written;
}

function collectEntrySync(bytes: Uint8Array, info: ZipEntryInfo, chunkBytes: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  extractEntrySync(
    bytes,
    info,
    {
      write(chunk: Uint8Array): void {
        chunks.push(chunk);
        total += chunk.length;
      },
    },
    chunkBytes,
  );
  return concatChunks(chunks, total);
}

/**
 * Whole-archive form: parse a backup already held in memory. Entries
 * are still extracted one at a time from the central directory, so
 * only one entry's bytes are produced at a time while the returned
 * map is assembled.
 */
export function parseBackupZip(bytes: Uint8Array): ParsedBackup {
  if (bytes.length > MAX_BACKUP_BYTES) {
    throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  }
  const eocd = findZipEocd(bytes, 0);
  if (!eocd) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (eocd.cdOffset + eocd.cdSize > bytes.length) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const infos = parseZipCentralDirectory(bytes.subarray(eocd.cdOffset, eocd.cdOffset + eocd.cdSize));
  assertBackupEntriesWithinBudget(infos);

  const byName = new Map<string, ZipEntryInfo>();
  for (const info of infos) byName.set(info.name, info);

  const manifestInfo = byName.get('manifest.json');
  if (!manifestInfo) {
    throw new Error('این فایل پشتیبان درس‌پک نیست (manifest پیدا نشد).');
  }
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(strFromU8(collectEntrySync(bytes, manifestInfo, BACKUP_CHUNK_BYTES))) as BackupManifest;
  } catch (e) {
    if (e instanceof Error && e.message === BACKUP_UNREADABLE_MESSAGE) throw e;
    throw new Error('manifest پشتیبان خوانا نیست.');
  }
  if (manifest.format !== BACKUP_FORMAT) {
    throw new Error('این فایل پشتیبان درس‌پک نیست.');
  }

  const catalogInfo = byName.get('catalog.json');
  if (!catalogInfo) {
    throw new Error('فهرست کتابخانه داخل پشتیبان پیدا نشد.');
  }
  const catalog = parseCatalog(strFromU8(collectEntrySync(bytes, catalogInfo, BACKUP_CHUNK_BYTES)));

  const files = new Map<string, Uint8Array>();
  let missing = 0;
  for (const record of catalog.files) {
    const storedName = record.storedName ?? `${record.id}-file`;
    const info = byName.get(`files/${storedName}`);
    if (!info) {
      missing += 1;
      continue;
    }
    files.set(storedName, collectEntrySync(bytes, info, BACKUP_CHUNK_BYTES));
  }

  const tasksInfo = byName.get('tasks.json');
  const tasks = tasksInfo
    ? parseTaskStore(strFromU8(collectEntrySync(bytes, tasksInfo, BACKUP_CHUNK_BYTES)))
    : null;
  return { catalog, files, missing, tasks };
}
