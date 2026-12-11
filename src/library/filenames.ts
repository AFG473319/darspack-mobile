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
