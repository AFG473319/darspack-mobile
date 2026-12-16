/**
 * Magic-byte MIME sniffing (تشخیص نوع فایل از بایت‌ها) for files whose
 * names carry no usable extension — Android pickers often hand over
 * names like `image:1000027361` from MediaStore, where extension-based
 * MIME lookup finds nothing and a direct-to-model file send would be
 * wrongly rejected. Only the signatures the file tool accepts are
 * recognized; everything else returns null.
 */

export function sniffMimeType(head: Uint8Array): string | null {
  if (head.length >= 4 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) {
    return 'application/pdf'; // %PDF
  }
  if (
    head.length >= 8 &&
    head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 &&
    head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return 'image/jpeg';
  }
  if (head.length >= 6) {
    const gif = String.fromCharCode(head[0] ?? 0, head[1] ?? 0, head[2] ?? 0, head[3] ?? 0, head[4] ?? 0, head[5] ?? 0);
    if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  }
  if (head.length >= 12) {
    const riff = String.fromCharCode(head[0] ?? 0, head[1] ?? 0, head[2] ?? 0, head[3] ?? 0);
    const form = String.fromCharCode(head[8] ?? 0, head[9] ?? 0, head[10] ?? 0, head[11] ?? 0);
    if (riff === 'RIFF' && form === 'WEBP') return 'image/webp';
  }
  return null;
}

const DIRECT_FILE_MIME_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

/** Whether a MIME type may be sent to a model as a direct file part. */
export function isSupportedDirectFileMime(mime: string): boolean {
  return DIRECT_FILE_MIME_TYPES.has(mime);
}

/**
 * Whether the head bytes look like SVG markup (`<svg` or an XML prolog
 * whose tag soup contains `<svg`). SVG is text, not a raster image:
 * it must never be sent as an `image/*` part, whatever the file name
 * extension says.
 */
export function isSvgHead(head: Uint8Array): boolean {
  if (!head || head.length === 0) return false;
  let text = '';
  const limit = Math.min(head.length, 1024);
  for (let i = 0; i < limit; i += 1) text += String.fromCharCode(head[i] ?? 0);
  const lowered = text.toLowerCase();
  const svgAt = lowered.indexOf('<svg');
  if (svgAt < 0) return false;
  // An XML prolog or comment may precede the root element; a bare
  // `<svg` near the start is markup either way. Require the tag to
  // start the document (after optional BOM/whitespace/prolog).
  const before = lowered.slice(0, svgAt).trim();
  return (
    before === '' ||
    svgAt <= 4 ||
    before.startsWith('\uFEFF') ||
    before.startsWith('<?xml') ||
    before.startsWith('<!doctype') ||
    before.startsWith('<!--')
  );
}

/** File extension (with dot) for a sniffed MIME type, or '' when unknown. */
export function extensionForMime(mime: string): string {
  switch (mime) {
    case 'application/pdf':
      return '.pdf';
    case 'image/png':
      return '.png';
    case 'image/jpeg':
      return '.jpg';
    case 'image/gif':
      return '.gif';
    case 'image/webp':
      return '.webp';
    default:
      return '';
  }
}
