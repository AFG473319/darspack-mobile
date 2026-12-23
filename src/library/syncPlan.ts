/**
 * LAN sync planning (همگام‌سازی) — pure diff of the local catalog
 * against a desktop sync manifest.
 *
 * Identity is the content hash (SHA-256, lowercase): one transfer unit
 * per hash, however many catalog rows share it. Planning only decides
 * what would move; nothing here touches disk or network.
 *
 * Merge rules:
 * - Downloads: hashes active on the desktop, not active here, and not
 *   in this device's trash. Uploads mirror that. A trashed hash on
 *   either side suppresses re-offering the file to that side, but
 *   deletions themselves never propagate — the other copy is untouched.
 * - Metadata for hashes active on both sides merges fill-blanks-only:
 *   a blank field takes the other side's value, two different
 *   non-blank values are a conflict (each side keeps its own), and
 *   tags merge by union. File names never merge.
 * - Files that cannot take part (no hash, no stored copy here,
 *   unavailable on the desktop) are reported as skipped, never guessed
 *   and never blocking the rest.
 */
import { matchKey } from '../core/normalize';
import { resolveKind, type FileKind, type LibraryFile } from '../core/types';
import { originalNameOfRecord } from './filenames';

/** Classification fields that travel with a synced file. */
export interface SyncMetaValues {
  subject: string | null;
  chapter: number | null;
  lesson: number | null;
  kind: FileKind | null;
  schoolYear: string | null;
  note: string;
  tags: string[];
}

/** One desktop library entry from the sync manifest (one per hash). */
export interface RemoteFile extends SyncMetaValues {
  sha256: string;
  /** Desktop row id used by the file-download endpoint. */
  id: number;
  name: string;
  size: number;
  /**
   * Whether `size` was declared by the desktop. A missing or invalid
   * size coerces to 0 with `sizeKnown: false`; that 0 is unknown, not a
   * known-empty file. Optional for literals that only carry positive
   * sizes: absent means known exactly when `size > 0`.
   */
  sizeKnown?: boolean;
  /** Whether the desktop copy is present for download. */
  available: boolean;
  importedAt: string | null;
}

/** A content hash the desktop side has deleted (suppression only). */
export interface RemoteTrashed {
  sha256: string;
  name: string;
  size: number;
  deletedAt: string;
}

export interface RemoteManifest {
  files: RemoteFile[];
  trashed: RemoteTrashed[];
}

export type SyncScalarField =
  | 'subject'
  | 'chapter'
  | 'lesson'
  | 'kind'
  | 'schoolYear'
  | 'note';

const SCALAR_FIELDS: readonly SyncScalarField[] = [
  'subject',
  'chapter',
  'lesson',
  'kind',
  'schoolYear',
  'note',
];

/** Blank-side fills for one direction; absent field = no fill. */
export interface MetaFill {
  subject?: string;
  chapter?: number;
  lesson?: number;
  kind?: FileKind;
  schoolYear?: string;
  note?: string;
  /** Tags the receiving side lacks (union merge). */
  addTags: string[];
}

export interface MetaConflict {
  field: SyncScalarField;
  /** Display text of this device's value. */
  localValue: string;
  /** Display text of the desktop value. */
  remoteValue: string;
}

/** Metadata merge plan for one hash active on both sides. */
export interface MetaMergeEntry {
  sha256: string;
  /** Local representative name (rows sharing a hash keep their own names). */
  name: string;
  /** Fill blanks on this device from the desktop values. */
  toLocal: MetaFill;
  /** Fill blanks on the desktop (sent back as a sync-meta record). */
  toRemote: MetaFill;
  /** This device's full record for the hash, for the sync-meta call. */
  remotePayload: SyncMetaRecord;
  conflicts: MetaConflict[];
}

/** Full local metadata record sent to the desktop sync-meta endpoint. */
export interface SyncMetaRecord extends SyncMetaValues {
  sha256: string;
}

export interface DownloadCandidate {
  sha256: string;
  remoteId: number;
  name: string;
  size: number;
  /** False when the manifest carried no usable size for this file. */
  sizeKnown: boolean;
  remote: RemoteFile;
}

export interface UploadCandidate {
  sha256: string;
  localId: number;
  name: string;
  size: number;
}

export type SkippedReason = 'no-hash' | 'missing-file' | 'unavailable';

export interface SkippedFile {
  sha256: string | null;
  name: string;
  side: 'local' | 'remote';
  reason: SkippedReason;
}

export interface NameDifference {
  sha256: string;
  localName: string;
  remoteName: string;
}

export interface SyncPlan {
  downloads: DownloadCandidate[];
  uploads: UploadCandidate[];
  metadata: MetaMergeEntry[];
  /** Every conflict across the metadata entries, flattened. */
  conflicts: Array<MetaConflict & { sha256: string; name: string }>;
  skipped: SkippedFile[];
  /** Same content under different names (reported only; names never merge). */
  sameContentDifferentName: NameDifference[];
  downloadBytes: number;
  /** Downloads whose declared size is unknown (excluded from `downloadBytes`). */
  downloadUnknownSizeCount: number;
  uploadBytes: number;
  /** Hashes with at least one fill towards this device. */
  metaToLocalCount: number;
  /** Hashes with at least one fill towards the desktop. */
  metaToRemoteCount: number;
}

/** Confirmed execution input built from the preview selection. */
export interface SyncSelection {
  baseUrl: string;
  pin: string;
  downloads: DownloadCandidate[];
  uploads: UploadCandidate[];
  metadata: MetaMergeEntry[];
}

export interface SyncFailure {
  name: string;
  reason: string;
}

export interface SyncResult {
  downloaded: number;
  uploaded: number;
  /** Hashes whose local record gained at least one filled field/tag. */
  metaLocal: number;
  /** Hashes where the desktop applied at least one filled field/tag. */
  metaRemote: number;
  failed: SyncFailure[];
  cancelled: boolean;
}

export interface SyncProgress {
  label: string;
  done: number;
  total: number;
  currentName: string | null;
}

/** Byte cap for a download whose declared size is unknown. */
export const MAX_SYNC_UNKNOWN_SIZE_DOWNLOAD_BYTES = 32 * 1024 * 1024;

/** Whether a remote entry's declared size can be trusted as exact. */
export function downloadSizeKnown(value: {
  size: number;
  sizeKnown?: boolean;
}): boolean {
  return value.sizeKnown ?? value.size > 0;
}

export interface DownloadWriteGuard {
  /**
   * Exact byte count for the file writer. Present for every known
   * declared size, including a known 0; absent only when the size is
   * unknown, where `maxBytes` bounds the transfer instead.
   */
  expectedBytes?: number;
  /** Upper bound enforced while the body is read. */
  maxBytes: number;
}

/**
 * Writer/download guard for one download candidate: a known size
 * (0 included) must arrive exactly, an unknown size is capped at
 * `MAX_SYNC_UNKNOWN_SIZE_DOWNLOAD_BYTES` rather than left unbounded.
 */
export function downloadWriteGuardFor(
  candidate: Pick<DownloadCandidate, 'size' | 'sizeKnown'>,
): DownloadWriteGuard {
  if (candidate.sizeKnown) {
    return { expectedBytes: candidate.size, maxBytes: candidate.size };
  }
  return { maxBytes: MAX_SYNC_UNKNOWN_SIZE_DOWNLOAD_BYTES };
}

export interface SyncBudgetLimits {
  maxAggregateDownloadBytes?: number;
  maxAggregateUploadBytes?: number;
  maxDownloadFileBytes?: number;
  maxUploadFileBytes?: number;
  /** Free bytes on the device, when known. */
  freeBytes?: number;
}

export interface SyncBudgetAssessment {
  ok: boolean;
  downloadBytes: number;
  uploadBytes: number;
  unknownSizeDownloadCount: number;
  unknownSizeDownloadNames: string[];
  overDownloadFileNames: string[];
  overUploadFileNames: string[];
  overAggregateDownloadBytes: number;
  overAggregateUploadBytes: number;
  insufficientFreeSpace: boolean;
}

function saneBudgetLimit(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

/**
 * Check a plan — or a confirmed selection subset, which has the same
 * `downloads`/`uploads` shape — against aggregate and per-file byte
 * budgets and, when supplied, the device's free space. Declared sizes
 * are summed as known totals; downloads with an unknown size are
 * listed separately and make the budget unverifiable whenever any
 * download limit or the free-space check is in force.
 */
export function assessSyncBudget(
  input: {
    downloads: readonly DownloadCandidate[];
    uploads: readonly UploadCandidate[];
  },
  limits: SyncBudgetLimits = {},
): SyncBudgetAssessment {
  const maxAggregateDownload = saneBudgetLimit(limits.maxAggregateDownloadBytes);
  const maxAggregateUpload = saneBudgetLimit(limits.maxAggregateUploadBytes);
  const maxDownloadFile = saneBudgetLimit(limits.maxDownloadFileBytes);
  const maxUploadFile = saneBudgetLimit(limits.maxUploadFileBytes);
  const freeBytes = saneBudgetLimit(limits.freeBytes);

  let downloadBytes = 0;
  const unknownSizeDownloadNames: string[] = [];
  const overDownloadFileNames: string[] = [];
  for (const candidate of input.downloads) {
    if (candidate.sizeKnown) {
      const size = Math.max(0, candidate.size);
      downloadBytes += size;
      if (maxDownloadFile !== undefined && size > maxDownloadFile) {
        overDownloadFileNames.push(candidate.name);
      }
    } else {
      unknownSizeDownloadNames.push(candidate.name);
    }
  }

  let uploadBytes = 0;
  const overUploadFileNames: string[] = [];
  for (const candidate of input.uploads) {
    const size = Math.max(0, candidate.size);
    uploadBytes += size;
    if (maxUploadFile !== undefined && size > maxUploadFile) {
      overUploadFileNames.push(candidate.name);
    }
  }

  const overAggregateDownloadBytes =
    maxAggregateDownload !== undefined && downloadBytes > maxAggregateDownload
      ? downloadBytes - maxAggregateDownload
      : 0;
  const overAggregateUploadBytes =
    maxAggregateUpload !== undefined && uploadBytes > maxAggregateUpload
      ? uploadBytes - maxAggregateUpload
      : 0;
  const insufficientFreeSpace = freeBytes !== undefined && downloadBytes > freeBytes;
  const downloadBudgetInForce =
    maxAggregateDownload !== undefined ||
    maxDownloadFile !== undefined ||
    freeBytes !== undefined;

  return {
    ok:
      overAggregateDownloadBytes === 0 &&
      overAggregateUploadBytes === 0 &&
      overDownloadFileNames.length === 0 &&
      overUploadFileNames.length === 0 &&
      !insufficientFreeSpace &&
      !(downloadBudgetInForce && unknownSizeDownloadNames.length > 0),
    downloadBytes,
    uploadBytes,
    unknownSizeDownloadCount: unknownSizeDownloadNames.length,
    unknownSizeDownloadNames,
    overDownloadFileNames,
    overUploadFileNames,
    overAggregateDownloadBytes,
    overAggregateUploadBytes,
    insufficientFreeSpace,
  };
}

/** Normalized content hash ('' when the record has none). */
export function normalizeHash(hash: string | null | undefined): string {
  return typeof hash === 'string' ? hash.trim().toLowerCase() : '';
}

/** The classification values of a local record. */
export function metaValuesOfFile(file: LibraryFile): SyncMetaValues {
  return {
    subject: file.subject ?? null,
    chapter: file.chapter ?? null,
    lesson: file.lesson ?? null,
    kind: file.kind ?? null,
    schoolYear: file.schoolYear ?? null,
    note: file.note ?? '',
    tags: file.tags ?? [],
  };
}

function isBlankField(field: SyncScalarField, value: unknown): boolean {
  if (field === 'note') return typeof value !== 'string' || !value.trim();
  if (field === 'subject' || field === 'schoolYear') {
    return typeof value !== 'string' || !value.trim();
  }
  return value === null || value === undefined;
}

function sameValue(field: SyncScalarField, a: unknown, b: unknown): boolean {
  if (field === 'subject') return matchKey(String(a)) === matchKey(String(b));
  if (field === 'kind') return resolveKind(a) === resolveKind(b);
  if (field === 'chapter' || field === 'lesson') return a === b;
  return String(a).trim() === String(b).trim();
}

function displayValue(field: SyncScalarField, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (field === 'kind') return resolveKind(value) ?? String(value);
  return String(value);
}

function tagKeys(tags: readonly string[]): Set<string> {
  const keys = new Set<string>();
  for (const tag of tags) {
    if (typeof tag === 'string' && tag.trim()) keys.add(matchKey(tag));
  }
  return keys;
}

function addedTags(
  ownTags: readonly string[],
  otherTags: readonly string[],
): string[] {
  const own = tagKeys(ownTags);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of otherTags) {
    if (typeof tag !== 'string' || !tag.trim()) continue;
    const key = matchKey(tag);
    if (!key || own.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/** Whether a fill would change anything on the receiving side. */
export function fillIsEmpty(fill: MetaFill): boolean {
  return (
    fill.addTags.length === 0 &&
    fill.subject === undefined &&
    fill.chapter === undefined &&
    fill.lesson === undefined &&
    fill.kind === undefined &&
    fill.schoolYear === undefined &&
    fill.note === undefined
  );
}

interface PairMerge {
  toLocal: MetaFill;
  toRemote: MetaFill;
  conflicts: MetaConflict[];
}

function mergePair(local: SyncMetaValues, remote: SyncMetaValues): PairMerge {
  const toLocal: MetaFill = { addTags: [] };
  const toRemote: MetaFill = { addTags: [] };
  const conflicts: MetaConflict[] = [];
  for (const field of SCALAR_FIELDS) {
    const localValue = local[field];
    const remoteValue = remote[field];
    const localBlank = isBlankField(field, localValue);
    const remoteBlank = isBlankField(field, remoteValue);
    if (localBlank && !remoteBlank) {
      (toLocal as unknown as Record<string, unknown>)[field] = remoteValue;
    } else if (remoteBlank && !localBlank) {
      (toRemote as unknown as Record<string, unknown>)[field] = localValue;
    } else if (!localBlank && !remoteBlank && !sameValue(field, localValue, remoteValue)) {
      conflicts.push({
        field,
        localValue: displayValue(field, localValue),
        remoteValue: displayValue(field, remoteValue),
      });
    }
  }
  toLocal.addTags = addedTags(local.tags, remote.tags);
  toRemote.addTags = addedTags(remote.tags, local.tags);
  return { toLocal, toRemote, conflicts };
}

/**
 * Apply a planned fill to one local record. Fill-blanks-only: a
 * non-blank local value is never overwritten, tags merge by union.
 * Returns the same record when nothing changes.
 */
export function applyMetaFillLocal(file: LibraryFile, fill: MetaFill): LibraryFile {
  const next: LibraryFile = { ...file };
  let changed = false;
  const fillValues = fill as unknown as Record<string, unknown>;
  const writable = next as unknown as Record<string, unknown>;
  for (const field of SCALAR_FIELDS) {
    const value = fillValues[field];
    if (value === undefined) continue;
    if (!isBlankField(field, next[field])) continue;
    writable[field] = value;
    changed = true;
  }
  if (fill.addTags.length > 0) {
    const merged = [...(next.tags ?? [])];
    const keys = tagKeys(merged);
    for (const tag of fill.addTags) {
      const key = matchKey(tag);
      if (key && !keys.has(key)) {
        keys.add(key);
        merged.push(tag);
        changed = true;
      }
    }
    if (changed && merged.length > 0) next.tags = merged;
  }
  return changed ? next : file;
}

function filledScore(values: SyncMetaValues): number {
  let score = 0;
  for (const field of SCALAR_FIELDS) {
    if (!isBlankField(field, values[field])) score += 1;
  }
  return score + (values.tags.some((t) => t.trim()) ? 1 : 0);
}

/**
 * Representative row for a hash shared by several local rows: the most
 * completely classified available copy, then the lowest id — the same
 * deterministic pick the desktop manifest makes.
 */
function representative(group: LibraryFile[], usableOnly: boolean): LibraryFile {
  const pool = usableOnly ? group.filter((f) => f.available !== false) : group;
  const candidates = pool.length > 0 ? pool : group;
  const first = candidates[0];
  if (!first) throw new Error('representative() needs at least one file');
  let best = first;
  let bestScore = -1;
  for (const file of candidates) {
    const score = filledScore(metaValuesOfFile(file));
    if (score > bestScore || (score === bestScore && file.id < best.id)) {
      best = file;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Union of the metadata across every local row sharing one hash: a
 * scalar keeps the representative's value when set, otherwise the
 * first non-blank value by row id; tags union across all rows.
 */
function unionLocalMeta(group: readonly LibraryFile[], rep: LibraryFile): SyncMetaValues {
  // Each row's values are read once up front (the field/tag passes
  // below would otherwise remap every row per scalar field).
  const paired = group
    .map((file) => ({ file, values: metaValuesOfFile(file) }))
    .sort((a, b) => a.file.id - b.file.id);
  const repValues = paired.find((entry) => entry.file === rep)?.values ?? metaValuesOfFile(rep);
  const unioned: SyncMetaValues = { ...repValues, tags: [] };
  const writable = unioned as unknown as Record<string, unknown>;
  for (const field of SCALAR_FIELDS) {
    if (!isBlankField(field, unioned[field])) continue;
    for (const entry of paired) {
      const value = entry.values[field];
      if (!isBlankField(field, value)) {
        writable[field] = value;
        break;
      }
    }
  }
  const seen = new Set<string>();
  for (const entry of paired) {
    for (const tag of entry.values.tags ?? []) {
      if (typeof tag !== 'string' || !tag.trim()) continue;
      const key = matchKey(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      unioned.tags.push(tag);
    }
  }
  return unioned;
}

/**
 * Sort by the match key of each item's name, computing each key once
 * (a comparator would renormalize both names on every comparison).
 * Ties keep their original order: the decorated sort is stable.
 */
function sortedByNameKey<T>(items: readonly T[], nameOf: (item: T) => string): T[] {
  const decorated = items.map((item) => ({ item, key: matchKey(nameOf(item)) }));
  decorated.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return decorated.map((entry) => entry.item);
}

/**
 * Diff the local catalog against a desktop manifest into a sync plan.
 * Local rows arrive with hashes already backfilled by the caller;
 * anything still hashless (or without a usable copy) lands in
 * `skipped` instead of the transfer lists.
 */
export function planSync(
  localFiles: readonly LibraryFile[],
  remote: RemoteManifest,
): SyncPlan {
  const localTrashedHashes = new Set<string>();
  const localByHash = new Map<string, LibraryFile[]>();
  const skipped: SkippedFile[] = [];

  for (const file of localFiles) {
    const hash = normalizeHash(file.hash);
    if (file.deletedAt) {
      if (hash) localTrashedHashes.add(hash);
      continue;
    }
    if (!hash) {
      skipped.push({ sha256: null, name: file.name, side: 'local', reason: 'no-hash' });
      continue;
    }
    const group = localByHash.get(hash);
    if (group) group.push(file);
    else localByHash.set(hash, [file]);
  }

  const remoteByHash = new Map<string, RemoteFile>();
  for (const entry of remote.files) {
    const hash = normalizeHash(entry.sha256);
    if (hash && !remoteByHash.has(hash)) remoteByHash.set(hash, entry);
  }
  const remoteTrashedHashes = new Set<string>();
  for (const entry of remote.trashed) {
    const hash = normalizeHash(entry.sha256);
    if (hash && !remoteByHash.has(hash)) remoteTrashedHashes.add(hash);
  }

  const downloads: DownloadCandidate[] = [];
  const uploads: UploadCandidate[] = [];
  const metadata: MetaMergeEntry[] = [];
  const conflicts: SyncPlan['conflicts'] = [];
  const sameContentDifferentName: NameDifference[] = [];
  let metaToLocalCount = 0;
  let metaToRemoteCount = 0;

  for (const [hash, remoteFile] of remoteByHash) {
    const localGroup = localByHash.get(hash);
    if (localGroup && localGroup.length > 0) {
      const localRep = representative(localGroup, false);
      const localMeta = unionLocalMeta(localGroup, localRep);
      const remoteMeta: SyncMetaValues = {
        subject: remoteFile.subject,
        chapter: remoteFile.chapter,
        lesson: remoteFile.lesson,
        kind: remoteFile.kind,
        schoolYear: remoteFile.schoolYear,
        note: remoteFile.note,
        tags: remoteFile.tags,
      };
      const pair = mergePair(localMeta, remoteMeta);
      const fillsLocal = !fillIsEmpty(pair.toLocal);
      const fillsRemote = !fillIsEmpty(pair.toRemote);
      if (fillsLocal || fillsRemote || pair.conflicts.length > 0) {
        if (fillsLocal) metaToLocalCount += 1;
        if (fillsRemote) metaToRemoteCount += 1;
        metadata.push({
          sha256: hash,
          name: localRep.name,
          toLocal: pair.toLocal,
          toRemote: pair.toRemote,
          remotePayload: { sha256: hash, ...localMeta },
          conflicts: pair.conflicts,
        });
        for (const conflict of pair.conflicts) {
          conflicts.push({ ...conflict, sha256: hash, name: localRep.name });
        }
      }
      const localImportName = originalNameOfRecord(localRep);
      if (matchKey(localImportName) !== matchKey(remoteFile.name)) {
        sameContentDifferentName.push({
          sha256: hash,
          localName: localRep.name,
          remoteName: remoteFile.name,
        });
      }
      continue;
    }
    if (localTrashedHashes.has(hash)) continue; // trashed here: not offered back
    if (!remoteFile.available || remoteFile.id < 1) {
      skipped.push({
        sha256: hash,
        name: remoteFile.name,
        side: 'remote',
        reason: 'unavailable',
      });
      continue;
    }
    downloads.push({
      sha256: hash,
      remoteId: remoteFile.id,
      name: remoteFile.name,
      size: remoteFile.size,
      sizeKnown: downloadSizeKnown(remoteFile),
      remote: remoteFile,
    });
  }

  for (const [hash, group] of localByHash) {
    if (remoteByHash.has(hash)) continue; // handled as metadata above
    if (remoteTrashedHashes.has(hash)) continue; // trashed there: not sent back
    // `representative(group, true)` picks an available row when one
    // exists and falls back to the full group only when none does, so
    // its result being unavailable is exactly the unusable case.
    const rep = representative(group, true);
    if (rep.available === false) {
      skipped.push({ sha256: hash, name: rep.name, side: 'local', reason: 'missing-file' });
      continue;
    }
    // The candidate name is the original name — the name the desktop
    // row will carry — not the local display rename.
    uploads.push({ sha256: hash, localId: rep.id, name: originalNameOfRecord(rep), size: rep.size });
  }

  const sortedDownloads = sortedByNameKey(downloads, (d) => d.name);
  const sortedUploads = sortedByNameKey(uploads, (u) => u.name);
  const sortedMetadata = sortedByNameKey(metadata, (m) => m.name);
  const sortedSkipped = sortedByNameKey(skipped, (s) => s.name);
  const sortedSameName = sortedByNameKey(sameContentDifferentName, (d) => d.localName);

  return {
    downloads: sortedDownloads,
    uploads: sortedUploads,
    metadata: sortedMetadata,
    conflicts,
    skipped: sortedSkipped,
    sameContentDifferentName: sortedSameName,
    downloadBytes: sortedDownloads.reduce(
      (sum, c) => sum + (c.sizeKnown ? Math.max(0, c.size) : 0),
      0,
    ),
    downloadUnknownSizeCount: sortedDownloads.filter((c) => !c.sizeKnown).length,
    uploadBytes: sortedUploads.reduce((sum, c) => sum + Math.max(0, c.size), 0),
    metaToLocalCount,
    metaToRemoteCount,
  };
}
