/**
 * Two independent FNV-1a 32-bit hashes of a payload core rendered as
 * hex. Detects accidental damage (bit flips, truncation, partial
 * overwrites) in a stored slot; it is not a cryptographic signature
 * and does not authenticate contents.
 */
export function storagePayloadChecksum(core: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < core.length; i += 1) {
    const code = core.charCodeAt(i);
    a ^= code;
    a = Math.imul(a, 0x01000193);
    b ^= code;
    b = Math.imul(b, 0x01000193);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
