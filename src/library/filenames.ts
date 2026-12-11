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

/** Append `ext` (with dot, '' allowed) when `name` has no extension. */
export function ensureExtension(name: string, ext: string): string {
  if (extensionOf(name) || !ext) return name;
  return `${name}${ext.startsWith('.') ? ext : `.${ext}`}`;
}
