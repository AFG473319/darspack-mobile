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
 * archive or every entry in memory. Each file entry is measured once
 * before anything is emitted (size and CRC), so oversized or
 * unreadable entries are skipped and reported like missing ones and
 * the metadata, total, central-directory, and archive sizes are
 * preflighted against the same caps restore enforces; the emit pass
 * then re-reads the entry and its streamed CRC must agree with the
 * measured one, so a file changed mid-export fails the export
 * instead of leaving a torn entry. The local header carries a data
 * descriptor, so size and CRC are also written after the entry bytes.
 * `buildBackupZip` / `parseBackupZip` keep the whole-archive
 * signatures for callers that already hold the bytes; they delegate
 * to the same writer and extractor under the same caps.
 */
import { strFromU8, strToU8 } from 'fflate';
import { normalizeCatalog, parseCatalogDetailed, serializeCatalog } from './catalog';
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
/** Largest number of entries a backup archive may carry. */
export const MAX_BACKUP_ENTRIES = 0xfffe;

const BACKUP_TOO_LARGE_MESSAGE = 'حجم پشتیبان بزرگ‌تر از حد مجاز است.';
const BACKUP_UNREADABLE_MESSAGE = 'این فایل یک پشتیبان خوانا نیست.';

/** Over-cap message naming the part and by how much it exceeds its cap. */
function tooLargeDetail(part: string, projected: number, cap: number): string {
  return `${BACKUP_TOO_LARGE_MESSAGE} (${part}: ${projected}، سقف: ${cap}، اضافه: ${projected - cap})`;
}

function isBackupCancelledError(e: unknown): boolean {
  return e instanceof Error && e.message === BACKUP_CANCELLED;
}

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
 * One entry's bytes as a chunk source. `open()` may be called more
 * than once (a measuring pass, then the emit pass) and must yield the
 * same bytes each time, starting fresh; a declared `size`, when
 * present, must match them. A size of 0 reported by a provider that
 * cannot measure its files means "unknown" — omit the declared size
 * instead of declaring 0 for a non-empty entry.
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
  /**
   * Largest finished archive, headers and descriptors included.
   * Defaults to MAX_BACKUP_BYTES, the restore limit, so an export
   * never produces an archive this app would refuse to open.
   */
  maxArchiveBytes?: number;
  /**
   * Largest single metadata entry (manifest/catalog/tasks). Defaults
   * to MAX_BACKUP_METADATA_BYTES, the limit restore enforces when
   * reading each of them whole.
   */
  maxMetadataBytes?: number;
  /**
   * Largest central directory, headers and entry names included.
   * Defaults to MAX_BACKUP_CENTRAL_BYTES, the limit restore enforces
   * when reading the directory.
   */
  maxCentralBytes?: number;
  /**
   * Largest number of archive entries (files plus metadata).
   * Defaults to MAX_BACKUP_ENTRIES, the limit restore enforces when
   * reading the central directory.
   */
  maxEntries?: number;
}

export interface ParsedBackup {
  catalog: Catalog;
  /** storedName → bytes, for every file entry present in the ZIP. */
  files: Map<string, Uint8Array>;
  /** Catalog records with no `files/…` entry in the archive. */
  missing: number;
  /** Catalog entries dropped by tolerant parsing (see OpenBackup). */
  droppedRecords: number;
  /** Task entries dropped by tolerant parsing. */
  droppedTasks: number;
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
const ZIP_FLAG_DATA_DESCRIPTOR = 0x0008;
const ZIP_FLAG_ENCRYPTED = 0x0001;
const ZIP_DESCRIPTOR_SIG = 0x08074b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_RECORD_SIG = 0x06064b50;
const ZIP_VERSION = 20;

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

/**
 * Local header for one entry. CRC and sizes stay zero here: they are
 * only known once the entry has streamed past, so they are carried
 * by the data descriptor after the bytes and by the central header.
 */
function localHeader(record: CentralRecord): Uint8Array {
  const bytes = new Uint8Array(30);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, ZIP_VERSION, true);
  view.setUint16(6, ZIP_FLAG_UTF8 | ZIP_FLAG_DATA_DESCRIPTOR, true);
  view.setUint16(8, 0, true); // store
  view.setUint16(10, record.time, true);
  view.setUint16(12, record.date, true);
  view.setUint16(26, record.nameBytes.length, true);
  view.setUint16(28, 0, true);
  return bytes;
}

/** Data descriptor written after an entry's bytes (store: compressed = uncompressed). */
function dataDescriptor(record: CentralRecord): Uint8Array {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, ZIP_DESCRIPTOR_SIG, true);
  view.setUint32(4, record.crc, true);
  view.setUint32(8, record.size, true);
  view.setUint32(12, record.size, true);
  return bytes;
}

function centralHeader(record: CentralRecord): Uint8Array {
  const bytes = new Uint8Array(46);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, ZIP_VERSION, true);
  view.setUint16(6, ZIP_VERSION, true);
  // The local header carries a data descriptor, so the central
  // header records the same flag.
  view.setUint16(8, ZIP_FLAG_UTF8 | ZIP_FLAG_DATA_DESCRIPTOR, true);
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

export interface BackupWriteResult {
  included: number;
  /**
   * Records not carried as file entries: copies that were not found,
   * plus the skipped ones named in `skipped`.
   */
  missing: number;
  /**
   * Display names of catalog records whose stored copy existed (or
   * was claimed to exist) but was not written: oversized, unreadable,
   * size-inconsistent, or changed while being read. Each is also
   * counted in `missing`.
   */
  skipped: string[];
  archiveBytes: number;
}

/**
 * Stream a store-only backup ZIP to `sink`, chunk by chunk. Every
 * file entry is measured first (size and CRC, without emitting), so
 * oversized or unreadable entries are skipped and reported like
 * missing ones, and the metadata, total, central-directory, entry
 * count, and finished-archive sizes are preflighted against the
 * same caps restore enforces — all before a single file byte reaches
 * the sink. The emit pass then re-reads each entry; its streamed
 * size and CRC must agree with the measured ones, so a file changed
 * mid-export fails the export instead of leaving a torn entry whose
 * CRC matches the torn bytes. Budgets are still enforced while
 * streaming as a backstop. On any throw the archive in the sink is
 * partial and belongs to the caller to discard.
 */
export async function writeBackupZip(
  catalog: Catalog,
  readEntry: (record: LibraryFile) => Promise<BackupEntrySource | null> | BackupEntrySource | null,
  sink: BackupChunkSink,
  opts: BackupWriteOptions = {},
): Promise<BackupWriteResult> {
  const token = opts.token;
  const chunkBytes = resolveChunkBytes(opts.chunkBytes);
  const maxEntryBytes = resolveCap(opts.maxEntryBytes, MAX_BACKUP_ENTRY_BYTES);
  const maxTotalBytes = resolveCap(opts.maxTotalBytes, MAX_BACKUP_TOTAL_BYTES);
  const maxArchiveBytes = resolveCap(opts.maxArchiveBytes, MAX_BACKUP_BYTES);
  const maxMetadataBytes = resolveCap(opts.maxMetadataBytes, MAX_BACKUP_METADATA_BYTES);
  const maxCentralBytes = resolveCap(opts.maxCentralBytes, MAX_BACKUP_CENTRAL_BYTES);
  const maxEntries = Math.trunc(resolveCap(opts.maxEntries, MAX_BACKUP_ENTRIES));
  // The catalog `serializeCatalog` writes is the normalized one, so
  // the manifest and the entry list follow the same records.
  const effectiveCatalog = normalizeCatalog(catalog);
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
    // Checked before the sink sees the bytes, so the finished
    // archive (headers and descriptors included) can never pass
    // the restore limit.
    if (archiveBytes + bytes.length > maxArchiveBytes) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
    await sink.write(bytes);
    archiveBytes += bytes.length;
  };

  const emitChunked = async (bytes: Uint8Array): Promise<void> => {
    for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
      checkBackupToken(token);
      await emit(bytes.subarray(offset, offset + chunkBytes));
    }
  };

  const effectiveNameOf = (record: LibraryFile): string => record.storedName ?? `${record.id}-file`;

  interface PlannedEntry {
    record: LibraryFile;
    storedName: string;
    source: BackupEntrySource;
    size: number;
    crc: number;
  }

  // Classification pass: every entry is measured before a single byte
  // reaches the sink. A copy that is not found stays missing; a copy
  // that is oversized, unreadable, or inconsistent with its declared
  // size is skipped and named, so one bad stored file can never block
  // the whole backup.
  const planned: PlannedEntry[] = [];
  const skipped: string[] = [];
  let missing = 0;
  for (const record of effectiveCatalog.files) {
    checkBackupToken(token);
    const storedName = effectiveNameOf(record);
    const label = record.name || storedName;
    let source: BackupEntrySource | null;
    try {
      source = await readEntry(record);
    } catch (e) {
      if (isBackupCancelledError(e)) throw e;
      missing += 1;
      skipped.push(label);
      continue;
    }
    if (!source) {
      missing += 1;
      continue;
    }
    if (
      source.size !== undefined &&
      (!Number.isSafeInteger(source.size) || source.size < 0 || source.size > maxEntryBytes)
    ) {
      missing += 1;
      skipped.push(label);
      continue;
    }
    let measured = 0;
    let crcState = 0xffffffff;
    let unusable = false;
    try {
      for await (const chunk of source.open()) {
        checkBackupToken(token);
        measured += chunk.length;
        if (measured > maxEntryBytes) {
          unusable = true;
          break;
        }
        crcState = updateCrc(crcState, chunk);
      }
    } catch (e) {
      if (isBackupCancelledError(e)) throw e;
      unusable = true;
    }
    if (unusable || (source.size !== undefined && source.size !== measured)) {
      missing += 1;
      skipped.push(label);
      continue;
    }
    planned.push({
      record,
      storedName,
      source,
      size: measured,
      crc: (crcState ^ 0xffffffff) >>> 0,
    });
  }

  // The manifest lists every catalog record (included, missing, and
  // skipped alike) so restore can cross-check the three sets.
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: createdAt.toISOString(),
    files: effectiveCatalog.files.map((record) => ({
      storedName: effectiveNameOf(record),
      trashed: Boolean(record.deletedAt),
    })),
  };
  const metadataEntries: Array<{ name: string; bytes: Uint8Array }> = [
    { name: 'manifest.json', bytes: strToU8(JSON.stringify(manifest, null, 2)) },
    { name: 'catalog.json', bytes: strToU8(serializeCatalog(effectiveCatalog)) },
  ];
  if (opts.tasks) {
    metadataEntries.push({ name: 'tasks.json', bytes: strToU8(serializeTaskStore(opts.tasks)) });
  }
  for (const entry of metadataEntries) {
    if (entry.bytes.length > maxMetadataBytes) {
      throw new Error(tooLargeDetail(entry.name, entry.bytes.length, maxMetadataBytes));
    }
  }

  // Archive preflight: with every entry measured, the finished size
  // (local headers, data descriptors, central directory, end record)
  // is known exactly before any file byte is written.
  const localBytesOf = (nameLength: number, size: number): number => 30 + nameLength + size + 16;
  let projectedArchive = 22;
  let projectedTotal = 0;
  let projectedCentral = 0;
  for (const entry of planned) {
    const nameLength = strToU8(`files/${entry.storedName}`).length;
    projectedArchive += localBytesOf(nameLength, entry.size);
    projectedTotal += entry.size;
    projectedCentral += 46 + nameLength;
  }
  for (const entry of metadataEntries) {
    const nameLength = strToU8(entry.name).length;
    projectedArchive += localBytesOf(nameLength, entry.bytes.length);
    projectedTotal += entry.bytes.length;
    projectedCentral += 46 + nameLength;
  }
  projectedArchive += projectedCentral;
  const projectedEntries = planned.length + metadataEntries.length;
  if (projectedEntries > maxEntries) {
    throw new Error(tooLargeDetail('entries', projectedEntries, maxEntries));
  }
  if (projectedCentral > maxCentralBytes) {
    throw new Error(tooLargeDetail('central directory', projectedCentral, maxCentralBytes));
  }
  if (projectedTotal > maxTotalBytes) {
    throw new Error(tooLargeDetail('total', projectedTotal, maxTotalBytes));
  }
  if (projectedArchive > maxArchiveBytes) {
    throw new Error(tooLargeDetail('archive', projectedArchive, maxArchiveBytes));
  }

  const emitEntry = async (
    name: string,
    source: BackupEntrySource,
    expectedSize: number,
    expectedCrc: number,
    label: string,
    entryCap = maxEntryBytes,
  ): Promise<void> => {
    checkBackupToken(token);
    const nameBytes = strToU8(name);
    if (nameBytes.length > 0xffff) throw new Error(BACKUP_TOO_LARGE_MESSAGE);

    const localOffset = archiveBytes;
    if (localOffset > 0xfffffffe) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
    const record: CentralRecord = { nameBytes, crc: 0, size: 0, localOffset, time, date };
    await emit(localHeader(record));
    await emit(nameBytes);

    // Emit pass: the streamed size and CRC must agree with the
    // measured ones, so a file changed between the passes (or while
    // streaming) fails the export instead of producing a torn entry.
    let size = 0;
    let crcState = 0xffffffff;
    for await (const chunk of source.open()) {
      checkBackupToken(token);
      assertWithinBudget(size + chunk.length, totalBytes, entryCap, maxTotalBytes);
      crcState = updateCrc(crcState, chunk);
      await emitChunked(chunk);
      size += chunk.length;
      if (size > 0xfffffffe) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
    }
    if (size !== expectedSize || ((crcState ^ 0xffffffff) >>> 0) !== expectedCrc) {
      throw new Error(`محتوای فایل هنگام ساخت پشتیبان تغییر کرد: ${label}`);
    }
    record.crc = expectedCrc;
    record.size = size;
    await emit(dataDescriptor(record));

    totalBytes += size;
    centrals.push(record);
  };

  for (const entry of planned) {
    await emitEntry(
      `files/${entry.storedName}`,
      entry.source,
      entry.size,
      entry.crc,
      entry.record.name || entry.storedName,
    );
  }
  for (const entry of metadataEntries) {
    await emitEntry(
      entry.name,
      byteChunkSource(entry.bytes),
      entry.bytes.length,
      crc32(entry.bytes),
      entry.name,
      maxMetadataBytes,
    );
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
  return { included: planned.length, missing, skipped, archiveBytes };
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
 * bytes. Delegates to `writeBackupZip` with a collecting sink under
 * the same caps (the archive cap bounds the collected bytes), so
 * entries are still measured and written chunk by chunk.
 */
export async function buildBackupZip(
  catalog: Catalog,
  readBytes: (record: LibraryFile) => Promise<Uint8Array | null>,
  tasks?: TaskStore,
  opts: Omit<BackupWriteOptions, 'tasks'> = {},
): Promise<{ bytes: Uint8Array; included: number; missing: number; skipped: string[] }> {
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
    { ...opts, tasks },
  );
  return {
    bytes: concatChunks(chunks, total),
    included: result.included,
    missing: result.missing,
    skipped: result.skipped,
  };
}

// --- range-based reader ----------------------------------------------------------

/** Random-access reads over a backup archive (a file, or memory). */
export interface BackupRangeReader {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array> | Uint8Array;
  /**
   * Measure the archive by reading it, for providers that report a
   * size of 0 for non-empty files. Consulted only when `size` is 0.
   */
  probeSize?: () => Promise<number>;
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
  maxEntries?: number;
}

interface ResolvedOpenOptions {
  token?: BackupCancelToken;
  chunkBytes: number;
  maxArchiveBytes: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxMetadataBytes: number;
  maxCentralBytes: number;
  maxEntries: number;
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
    maxEntries: Math.trunc(resolveCap(opts.maxEntries, MAX_BACKUP_ENTRIES)),
  };
}

/** An opened backup: validated metadata plus per-entry extraction. */
export interface OpenBackup {
  catalog: Catalog;
  tasks: TaskStore | null;
  /** Catalog records with no `files/…` entry in the archive. */
  missing: number;
  /**
   * Catalog entries dropped by tolerant parsing (malformed records
   * that never reached the catalog). Restore accounting should count
   * these as failures alongside `missing`.
   */
  droppedRecords: number;
  /** Task entries dropped by tolerant parsing. */
  droppedTasks: number;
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

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A stored name inside a backup manifest: one plain file name, no path. */
function usableManifestStoredName(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  if (value.includes('/') || value.includes('\\')) return false;
  const trimmed = value.trim();
  if (trimmed === '.' || trimmed === '..') return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

const MANIFEST_UNREADABLE_MESSAGE = 'manifest پشتیبان خوانا نیست.';

/**
 * Parse and validate a backup manifest. The format tag and version
 * must both be ones this build supports; anything else is rejected
 * instead of being read as an empty or foreign backup.
 */
function parseBackupManifest(text: string): BackupManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error(MANIFEST_UNREADABLE_MESSAGE);
  }
  if (!isRecordValue(raw)) throw new Error(MANIFEST_UNREADABLE_MESSAGE);
  if (raw.format !== BACKUP_FORMAT) {
    throw new Error('این فایل پشتیبان درس‌پک نیست.');
  }
  if (raw.version !== BACKUP_VERSION) {
    throw new Error('این نسخهٔ پشتیبان پشتیبانی نمی‌شود.');
  }
  if (raw.createdAt !== undefined && typeof raw.createdAt !== 'string') {
    throw new Error(MANIFEST_UNREADABLE_MESSAGE);
  }
  if (!Array.isArray(raw.files)) throw new Error(MANIFEST_UNREADABLE_MESSAGE);
  const seen = new Set<string>();
  for (const entry of raw.files as unknown[]) {
    if (!isRecordValue(entry)) throw new Error(MANIFEST_UNREADABLE_MESSAGE);
    if (!usableManifestStoredName(entry.storedName) || typeof entry.trashed !== 'boolean') {
      throw new Error(MANIFEST_UNREADABLE_MESSAGE);
    }
    if (seen.has(entry.storedName)) throw new Error(MANIFEST_UNREADABLE_MESSAGE);
    seen.add(entry.storedName);
  }
  return raw as unknown as BackupManifest;
}

/**
 * Parse the catalog inside a backup; a corrupt catalog is fatal,
 * never an empty library. Records dropped by tolerant parsing are
 * counted (raw entries minus parsed records) so restore can surface
 * them as failures instead of silently restoring fewer files. Two
 * raw records claiming the same stored name are fatal: repairing the
 * second onto a generated name would point it at bytes that are not
 * in the archive while the shared entry belongs to the first.
 */
function parseBackupCatalog(text: string): { catalog: Catalog; droppedRecords: number } {
  if (!text.trim()) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const detailed = parseCatalogDetailed(text);
  if (detailed.corrupt) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  let droppedRecords = 0;
  try {
    const raw = JSON.parse(text) as unknown;
    if (isRecordValue(raw) && Array.isArray(raw.files)) {
      droppedRecords = Math.max(0, raw.files.length - detailed.catalog.files.length);
      const seen = new Set<string>();
      for (const entry of raw.files as unknown[]) {
        if (!isRecordValue(entry)) continue;
        const storedName = entry.storedName;
        if (typeof storedName === 'string' && storedName) {
          if (seen.has(storedName)) throw new Error(BACKUP_UNREADABLE_MESSAGE);
          seen.add(storedName);
        }
      }
    }
  } catch (e) {
    if (e instanceof Error && e.message === BACKUP_UNREADABLE_MESSAGE) throw e;
    // JSON.parse cannot fail here: the catalog parser already read it.
  }
  return { catalog: detailed.catalog, droppedRecords };
}

/** Parse the task store inside a backup; a corrupt store is fatal, never an empty one. */
function parseBackupTasks(text: string): { store: TaskStore; droppedTasks: number } {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  if (!isRecordValue(raw) || !Array.isArray(raw.tasks)) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const store = parseTaskStore(text);
  return { store, droppedTasks: Math.max(0, raw.tasks.length - store.tasks.length) };
}

/**
 * Cross-check the three name sets of an opened backup: the manifest,
 * the catalog, and the `files/…` entries. Every manifest name must
 * be a catalog record with a matching trashed flag, every file entry
 * must be listed in the manifest, and a catalog record absent from
 * the manifest must be one of the counted missing entries (older
 * manifests list only the files they carry). Returns the missing
 * count: catalog records with no entry in the archive.
 */
function crossCheckBackupSets(
  manifest: BackupManifest,
  catalog: Catalog,
  entryNames: ReadonlySet<string>,
): number {
  const byStoredName = new Map<string, LibraryFile>();
  for (const record of catalog.files) {
    const storedName = record.storedName ?? `${record.id}-file`;
    if (byStoredName.has(storedName)) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    byStoredName.set(storedName, record);
  }
  const manifestNames = new Set<string>();
  for (const file of manifest.files) {
    manifestNames.add(file.storedName);
    const record = byStoredName.get(file.storedName);
    if (!record || Boolean(record.deletedAt) !== file.trashed) {
      throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
  }
  for (const name of entryNames) {
    if (!name.startsWith('files/')) continue;
    if (!manifestNames.has(name.slice('files/'.length))) {
      throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
  }
  let missing = 0;
  for (const storedName of byStoredName.keys()) {
    if (!entryNames.has(`files/${storedName}`)) missing += 1;
  }
  return missing;
}

/**
 * Structural checks over the parsed central directory: the entry
 * count must match the directory claim, names must be unique and
 * plain relative paths, methods supported, and every declared size
 * inside the budgets. Anything ambiguous is rejected here, before
 * any entry bytes are trusted.
 */
function validateBackupEntries(
  entries: readonly ZipEntryInfo[],
  opts: {
    totalEntries: number;
    archiveSize: number;
    cdOffset: number;
    cdSize: number;
    eocdOffset?: number;
    commentLength?: number;
    hasZip64LocatorGap: boolean;
    maxEntryBytes: number;
    maxTotalBytes: number;
    maxEntries: number;
  },
): void {
  if (entries.length > opts.maxEntries) {
    throw new Error(tooLargeDetail('entries', entries.length, opts.maxEntries));
  }
  if (opts.totalEntries !== entries.length) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (opts.eocdOffset !== undefined) {
    const cdEnd = opts.cdOffset + opts.cdSize;
    if (cdEnd > opts.eocdOffset) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    if (opts.commentLength !== undefined && opts.eocdOffset + 22 + opts.commentLength !== opts.archiveSize) {
      throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
    if (opts.eocdOffset - cdEnd > 0 && !opts.hasZip64LocatorGap) {
      throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
  }
  const seen = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    if (!entry.name || seen.has(entry.name)) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    seen.add(entry.name);
    if (
      entry.name.startsWith('/') ||
      entry.name.includes('\\') ||
      entry.name.split('/').some((segment) => segment === '..' || segment === '.')
    ) {
      throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
    for (const ch of entry.name) {
      const code = ch.codePointAt(0) ?? 0;
      if (code <= 0x1f || code === 0x7f) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
    if (entry.method !== 0 && entry.method !== 8) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    if ((entry.flags & ZIP_FLAG_ENCRYPTED) !== 0) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    if (
      !Number.isSafeInteger(entry.compressedSize) ||
      !Number.isSafeInteger(entry.uncompressedSize) ||
      !Number.isSafeInteger(entry.localOffset) ||
      entry.compressedSize < 0 ||
      entry.uncompressedSize < 0 ||
      entry.localOffset < 0
    ) {
      throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
    if (entry.method === 0 && entry.compressedSize !== entry.uncompressedSize) {
      throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
    assertWithinBudget(entry.uncompressedSize, total, opts.maxEntryBytes, opts.maxTotalBytes);
    total += entry.uncompressedSize;
  }
}

interface BackupEntryRange {
  localOffset: number;
  dataEnd: number;
}

/** Entry byte ranges must sit before the central directory and never overlap. */
function assertBackupEntryRanges(ranges: readonly BackupEntryRange[], cdOffset: number): void {
  const sorted = [...ranges].sort((a, b) => a.localOffset - b.localOffset);
  let previousEnd = 0;
  for (const range of sorted) {
    if (range.dataEnd > cdOffset || range.localOffset < previousEnd) {
      throw new Error(BACKUP_UNREADABLE_MESSAGE);
    }
    previousEnd = Math.max(previousEnd, range.dataEnd);
  }
}

/**
 * Compare a local header against its central entry. With a data
 * descriptor the local CRC/sizes are zero by design and only the
 * method is compared; saturated (Zip64) local fields are skipped.
 */
function assertLocalHeaderMatches(entry: ZipEntryInfo, header: Uint8Array): void {
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const flags = view.getUint16(6, true);
  if ((flags & ZIP_FLAG_ENCRYPTED) !== 0) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (view.getUint16(8, true) !== entry.method) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if ((flags & ZIP_FLAG_DATA_DESCRIPTOR) !== 0) return;
  const crc = view.getUint32(14, true);
  const compressed = view.getUint32(18, true);
  const uncompressed = view.getUint32(22, true);
  if (crc !== 0xffffffff && crc !== entry.crc32) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (compressed !== 0xffffffff && compressed !== entry.compressedSize) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  if (uncompressed !== 0xffffffff && uncompressed !== entry.uncompressedSize) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
}

/** Archive size for bounds checks: the probed size when the provider reports 0. */
async function effectiveArchiveSize(
  reader: BackupRangeReader,
): Promise<number> {
  if (reader.size > 0) return reader.size;
  if (reader.probeSize) {
    try {
      const probed = await reader.probeSize();
      if (Number.isFinite(probed) && probed >= 0) return probed;
    } catch {
      // Fall through: a size that cannot be probed is unreadable.
    }
  }
  return reader.size;
}

/**
 * Whether the gap before the end record holds a well-formed Zip64
 * locator and record whose entry count and directory location agree
 * with the end record's own claims.
 */
async function zip64GapIsValid(
  reader: BackupRangeReader,
  resolved: ResolvedOpenOptions,
  eocd: { cdOffset: number; cdSize: number; totalEntries: number; eocdOffset?: number },
): Promise<boolean> {
  if (eocd.eocdOffset === undefined || eocd.eocdOffset < 20) return false;
  try {
    const locator = await readExactly(reader, eocd.eocdOffset - 20, 20, resolved);
    const locatorView = new DataView(locator.buffer, locator.byteOffset, locator.byteLength);
    if (locatorView.getUint32(0, true) !== ZIP64_LOCATOR_SIG) return false;
    const recordOffset = Number(locatorView.getBigUint64(8, true));
    if (!Number.isSafeInteger(recordOffset) || recordOffset < 0 || recordOffset + 56 > eocd.eocdOffset - 20) {
      return false;
    }
    const record = await readExactly(reader, recordOffset, 56, resolved);
    const recordView = new DataView(record.buffer, record.byteOffset, record.byteLength);
    if (recordView.getUint32(0, true) !== ZIP64_RECORD_SIG) return false;
    const recordSize = Number(recordView.getBigUint64(4, true));
    if (!Number.isSafeInteger(recordSize) || recordOffset + recordSize + 12 > eocd.eocdOffset - 20) {
      return false;
    }
    return (
      Number(recordView.getBigUint64(32, true)) === eocd.totalEntries &&
      Number(recordView.getBigUint64(40, true)) === eocd.cdSize &&
      Number(recordView.getBigUint64(48, true)) === eocd.cdOffset
    );
  } catch {
    return false;
  }
}

async function readCentralDirectory(
  reader: BackupRangeReader,
  resolved: ResolvedOpenOptions,
): Promise<ZipEntryInfo[]> {
  const archiveSize = await effectiveArchiveSize(reader);
  if (!Number.isFinite(archiveSize) || archiveSize < 0) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  if (archiveSize > resolved.maxArchiveBytes) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  if (archiveSize < 22) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const tailLength = Math.min(archiveSize, 128 * 1024);
  const tail = await readExactly(reader, archiveSize - tailLength, tailLength, resolved);
  const eocd = findZipEocd(tail, archiveSize - tailLength);
  if (!eocd) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  if (eocd.totalEntries > resolved.maxEntries) {
    throw new Error(tooLargeDetail('entries', eocd.totalEntries, resolved.maxEntries));
  }
  if (eocd.cdSize > resolved.maxCentralBytes) {
    throw new Error(tooLargeDetail('central directory', eocd.cdSize, resolved.maxCentralBytes));
  }
  if (eocd.cdOffset < 0 || eocd.cdOffset + eocd.cdSize > archiveSize) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  // A gap between the central directory and the end record is only
  // legitimate when it holds a valid Zip64 locator/record pair.
  let hasZip64LocatorGap = false;
  if (eocd.eocdOffset !== undefined && eocd.eocdOffset - (eocd.cdOffset + eocd.cdSize) > 0) {
    if (eocd.eocdOffset < 20) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    hasZip64LocatorGap = await zip64GapIsValid(reader, resolved, eocd);
  }
  const central = await readExactly(reader, eocd.cdOffset, eocd.cdSize, resolved);
  let entries: ZipEntryInfo[];
  try {
    entries = parseZipCentralDirectory(central, { strict: true });
  } catch {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  validateBackupEntries(entries, {
    totalEntries: eocd.totalEntries,
    archiveSize,
    cdOffset: eocd.cdOffset,
    cdSize: eocd.cdSize,
    eocdOffset: eocd.eocdOffset,
    commentLength: eocd.commentLength,
    hasZip64LocatorGap,
    maxEntryBytes: resolved.maxEntryBytes,
    maxTotalBytes: resolved.maxTotalBytes,
    maxEntries: resolved.maxEntries,
  });

  // Every local header must agree with its central entry (name and
  // method always; CRC and sizes unless a data descriptor or Zip64
  // placeholder says otherwise), and entry bytes must end before
  // the central directory without overlapping each other.
  const ranges: BackupEntryRange[] = [];
  for (const entry of entries) {
    const header = await readExactly(reader, entry.localOffset, 30, resolved);
    const headerLength = zipEntryDataOffset(header);
    if (headerLength === null) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    const nameLength = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint16(
      26,
      true,
    );
    const localName = strFromU8(await readExactly(reader, entry.localOffset + 30, nameLength, resolved));
    if (localName !== entry.name) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    assertLocalHeaderMatches(entry, header);
    ranges.push({ localOffset: entry.localOffset, dataEnd: entry.localOffset + headerLength + entry.compressedSize });
  }
  assertBackupEntryRanges(ranges, eocd.cdOffset);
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
  if (info.method === 0 && info.compressedSize !== info.uncompressedSize) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  const header = await readExactly(reader, info.localOffset, 30, resolved);
  const headerLength = zipEntryDataOffset(header);
  if (headerLength === null) throw new Error(BACKUP_UNREADABLE_MESSAGE);
  const dataOffset = info.localOffset + headerLength;

  let written = 0;
  let crcState = 0xffffffff;
  const emit = async (chunk: Uint8Array): Promise<void> => {
    if (chunk.length === 0) return;
    // A chunk that would pass the declared size is rejected before
    // the sink (often a file writer) ever sees it.
    if (written + chunk.length > info.uncompressedSize) throw new Error(BACKUP_UNREADABLE_MESSAGE);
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
  const manifest = parseBackupManifest(
    strFromU8(await extractMetadataEntry(reader, manifestInfo, resolved)),
  );

  const catalogInfo = byName.get('catalog.json');
  if (!catalogInfo) {
    throw new Error('فهرست کتابخانه داخل پشتیبان پیدا نشد.');
  }
  const parsedCatalog = parseBackupCatalog(
    strFromU8(await extractMetadataEntry(reader, catalogInfo, resolved)),
  );
  const catalog = parsedCatalog.catalog;
  const droppedRecords = parsedCatalog.droppedRecords;

  const tasksInfo = byName.get('tasks.json');
  const parsedTasks = tasksInfo
    ? parseBackupTasks(strFromU8(await extractMetadataEntry(reader, tasksInfo, resolved)))
    : null;
  const tasks = parsedTasks ? parsedTasks.store : null;
  const droppedTasks = parsedTasks ? parsedTasks.droppedTasks : 0;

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
    droppedRecords,
    droppedTasks,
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
  if (info.method === 0 && info.compressedSize !== info.uncompressedSize) {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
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
    if (written + chunk.length > info.uncompressedSize) throw new Error(BACKUP_UNREADABLE_MESSAGE);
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

function collectEntrySync(
  bytes: Uint8Array,
  info: ZipEntryInfo,
  chunkBytes: number,
  maxBytes: number = MAX_BACKUP_ENTRY_BYTES,
): Uint8Array {
  if (info.uncompressedSize > maxBytes) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
  const chunks: Uint8Array[] = [];
  let total = 0;
  extractEntrySync(
    bytes,
    info,
    {
      write(chunk: Uint8Array): void {
        if (total + chunk.length > maxBytes) throw new Error(BACKUP_TOO_LARGE_MESSAGE);
        chunks.push(chunk);
        total += chunk.length;
      },
    },
    chunkBytes,
  );
  return concatChunks(chunks, total);
}

/** Metadata entries are read whole, so they get the metadata cap in both parsers. */
function collectMetadataEntrySync(bytes: Uint8Array, info: ZipEntryInfo): Uint8Array {
  return collectEntrySync(bytes, info, BACKUP_CHUNK_BYTES, MAX_BACKUP_METADATA_BYTES);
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
  let hasZip64LocatorGap = false;
  if (eocd.eocdOffset !== undefined && eocd.eocdOffset - (eocd.cdOffset + eocd.cdSize) > 0) {
    if (eocd.eocdOffset < 20) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    hasZip64LocatorGap = view.getUint32(eocd.eocdOffset - 20, true) === ZIP64_LOCATOR_SIG;
  }
  let infos: ZipEntryInfo[];
  try {
    infos = parseZipCentralDirectory(bytes.subarray(eocd.cdOffset, eocd.cdOffset + eocd.cdSize), {
      strict: true,
    });
  } catch {
    throw new Error(BACKUP_UNREADABLE_MESSAGE);
  }
  validateBackupEntries(infos, {
    totalEntries: eocd.totalEntries,
    archiveSize: bytes.length,
    cdOffset: eocd.cdOffset,
    cdSize: eocd.cdSize,
    eocdOffset: eocd.eocdOffset,
    commentLength: eocd.commentLength,
    hasZip64LocatorGap,
    maxEntryBytes: MAX_BACKUP_ENTRY_BYTES,
    maxTotalBytes: MAX_BACKUP_TOTAL_BYTES,
    maxEntries: MAX_BACKUP_ENTRIES,
  });
  const ranges: BackupEntryRange[] = [];
  for (const info of infos) {
    if (info.localOffset + 30 > bytes.length) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    const header = bytes.subarray(info.localOffset, info.localOffset + 30);
    const headerLength = zipEntryDataOffset(header);
    if (headerLength === null) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    const nameLength = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint16(
      26,
      true,
    );
    if (info.localOffset + 30 + nameLength > bytes.length) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    const localName = strFromU8(bytes.subarray(info.localOffset + 30, info.localOffset + 30 + nameLength));
    if (localName !== info.name) throw new Error(BACKUP_UNREADABLE_MESSAGE);
    assertLocalHeaderMatches(info, header);
    ranges.push({
      localOffset: info.localOffset,
      dataEnd: info.localOffset + headerLength + info.compressedSize,
    });
  }
  assertBackupEntryRanges(ranges, eocd.cdOffset);

  const byName = new Map<string, ZipEntryInfo>();
  for (const info of infos) byName.set(info.name, info);

  const manifestInfo = byName.get('manifest.json');
  if (!manifestInfo) {
    throw new Error('این فایل پشتیبان درس‌پک نیست (manifest پیدا نشد).');
  }
  parseBackupManifest(strFromU8(collectMetadataEntrySync(bytes, manifestInfo)));

  const catalogInfo = byName.get('catalog.json');
  if (!catalogInfo) {
    throw new Error('فهرست کتابخانه داخل پشتیبان پیدا نشد.');
  }
  const parsedCatalog = parseBackupCatalog(strFromU8(collectMetadataEntrySync(bytes, catalogInfo)));
  const catalog = parsedCatalog.catalog;
  const droppedRecords = parsedCatalog.droppedRecords;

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
  const parsedTasks = tasksInfo
    ? parseBackupTasks(strFromU8(collectMetadataEntrySync(bytes, tasksInfo)))
    : null;
  const tasks = parsedTasks ? parsedTasks.store : null;
  const droppedTasks = parsedTasks ? parsedTasks.droppedTasks : 0;
  return { catalog, files, missing, droppedRecords, droppedTasks, tasks };
}
