import { describe, expect, it } from 'vitest';
import { extensionForMime, isSupportedDirectFileMime, isSvgHead, sniffMimeType } from './mimeSniff';

const bytes = (...values: number[]) => new Uint8Array(values);

describe('sniffMimeType', () => {
  it('recognizes PDF and common image signatures', () => {
    expect(sniffMimeType(bytes(0x25, 0x50, 0x44, 0x46, 0x2d))).toBe('application/pdf');
    expect(sniffMimeType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
    expect(sniffMimeType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffMimeType(new TextEncoder().encode('GIF89a...'))).toBe('image/gif');
    const webp = new Uint8Array(12);
    webp.set(new TextEncoder().encode('RIFF'), 0);
    webp.set(new TextEncoder().encode('WEBP'), 8);
    expect(sniffMimeType(webp)).toBe('image/webp');
  });

  it('returns null for unknown or short heads', () => {
    expect(sniffMimeType(bytes(1, 2, 3))).toBeNull();
    expect(sniffMimeType(new TextEncoder().encode('plain text here'))).toBeNull();
  });

  it('maps mime types back to extensions', () => {
    expect(extensionForMime('image/jpeg')).toBe('.jpg');
    expect(extensionForMime('application/zip')).toBe('');
  });
});

describe('direct file types and SVG heads', () => {
  it('accepts only the direct-file mime types', () => {
    for (const mime of ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
      expect(isSupportedDirectFileMime(mime)).toBe(true);
    }
    for (const mime of ['image/svg+xml', 'image/bmp', 'text/plain', 'application/zip', '']) {
      expect(isSupportedDirectFileMime(mime)).toBe(false);
    }
  });

  it('recognizes SVG markup at the head of a file', () => {
    const enc = new TextEncoder();
    expect(isSvgHead(enc.encode('<svg viewBox="0 0 1 1"></svg>'))).toBe(true);
    expect(isSvgHead(enc.encode('<?xml version="1.0"?>\n<svg></svg>'))).toBe(true);
    expect(isSvgHead(enc.encode('<!-- c --><svg></svg>'))).toBe(true);
    expect(isSvgHead(enc.encode('plain text mentioning <svg later'))).toBe(false);
    expect(isSvgHead(enc.encode('<html><body>not svg</body></html>'))).toBe(false);
    expect(isSvgHead(bytes(0x89, 0x50, 0x4e, 0x47))).toBe(false);
    expect(isSvgHead(new Uint8Array(0))).toBe(false);
  });
});
