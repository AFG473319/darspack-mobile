/**
 * Stored-file naming helpers (pure).
 *
 * Display names stay exactly as the user picked them; the name written
 * into the library folder is generated: `<id>-<sanitized original>` so
 * two imports of the same name can never overwrite each other on disk.
 */

const ILLEGAL_RE = /[/\\:*?"<>|\u0000-\u001F\u007F]/g;
const MAX_STORED_NAME = 140;

/** Last path component of a picker/URI name, without trailing slashes. */
export function baseName(name: string): string {
  const trimmed = name.trim().replace(/\/+$/, '');
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] ?? trimmed;
}

/** Percent-decode a URI name component; undecodable text stays as-is. */
function decodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * File name carried by a URI: its last path segment, percent-decoded.
 * SAF tree/document URIs encode the whole path in that final segment
 * (`primary%3ADownload%2F…`), so a decoded segment is itself reduced
 * to its last component. Returns '' when the URI has no segment.
 */
export function nameFromUri(uri: string): string {
  const path = uri.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  const segment = path.split('/').pop() ?? '';
  const decoded = decodeUriComponent(segment);
  return decoded.includes('/') || decoded.includes('\\') ? baseName(decoded) : decoded;
}

/**
 * Whether a candidate name carries no real file name: empty, or a bare
 * media-store id (`content://…/file/12345`) left by content URIs whose
 * last segment is an opaque numeric identifier.
 */
export function isOpaqueFileName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed === '' || /^\d+$/.test(trimmed);
}

/**
 * Name for a picked file: the picker's display name when it has one,
 * otherwise the decoded name carried by its URI. Opaque URI ids never
 * become a record name; without any usable name the generic file name
 * is used.
 */
export function pickedFileName(displayName: string | null | undefined, uri: string): string {
  const explicit = typeof displayName === 'string' ? baseName(displayName) : '';
  if (explicit && !isOpaqueFileName(explicit)) return explicit;
  const fromUri = nameFromUri(uri);
  if (fromUri && !isOpaqueFileName(fromUri)) return fromUri;
  return 'فایل';
}

/**
 * Name for a file received through the system share sheet: the
 * payload's original name when present, otherwise the decoded name on
 * its URI. Only when neither carries a usable name does the generic
 * shared-file name (with `fallbackExtension`) stand in.
 */
export function shareIntakeName(
  originalName: unknown,
  uri: string,
  fallbackExtension: string,
  index: number,
): string {
  const fromPayload = typeof originalName === 'string' ? baseName(originalName) : '';
  if (fromPayload && !isOpaqueFileName(fromPayload)) return fromPayload;
  const fromUri = nameFromUri(uri);
  if (fromUri && !isOpaqueFileName(fromUri)) return fromUri;
  return `فایل اشتراکی ${index + 1}${fallbackExtension}`;
}

/**
 * Canonical name stored on a new record (picked, shared, or synced-in
 * file): the last path component of the source name, untouched beyond
 * that — spaces, dots, parentheses and ZWNJ all survive.
 */
export function recordNameFrom(name: string): string {
  return baseName(name) || 'فایل';
}

/**
 * A record's original (import-time) name: `originalName` when set, the
 * display `name` otherwise. The stored name is an internal on-disk
 * address and is never a substitute.
 */
export function originalNameOfRecord(record: {
  name: string;
  originalName?: string | null;
}): string {
  const original = typeof record.originalName === 'string' ? record.originalName.trim() : '';
  return original ? recordNameFrom(original) : recordNameFrom(record.name);
}

/**
 * Recovered original name for a record saved before `originalName`
 * existed: the stored name is `<id>-<sanitized original>`, so dropping
 * the id prefix recovers it — unless the stored name is the bare
 * `<id>-file` placeholder, in which case the display name stands.
 */
export function recoveredOriginalName(
  id: number,
  storedName: string | null | undefined,
  fallbackName: string,
): string {
  const prefix = `${id}-`;
  if (typeof storedName === 'string' && storedName.startsWith(prefix)) {
    const recovered = storedName.slice(prefix.length);
    if (recovered && recovered !== 'file') return recovered;
  }
  return fallbackName;
}

/**
 * Make an original file name safe to create inside the library folder:
 * strip path separators and characters Android/Windows forbid, collapse
 * whitespace, keep the extension, and cap the length. An empty result
 * falls back to a generic Persian name.
 */
export function sanitizeFileName(name: string): string {
  let clean = baseName(name)
    .replace(ILLEGAL_RE, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  if (!clean) return 'فایل';

  if (clean.length > MAX_STORED_NAME) {
    const dot = clean.lastIndexOf('.');
    const ext = dot > 0 ? clean.slice(dot) : '';
    const stem = dot > 0 ? clean.slice(0, dot) : clean;
    const room = Math.max(1, MAX_STORED_NAME - ext.length);
    clean = `${stem.slice(0, room)}${ext}`;
  }
  return clean;
}

/** Generated on-disk name for record `id`: unique by construction. */
export function storedNameFor(id: number, originalName: string): string {
  return `${id}-${sanitizeFileName(originalName)}`;
}

/** File name without its extension (the part suggestions are read from). */
export function stemOf(name: string): string {
  const clean = baseName(name);
  const dot = clean.lastIndexOf('.');
  return dot > 0 ? clean.slice(0, dot) : clean;
}

/** Extension including the dot ('' when none), lowercased. */
export function extensionOf(name: string): string {
  const clean = baseName(name);
  const dot = clean.lastIndexOf('.');
  return dot > 0 ? clean.slice(dot).toLowerCase() : '';
}

const MIME_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.rtf': 'application/rtf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.3gp': 'video/3gpp',
  '.txt': 'text/plain',
  '.md': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.zip': 'application/zip',
  '.rar': 'application/x-rar-compressed',
  '.7z': 'application/x-7z-compressed',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.epub': 'application/epub+zip',
  '.apk': 'application/vnd.android.package-archive',
};

/** MIME type for a file name's extension, or '' when not known. */
export function mimeTypeOf(name: string): string {
  return MIME_BY_EXTENSION[extensionOf(name)] ?? '';
}

/**
 * `name` when free, otherwise the first free name with ` (2)`, ` (3)`,
 * … inserted before the extension. Pure: existence is decided by the
 * caller's `exists` check.
 */
export function uniqueExportName(name: string, exists: (candidate: string) => boolean): string {
  if (!exists(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n += 1) {
    const candidate = `${stem} (${n})${ext}`;
    if (!exists(candidate)) return candidate;
  }
}

/** Append `ext` (with dot, '' allowed) when `name` has no extension. */
export function ensureExtension(name: string, ext: string): string {
  if (extensionOf(name) || !ext) return name;
  return `${name}${ext.startsWith('.') ? ext : `.${ext}`}`;
}

export interface UniqueBackupFileNameOptions {
  /** Names already present in the destination folder. */
  taken?: Iterable<string>;
  /**
   * Caller-supplied distinguishing token (letters, digits, `-`, `_`).
   * Included when usable so two exports in the same second differ even
   * before the destination is listed.
   */
  uniqueToken?: string;
}

function backupTimestamp(date: Date): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  const day = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const time = `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  return `${day}-${time}`;
}

function usableBackupToken(token: string | undefined): string {
  if (typeof token !== 'string') return '';
  return token.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16);
}

/**
 * Backup ZIP name for one export: `darspack-backup-YYYY-MM-DD-HHmmss.zip`
 * (UTC), with the caller's token when given. When `taken` names are
 * supplied, a taken candidate gains ` (2)`, ` (3)`, … before `.zip`, so
 * repeated exports never reuse a name the caller knows is present.
 */
export function uniqueBackupFileName(
  now: Date = new Date(),
  options: UniqueBackupFileNameOptions = {},
): string {
  const valid = now instanceof Date && !Number.isNaN(now.getTime());
  const token = usableBackupToken(options.uniqueToken);
  const stem = `darspack-backup${valid ? `-${backupTimestamp(now)}` : ''}${token ? `-${token}` : ''}`;
  const candidate = `${stem}.zip`;
  if (!options.taken) return candidate;
  const taken = new Set(options.taken);
  return uniqueExportName(candidate, (name) => taken.has(name));
}

/**
 * File name presented outside the library (system share sheet, saved
 * copy): the record's original name, sanitized for the destination and
 * completed with its extension when the original lost it. The stored
 * name only ever contributes that extension.
 */
export function exportFileName(record: {
  name: string;
  originalName?: string | null;
  storedName?: string | null;
}): string {
  const original = originalNameOfRecord(record);
  const ext =
    extensionOf(original) ||
    extensionOf(record.name) ||
    extensionOf(record.storedName ?? '');
  return ensureExtension(sanitizeFileName(original), ext);
}
