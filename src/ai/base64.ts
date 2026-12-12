/**
 * Bytes → base64 for provider file parts (تبدیل بایت به base64).
 * React Native has no Buffer; chunk through String.fromCharCode so
 * multi-megabyte files never hit the argument-count limit.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  let out = '';
  for (let i = 0; i < binary.length; i += 3) {
    const a = binary.charCodeAt(i);
    const b = i + 1 < binary.length ? binary.charCodeAt(i + 1) : 0;
    const c = i + 2 < binary.length ? binary.charCodeAt(i + 2) : 0;
    out += ALPHABET[a >> 2];
    out += ALPHABET[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < binary.length ? ALPHABET[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < binary.length ? ALPHABET[c & 63] : '=';
  }
  return out;
}
