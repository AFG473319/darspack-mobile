import { beforeEach, describe, expect, it, vi } from 'vitest';

import { originalNameOfRecord, recordNameFrom, storedNameFor } from './filenames';
import { planSync } from './syncPlan';
import {
  MAX_MANIFEST_FILES,
  MAX_MANIFEST_TAGS,
  MAX_MANIFEST_TEXT,
  MAX_MANIFEST_TRASHED,
  MAX_SYNC_DOWNLOAD_BYTES,
  MAX_SYNC_UPLOAD_BUFFERED_BYTES,
  MAX_SYNC_UPLOAD_BYTES,
  SYNC_MANIFEST_TIMEOUT_MS,
  SYNC_TRANSFER_TIMEOUT_MS,
  SyncError,
  clearSyncPinTransportCache,
  downloadRemoteFile,
  downloadRemoteFileToSink,
  fetchManifest,
  isLocalSyncAddress,
  isPrivateOrLocalHost,
  normalizePin,
  parseManifest,
  parseScannedAddress,
  parseSyncAddress,
  postSyncMeta,
  syncErrorFa,
  uploadLocalFile,
  uploadLocalFileFromSource,
  validPin,
  type SyncBodyStep,
  type SyncErrorCode,
  type SyncFetch,
  type SyncFetchResponse,
} from './syncClient';

beforeEach(() => {
  clearSyncPinTransportCache();
});

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const BASE = 'http://192.168.1.20:8765';

function jsonRes(status: number, body: unknown): SyncFetchResponse {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function bytesRes(bytes: Uint8Array): SyncFetchResponse {
  return {
    status: 200,
    ok: true,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-length' ? String(bytes.byteLength) : null,
    },
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  };
}

async function expectCode(promise: Promise<unknown>, code: SyncErrorCode): Promise<void> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(SyncError);
    expect((e as SyncError).code).toBe(code);
    return;
  }
  throw new Error(`expected rejection with code ${code}`);
}

describe('parseSyncAddress', () => {
  it('accepts a bare host:port', () => {
    expect(parseSyncAddress('192.168.1.20:8765')).toBe('http://192.168.1.20:8765');
  });

  it('accepts a full pasted URL and strips path and trailing slash', () => {
    expect(parseSyncAddress('http://192.168.1.20:8765/')).toBe('http://192.168.1.20:8765');
    expect(parseSyncAddress('http://192.168.1.20:8765/index.html?x=1')).toBe(
      'http://192.168.1.20:8765',
    );
    expect(parseSyncAddress('https://192.168.1.20:8765/some/path')).toBe(
      'https://192.168.1.20:8765',
    );
  });

  it('normalizes Persian digits and surrounding whitespace', () => {
    expect(parseSyncAddress('  ۱۹۲.۱۶۸.۱.۲۰:۸۷۶۵ ')).toBe('http://192.168.1.20:8765');
  });

  it('defaults the port when none is given', () => {
    expect(parseSyncAddress('192.168.1.20')).toBe('http://192.168.1.20:80');
  });

  it('rejects unusable addresses', () => {
    expect(parseSyncAddress('')).toBeNull();
    expect(parseSyncAddress('http://')).toBeNull();
    expect(parseSyncAddress(':8765')).toBeNull();
    expect(parseSyncAddress('192.168.1.1:99999')).toBeNull();
    expect(parseSyncAddress('192.168.1.1:abc')).toBeNull();
    expect(parseSyncAddress('192.168.1.300:8765')).toBeNull();
    expect(parseSyncAddress('ftp://192.168.1.1:21')).toBeNull();
  });
});

describe('parseScannedAddress', () => {
  it('accepts the desktop share QR payload (its LAN URL)', () => {
    expect(parseScannedAddress('http://192.168.100.11:65014/')).toBe(
      'http://192.168.100.11:65014',
    );
  });

  it('rejects other QR contents and non-strings', () => {
    expect(parseScannedAddress('just some text!')).toBeNull();
    expect(parseScannedAddress('https://example.com/page')).not.toBeNull();
    expect(parseScannedAddress('')).toBeNull();
    expect(parseScannedAddress(null)).toBeNull();
    expect(parseScannedAddress(undefined)).toBeNull();
    expect(parseScannedAddress(42)).toBeNull();
  });
});

describe('local sync addresses', () => {
  it('classifies private and loopback IPv4 ranges as local', () => {
    const local = [
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '192.168.1.20',
      '127.0.0.1',
      '127.5.0.9',
      '169.254.1.1',
      '100.64.0.1',
      '100.127.255.255',
    ];
    for (const host of local) {
      expect(isPrivateOrLocalHost(host)).toBe(true);
    }
  });

  it('classifies public IPv4 ranges as not local', () => {
    const pub = [
      '8.8.8.8',
      '172.15.0.1',
      '172.32.0.1',
      '100.63.255.255',
      '100.128.0.1',
      '192.167.0.1',
      '11.0.0.1',
      '169.253.0.1',
      '126.0.0.1',
    ];
    for (const host of pub) {
      expect(isPrivateOrLocalHost(host)).toBe(false);
    }
  });

  it('classifies localhost and LAN-suffix names as local, but not single-label or public names', () => {
    expect(isPrivateOrLocalHost('localhost')).toBe(true);
    expect(isPrivateOrLocalHost('LOCALHOST')).toBe(true);
    expect(isPrivateOrLocalHost('printer.local')).toBe(true);
    expect(isPrivateOrLocalHost('desktop.lan')).toBe(true);
    expect(isPrivateOrLocalHost('nas.internal')).toBe(true);
    expect(isPrivateOrLocalHost('host.home.arpa')).toBe(true);
    expect(isPrivateOrLocalHost('my-pc')).toBe(false);
    expect(isPrivateOrLocalHost('desktop')).toBe(false);
    expect(isPrivateOrLocalHost('.local')).toBe(false);
    expect(isPrivateOrLocalHost('example.com')).toBe(false);
    expect(isPrivateOrLocalHost('sub.example.com')).toBe(false);
    expect(isPrivateOrLocalHost('')).toBe(false);
  });

  it('reads the host and port out of a full sync address', () => {
    expect(isLocalSyncAddress('http://192.168.1.20:8765')).toBe(true);
    expect(isLocalSyncAddress('192.168.1.20:8765')).toBe(true);
    expect(isLocalSyncAddress('192.168.1.20:1024')).toBe(true);
    expect(isLocalSyncAddress('http://100.64.1.2:8765')).toBe(true);
    expect(isLocalSyncAddress('http://172.20.0.5:8765')).toBe(true);
    expect(isLocalSyncAddress('http://localhost:8765')).toBe(true);
    expect(isLocalSyncAddress('http://printer.local:8765')).toBe(true);
    // Privileged ports and scheme-default ports are never the desktop peer.
    expect(isLocalSyncAddress('192.168.1.20')).toBe(false);
    expect(isLocalSyncAddress('http://192.168.1.20:80')).toBe(false);
    expect(isLocalSyncAddress('http://192.168.1.20:22')).toBe(false);
    expect(isLocalSyncAddress('http://192.168.1.20:1023')).toBe(false);
    expect(isLocalSyncAddress('http://localhost')).toBe(false);
    expect(isLocalSyncAddress('https://192.168.1.20')).toBe(false);
    expect(isLocalSyncAddress('http://my-pc:8765')).toBe(false);
    expect(isLocalSyncAddress('http://8.8.8.8:8765')).toBe(false);
    expect(isLocalSyncAddress('http://example.com:8765')).toBe(false);
    expect(isLocalSyncAddress('https://example.com/page')).toBe(false);
    expect(isLocalSyncAddress('')).toBe(false);
    // Parsing is unchanged: a public host still parses, it is just not local.
    expect(parseSyncAddress('example.com:8765')).toBe('http://example.com:8765');
    expect(parseScannedAddress('https://example.com/page')).not.toBeNull();
  });
});

describe('PIN normalization', () => {
  it('converts Persian and Arabic digits to Latin', () => {
    expect(normalizePin('۱۲۳۴۵۶')).toBe('123456');
    expect(normalizePin('١٢٣٤٥٦')).toBe('123456');
  });

  it('strips separators and keeps only digits', () => {
    expect(normalizePin('123 456')).toBe('123456');
    expect(normalizePin('12-34-56')).toBe('123456');
  });

  it('validates a complete 6-digit PIN', () => {
    expect(validPin('۱۲۳۴۵۶')).toBe('123456');
    expect(validPin('12345')).toBeNull();
    expect(validPin('1234567')).toBeNull();
    expect(validPin('')).toBeNull();
  });
});

describe('fetchManifest', () => {
  it('requests the manifest with the PIN and parses entries', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () =>
      jsonRes(200, {
        format: 'darspack-sync-manifest',
        version: 1,
        files: [
          {
            sha256: SHA_A.toUpperCase(),
            id: 3,
            name: 'جزوه.pdf',
            size: 42,
            available: true,
            subject: 'ریاضی',
            chapter: 2,
            lesson: null,
            kind: 'جزوه',
            school_year: '۱۴۰۴-۱۴۰۵',
            note: '',
            tags: ['تابع'],
            imported_at: '2026-10-01T08:00:00.000Z',
          },
        ],
        trashed: [],
      }),
    );
    const manifest = await fetchManifest(BASE, '123456', { fetchFn });
    expect(fetchFn).toHaveBeenCalledWith(
      `${BASE}/api/sync-manifest`,
      expect.objectContaining({ method: 'GET' }),
    );
    expect(fetchFn.mock.calls[0]?.[0]).not.toContain('pin=');
    expect(fetchFn.mock.calls[0]?.[1]?.headers?.['X-Darspack-Pin']).toBe('123456');
    expect(manifest.files).toHaveLength(1);
    expect(manifest.files[0]).toMatchObject({
      sha256: SHA_A,
      id: 3,
      name: 'جزوه.pdf',
      subject: 'ریاضی',
      schoolYear: '۱۴۰۴-۱۴۰۵',
      kind: 'جزوه',
    });
  });

  it('maps a 404 manifest to the old-desktop error', async () => {
    const fetchFn: SyncFetch = async () => ({ status: 404 });
    await expectCode(fetchManifest(BASE, '123456', { fetchFn }), 'old-desktop');
    expect(syncErrorFa('old-desktop')).toContain('به‌روز');
  });

  it('distinguishes wrong PIN from lockout on 403', async () => {
    const pinFetch: SyncFetch = async () => jsonRes(403, { error: 'pin' });
    await expectCode(fetchManifest(BASE, '000000', { fetchFn: pinFetch }), 'wrong-pin');
    const lockFetch: SyncFetch = async () => jsonRes(403, { error: 'lockout' });
    await expectCode(fetchManifest(BASE, '000000', { fetchFn: lockFetch }), 'lockout');
  });

  it('maps a network failure to unreachable', async () => {
    const fetchFn: SyncFetch = async () => {
      throw new TypeError('Network request failed');
    };
    await expectCode(fetchManifest(BASE, '123456', { fetchFn }), 'unreachable');
  });

  it('maps an abort to cancelled', async () => {
    const fetchFn: SyncFetch = async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    await expectCode(fetchManifest(BASE, '123456', { fetchFn }), 'cancelled');
  });

  it('maps a caller abort to cancelled and passes an internal signal', async () => {
    const controller = new AbortController();
    const fetchFn: SyncFetch = (_url, init) =>
      new Promise<SyncFetchResponse>((_resolve, reject) => {
        const signal = init?.signal as unknown as AbortSignal | undefined;
        const onAbort = (): void => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort);
      });
    const promise = fetchManifest(BASE, '123456', { fetchFn, signal: controller.signal });
    controller.abort();
    await expectCode(promise, 'cancelled');
  });

  it('tolerates a signal-like object without addEventListener', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () =>
      jsonRes(200, { format: 'darspack-sync-manifest', version: 1, files: [], trashed: [] }),
    );
    const manifest = await fetchManifest(BASE, '123456', {
      fetchFn,
      signal: { aborted: false },
    });
    expect(manifest.files).toEqual([]);
    expect(fetchFn.mock.calls[0]?.[1]?.signal).toBeDefined();
    await expectCode(
      fetchManifest(BASE, '123456', { fetchFn, signal: { aborted: true } }),
      'cancelled',
    );
  });

  it('maps a timeout to the timeout error', async () => {
    const fetchFn: SyncFetch = (_url, init) =>
      new Promise<SyncFetchResponse>((_resolve, reject) => {
        const signal = init?.signal as unknown as AbortSignal | undefined;
        const onAbort = (): void => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort);
      });
    await expectCode(
      fetchManifest(BASE, '123456', { fetchFn, timeoutMs: 10 }),
      'timeout',
    );
    expect(syncErrorFa('timeout')).toContain('طول کشید');
  });

  it('exports the default manifest and transfer timeouts', () => {
    expect(SYNC_MANIFEST_TIMEOUT_MS).toBe(30_000);
    expect(SYNC_TRANSFER_TIMEOUT_MS).toBe(120_000);
  });
});

describe('parseManifest tolerance', () => {
  it('skips malformed entries and keeps the first entry per hash', () => {
    const manifest = parseManifest({
      format: 'darspack-sync-manifest',
      version: 1,
      files: [
        null,
        'junk',
        { sha256: 'short', id: 1, name: 'بد.pdf' },
        { sha256: SHA_A, id: 1, name: 'اول.pdf', kind: 'نامعتبر', chapter: 99, tags: ['تابع', 5, ''] },
        { sha256: SHA_A, id: 2, name: 'تکراری.pdf' },
        { sha256: SHA_B, id: 'x', name: 'بدون شناسهٔ سطر.pdf', available: false },
      ],
      trashed: [
        { sha256: SHA_A, name: 'فعال است.pdf', size: 1, deleted_at: '' },
        { sha256: 'b'.repeat(64), name: 'حذف‌شده.pdf', size: 2, deleted_at: '2026-10-02T00:00:00.000Z' },
        { sha256: 'nope' },
      ],
    });
    expect(manifest.files.map((f) => f.name)).toEqual(['اول.pdf', 'بدون شناسهٔ سطر.pdf']);
    expect(manifest.files[0]?.kind).toBeNull();
    expect(manifest.files[0]?.chapter).toBeNull();
    expect(manifest.files[0]?.tags).toEqual(['تابع']);
    expect(manifest.files[1]?.id).toBe(0);
    expect(manifest.files[1]?.available).toBe(false);
    // Active hash wins over trashed; SHA_B is active above too, so the
    // trashed list ends empty.
    expect(manifest.trashed).toEqual([]);
  });

  it('rejects a manifest without a files list', () => {
    expect(() => parseManifest({ nope: true })).toThrowError(SyncError);
    expect(() => parseManifest(null)).toThrowError(SyncError);
  });

  it('caps file and trashed counts at parse time', () => {
    expect(MAX_MANIFEST_FILES).toBe(5000);
    expect(MAX_MANIFEST_TRASHED).toBe(5000);
    const shaAt = (n: number): string => n.toString(16).padStart(64, '0');
    const files = Array.from({ length: MAX_MANIFEST_FILES + 5 }, (_, i) => ({
      sha256: shaAt(i + 1),
      id: i + 1,
      name: `فایل ${i}.pdf`,
    }));
    const trashed = Array.from({ length: MAX_MANIFEST_TRASHED + 5 }, (_, i) => ({
      sha256: shaAt(100000 + i),
      name: `حذف ${i}.pdf`,
      size: 1,
      deleted_at: '',
    }));
    const manifest = parseManifest({ files, trashed });
    expect(manifest.files).toHaveLength(MAX_MANIFEST_FILES);
    expect(manifest.trashed).toHaveLength(MAX_MANIFEST_TRASHED);
    expect(manifest.files[0]?.sha256).toBe(shaAt(1));
  });

  it('caps tag count and per-tag length, and truncates long text fields', () => {
    expect(MAX_MANIFEST_TAGS).toBe(50);
    expect(MAX_MANIFEST_TEXT).toBe(10000);
    const longText = 'x'.repeat(MAX_MANIFEST_TEXT + 500);
    const longTag = 'y'.repeat(250);
    const manifest = parseManifest({
      files: [
        {
          sha256: SHA_A,
          id: 1,
          name: longText,
          subject: longText,
          school_year: longText,
          note: longText,
          tags: [longTag, ...Array.from({ length: 60 }, (_, i) => `برچسب${i}`)],
        },
      ],
      trashed: [{ sha256: SHA_B, name: longText, size: 1, deleted_at: longText }],
    });
    const file = manifest.files[0];
    expect(file?.name).toHaveLength(MAX_MANIFEST_TEXT);
    expect(file?.subject).toHaveLength(MAX_MANIFEST_TEXT);
    expect(file?.schoolYear).toHaveLength(MAX_MANIFEST_TEXT);
    expect(file?.note).toHaveLength(MAX_MANIFEST_TEXT);
    expect(file?.tags).toHaveLength(MAX_MANIFEST_TAGS);
    expect(file?.tags[0]).toHaveLength(200);
    expect(manifest.trashed[0]?.name).toHaveLength(MAX_MANIFEST_TEXT);
    expect(manifest.trashed[0]?.deletedAt).toHaveLength(MAX_MANIFEST_TEXT);
  });
});

describe('downloadRemoteFile', () => {
  it('downloads by desktop row id with download=1', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () => bytesRes(new Uint8Array([1, 2, 3])));
    const bytes = await downloadRemoteFile(BASE, '123456', 42, { fetchFn });
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(fetchFn.mock.calls[0]?.[0]).toBe(`${BASE}/api/file/42?download=1`);
    expect(fetchFn.mock.calls[0]?.[0]).not.toContain('pin=');
    expect(fetchFn.mock.calls[0]?.[1]?.headers?.['X-Darspack-Pin']).toBe('123456');
  });

  it('rejects a download larger than maxBytes without truncating', async () => {
    expect(MAX_SYNC_DOWNLOAD_BYTES).toBe(512 * 1024 * 1024);
    const fetchFn: SyncFetch = async () => bytesRes(new Uint8Array([1, 2, 3, 4]));
    await expectCode(
      downloadRemoteFile(BASE, '123456', 42, { fetchFn, maxBytes: 3 }),
      'too-large',
    );
    const okFetch: SyncFetch = async () => bytesRes(new Uint8Array([1, 2, 3]));
    const bytes = await downloadRemoteFile(BASE, '123456', 42, {
      fetchFn: okFetch,
      maxBytes: 3,
    });
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
  });

  it('rejects a download whose declared content-length exceeds maxBytes', async () => {
    const fetchFn: SyncFetch = async () => ({
      status: 200,
      ok: true,
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-length' ? '999' : null),
      },
      arrayBuffer: async () => new ArrayBuffer(2),
    });
    await expectCode(
      downloadRemoteFile(BASE, '123456', 42, { fetchFn, maxBytes: 10 }),
      'too-large',
    );
  });

  it('maps a transfer timeout to the timeout error', async () => {
    const fetchFn: SyncFetch = (_url, init) =>
      new Promise<SyncFetchResponse>((_resolve, reject) => {
        const signal = init?.signal as unknown as AbortSignal | undefined;
        signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    await expectCode(
      downloadRemoteFile(BASE, '123456', 42, { fetchFn, timeoutMs: 10 }),
      'timeout',
    );
  });

  it('maps a missing file to not-found', async () => {
    const fetchFn: SyncFetch = async () => jsonRes(404, { error: 'not found' });
    await expectCode(downloadRemoteFile(BASE, '123456', 42, { fetchFn }), 'not-found');
  });
});

describe('uploadLocalFile', () => {
  it('encodes Persian metadata and repeated tags in the query and sends raw bytes', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () =>
      jsonRes(200, {
        status: 'imported',
        message: 'ایمپورت شد',
        sha256: SHA_A,
        meta_applied: ['subject', 'tags'],
        meta_conflicts: [],
        rows: 1,
      }),
    );
    const bytes = new Uint8Array([9, 8, 7]);
    const result = await uploadLocalFile(
      BASE,
      '123456',
      {
        name: 'جزوه ریاضی.pdf',
        sha256: SHA_A,
        meta: {
          subject: 'ریاضی',
          chapter: 2,
          lesson: null,
          kind: 'جزوه',
          schoolYear: '۱۴۰۴-۱۴۰۵',
          note: 'یادداشت فارسی',
          tags: ['تابع', 'امتحان'],
        },
      },
      bytes,
      { fetchFn },
    );
    expect(result.status).toBe('imported');
    expect(result.metaApplied).toEqual(['subject', 'tags']);
    const url = new URL(fetchFn.mock.calls[0]?.[0] ?? '');
    expect(url.pathname).toBe('/api/sync-upload');
    expect(url.searchParams.get('pin')).toBeNull();
    expect(url.searchParams.get('name')).toBe('جزوه ریاضی.pdf');
    expect(url.searchParams.get('sha256')).toBe(SHA_A);
    expect(url.searchParams.get('subject')).toBe('ریاضی');
    expect(url.searchParams.get('chapter')).toBe('2');
    expect(url.searchParams.get('lesson')).toBeNull();
    expect(url.searchParams.get('kind')).toBe('جزوه');
    expect(url.searchParams.get('school_year')).toBe('۱۴۰۴-۱۴۰۵');
    expect(url.searchParams.get('note')).toBe('یادداشت فارسی');
    expect(url.searchParams.getAll('tag')).toEqual(['تابع', 'امتحان']);
    const init = fetchFn.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(init?.headers?.['X-Darspack-Pin']).toBe('123456');
    expect(Array.from(new Uint8Array(init?.body as ArrayBuffer))).toEqual([9, 8, 7]);
  });

  it('sends tricky original names in the name param, byte-for-byte', async () => {
    const tricky = [
      'جزوه ریاضی (فصل ۱).pdf',
      'نمونه\u200Cسوال.نهایی.۲.pdf',
      'a+b & c (100%).pdf',
      'جزوه  ریاضی.pdf',
    ];
    for (const name of tricky) {
      let seenUrl = '';
      const fetchFn: SyncFetch = async (url) => {
        seenUrl = url;
        return jsonRes(200, { status: 'imported', message: '', sha256: SHA_A, meta_applied: [], meta_conflicts: [], rows: 1 });
      };
      await uploadLocalFile(
        BASE,
        '123456',
        {
          name,
          sha256: SHA_A,
          meta: { subject: null, chapter: null, lesson: null, kind: null, schoolYear: null, note: '', tags: [] },
        },
        new Uint8Array([1]),
        { fetchFn },
      );
      expect(new URL(seenUrl).searchParams.get('name')).toBe(name);
    }
  });

  it('treats a duplicate answer as success', async () => {
    const fetchFn: SyncFetch = async () =>
      jsonRes(200, { status: 'duplicate', message: '', sha256: SHA_A, meta_applied: [], meta_conflicts: ['subject'], rows: 2 });
    const result = await uploadLocalFile(
      BASE,
      '123456',
      {
        name: 'a.pdf',
        sha256: SHA_A,
        meta: { subject: null, chapter: null, lesson: null, kind: null, schoolYear: null, note: '', tags: [] },
      },
      new Uint8Array([1]),
      { fetchFn },
    );
    expect(result.status).toBe('duplicate');
    expect(result.rows).toBe(2);
  });

  it('maps upload HTTP errors', async () => {
    const args = {
      name: 'a.pdf',
      sha256: SHA_A,
      meta: { subject: null, chapter: null, lesson: null, kind: null, schoolYear: null, note: '', tags: [] },
    };
    const bytes = new Uint8Array([1]);
    const cases: Array<[number, unknown, SyncErrorCode]> = [
      [415, { error: 'type' }, 'blocked-type'],
      [413, { error: 'size' }, 'too-large'],
      [507, { error: 'space' }, 'no-space'],
      [503, { error: 'busy' }, 'busy'],
      [400, { error: 'sha mismatch' }, 'sha-mismatch'],
      [400, { error: 'sha' }, 'bad-sha'],
      [403, { error: 'lockout' }, 'lockout'],
    ];
    for (const [status, body, code] of cases) {
      const fetchFn: SyncFetch = async () => jsonRes(status, body);
      await expectCode(uploadLocalFile(BASE, '123456', args, bytes, { fetchFn }), code);
    }
  });
});

describe('downloaded record names', () => {
  it('keeps manifest names intact from manifest to local record', () => {
    const tricky = [
      'جزوه ریاضی (فصل ۱).pdf',
      'نمونه\u200Cسوال.نهایی.۲.pdf',
      'کاربرگ (علوم) (کپی).tar.pdf',
    ];
    const manifest = parseManifest({
      format: 'darspack-sync-manifest',
      version: 1,
      files: tricky.map((name, i) => ({
        sha256: String.fromCharCode(97 + i).repeat(64),
        id: i + 1,
        name,
        size: 10,
        available: true,
      })),
      trashed: [],
    });
    expect(manifest.files.map((f) => f.name)).toEqual(tricky);

    const plan = planSync([], manifest);
    expect([...plan.downloads.map((d) => d.name)].sort()).toEqual([...tricky].sort());

    // The record a download creates (name/originalName from the
    // manifest name, storedName kept internal) round-trips the name.
    for (const candidate of plan.downloads) {
      const recordName = recordNameFrom(candidate.remote.name);
      const record = {
        name: recordName,
        originalName: recordName,
        storedName: storedNameFor(99, recordName),
      };
      expect(record.name).toBe(candidate.name);
      expect(originalNameOfRecord(record)).toBe(candidate.name);
      expect(record.originalName).not.toBe(record.storedName);
    }
  });
});

describe('postSyncMeta', () => {
  it('posts the full record with wire-shaped keys', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () =>
      jsonRes(200, { sha256: SHA_A, rows: 1, applied: ['chapter'], conflicts: ['subject'] }),
    );
    const result = await postSyncMeta(
      BASE,
      '123456',
      {
        sha256: SHA_A,
        subject: 'ریاضی',
        chapter: 2,
        lesson: null,
        kind: 'جزوه',
        schoolYear: null,
        note: '',
        tags: ['تابع'],
      },
      { fetchFn },
    );
    expect(result.applied).toEqual(['chapter']);
    expect(fetchFn.mock.calls[0]?.[0]).toBe(`${BASE}/api/sync-meta`);
    expect(fetchFn.mock.calls[0]?.[0]).not.toContain('pin=');
    expect(fetchFn.mock.calls[0]?.[1]?.headers?.['X-Darspack-Pin']).toBe('123456');
    const body = JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      sha256: SHA_A,
      subject: 'ریاضی',
      chapter: 2,
      kind: 'جزوه',
      school_year: null,
      tags: ['تابع'],
    });
  });

  it('maps a 404 to not-found', async () => {
    const fetchFn: SyncFetch = async () => jsonRes(404, { error: 'not found' });
    await expectCode(
      postSyncMeta(BASE, '123456', {
        sha256: SHA_A,
        subject: null,
        chapter: null,
        lesson: null,
        kind: null,
        schoolYear: null,
        note: '',
        tags: [],
      }, { fetchFn }),
      'not-found',
    );
  });
});

describe('downloadRemoteFileToSink', () => {
  it('feeds an arrayBuffer body to the sink in order and returns the count', async () => {
    const fetchFn: SyncFetch = async () => bytesRes(new Uint8Array([1, 2, 3, 4]));
    const seen: number[] = [];
    const total = await downloadRemoteFileToSink(BASE, '123456', 7, async (chunk) => {
      seen.push(...chunk);
    }, { fetchFn });
    expect(total).toBe(4);
    expect(seen).toEqual([1, 2, 3, 4]);
  });

  it('streams a getReader body chunk by chunk', async () => {
    const parts = [new Uint8Array([1]), new Uint8Array([2, 3]), new Uint8Array([4, 5, 6])];
    let index = 0;
    const fetchFn: SyncFetch = async () => ({
      status: 200,
      ok: true,
      body: {
        getReader: () => ({
          read: async () =>
            index < parts.length
              ? { done: false, value: parts[index++] }
              : { done: true, value: undefined },
        }),
      },
    });
    const seen: Uint8Array[] = [];
    const total = await downloadRemoteFileToSink(BASE, '123456', 7, async (chunk) => {
      seen.push(chunk);
    }, { fetchFn });
    expect(total).toBe(6);
    expect(seen.map((c) => [...c])).toEqual([[1], [2, 3], [4, 5, 6]]);
  });

  it('streams an async-iterator body', async () => {
    const parts = [new Uint8Array([9]), new Uint8Array([8, 7])];
    let index = 0;
    const fetchFn: SyncFetch = async () => ({
      status: 200,
      ok: true,
      body: {
        [Symbol.asyncIterator]: () => ({
          next: async () =>
            index < parts.length ? { done: false, value: parts[index++] } : { done: true },
        }),
      },
    });
    const seen: number[] = [];
    const total = await downloadRemoteFileToSink(BASE, '123456', 7, async (chunk) => {
      seen.push(...chunk);
    }, { fetchFn });
    expect(total).toBe(3);
    expect(seen).toEqual([9, 8, 7]);
  });

  it('rejects the chunk that crosses maxBytes before the sink sees it', async () => {
    const fetchFn: SyncFetch = async () => bytesRes(new Uint8Array([1, 2, 3, 4]));
    const sink = vi.fn(async () => {});
    await expectCode(
      downloadRemoteFileToSink(BASE, '123456', 7, sink, { fetchFn, maxBytes: 3 }),
      'too-large',
    );
    expect(sink).not.toHaveBeenCalled();
  });

  it('keeps earlier chunks sunk when a later chunk crosses maxBytes', async () => {
    const parts = [new Uint8Array([1, 2]), new Uint8Array([3, 4])];
    let index = 0;
    const fetchFn: SyncFetch = async () => ({
      status: 200,
      ok: true,
      body: {
        getReader: () => ({
          read: async () =>
            index < parts.length ? { done: false, value: parts[index++] } : { done: true },
        }),
      },
    });
    const seen: number[] = [];
    await expectCode(
      downloadRemoteFileToSink(BASE, '123456', 7, async (chunk) => {
        seen.push(...chunk);
      }, { fetchFn, maxBytes: 3 }),
      'too-large',
    );
    expect(seen).toEqual([1, 2]);
  });

  it('stops with cancelled when the caller signal fires between chunks', async () => {
    const signal = { aborted: false };
    const fetchFn: SyncFetch = async () => ({
      status: 200,
      ok: true,
      body: {
        getReader: () => ({
          read: async () => ({ done: false, value: new Uint8Array([1]) }),
        }),
      },
    });
    await expectCode(
      downloadRemoteFileToSink(BASE, '123456', 7, async () => {
        signal.aborted = true;
      }, { fetchFn, signal }),
      'cancelled',
    );
  });
});

describe('uploadLocalFileFromSource', () => {
  const args = {
    name: 'a.pdf',
    sha256: SHA_A,
    meta: { subject: null, chapter: null, lesson: null, kind: null, schoolYear: null, note: '', tags: [] },
  };
  const okBody = { status: 'imported', message: '', sha256: SHA_A, meta_applied: [], meta_conflicts: [], rows: 1 };

  it('collects chunks into one body without a second copy', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () => jsonRes(200, okBody));
    const parts = [new Uint8Array([1, 2]), new Uint8Array([3])];
    let index = 0;
    const result = await uploadLocalFileFromSource(BASE, '123456', args, {
      size: 3,
      pull: async () => parts[index++] ?? null,
    }, { fetchFn });
    expect(result.status).toBe('imported');
    const init = fetchFn.mock.calls[0]?.[1];
    expect(Array.from(new Uint8Array(init?.body as ArrayBuffer))).toEqual([1, 2, 3]);
  });

  it('rejects an over-cap declared size before pulling or fetching', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () => jsonRes(200, okBody));
    const pull = vi.fn(async () => new Uint8Array([1]));
    await expectCode(
      uploadLocalFileFromSource(BASE, '123456', args, { size: MAX_SYNC_UPLOAD_BYTES + 1, pull }, { fetchFn }),
      'too-large',
    );
    expect(pull).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(MAX_SYNC_UPLOAD_BYTES).toBe(200 * 1024 * 1024);
  });

  it('enforces the buffered upload cap before pulling by default', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () => jsonRes(200, okBody));
    const pull = vi.fn(async () => new Uint8Array([1]));
    await expectCode(
      uploadLocalFileFromSource(BASE, '123456', args, {
        size: MAX_SYNC_UPLOAD_BUFFERED_BYTES + 1,
        pull,
      }, { fetchFn }),
      'too-large',
    );
    expect(pull).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(MAX_SYNC_UPLOAD_BUFFERED_BYTES).toBeLessThan(MAX_SYNC_UPLOAD_BYTES);
  });

  it('rejects when the streamed total crosses the upload cap', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () => jsonRes(200, okBody));
    const big = new Uint8Array(64 * 1024 * 1024);
    const pull = async (): Promise<Uint8Array | null> => big;
    await expectCode(
      uploadLocalFileFromSource(BASE, '123456', args, { size: 5, pull }, { fetchFn }),
      'too-large',
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('passes an async-iterable body when streaming bodies are enabled', async () => {
    const seen: number[] = [];
    const fetchFn = vi.fn<SyncFetch>(async (_url, init) => {
      const body = init?.body as {
        [Symbol.asyncIterator]: () => { next(): Promise<SyncBodyStep> };
      };
      const iterator = body[Symbol.asyncIterator]();
      for (;;) {
        const step = await iterator.next();
        if (step.done) break;
        seen.push(...(step.value ?? []));
      }
      return jsonRes(200, okBody);
    });
    const parts = [new Uint8Array([4, 5]), new Uint8Array([6])];
    let index = 0;
    const result = await uploadLocalFileFromSource(BASE, '123456', args, {
      size: 3,
      pull: async () => parts[index++] ?? null,
    }, { fetchFn, allowStreamingBody: true });
    expect(result.status).toBe('imported');
    expect(seen).toEqual([4, 5, 6]);
  });

  it('legacy uploadLocalFile reuses an exact-fit buffer instead of slicing a copy', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () => jsonRes(200, okBody));
    const bytes = new Uint8Array([9, 8, 7]);
    await uploadLocalFile(BASE, '123456', args, bytes, { fetchFn });
    expect(fetchFn.mock.calls[0]?.[1]?.body).toBe(bytes.buffer);
  });
});

describe('PIN transport', () => {
  it('does not retry a wrong PIN in the other transport', async () => {
    let calls = 0;
    const fetchFn = vi.fn<SyncFetch>(async () => {
      calls += 1;
      return jsonRes(403, { error: 'pin' });
    });
    await expectCode(fetchManifest(BASE, '123456', { fetchFn }), 'wrong-pin');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]?.[0]).not.toContain('pin=');
  });

  it('falls back to the query PIN once when the header never saw it, then remembers it', async () => {
    let calls = 0;
    const fetchFn = vi.fn<SyncFetch>(async () => {
      calls += 1;
      if (calls === 1) return jsonRes(403, { error: 'pin-not-seen' });
      return jsonRes(200, { files: [], trashed: [] });
    });
    const manifest = await fetchManifest(BASE, '123456', { fetchFn });
    expect(manifest.files).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0]?.[0]).not.toContain('pin=');
    expect(fetchFn.mock.calls[1]?.[0]).toContain('pin=123456');
    // The working transport is remembered for this host.
    await fetchManifest(BASE, '123456', { fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(fetchFn.mock.calls[2]?.[0]).toContain('pin=123456');
  });

  it('never retries a streamed upload body for the query fallback', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () => jsonRes(403, { error: 'pin' }));
    const args = {
      name: 'a.pdf',
      sha256: SHA_A,
      meta: { subject: null, chapter: null, lesson: null, kind: null, schoolYear: null, note: '', tags: [] },
    };
    await expectCode(
      uploadLocalFileFromSource(BASE, '123456', args, {
        size: 1,
        pull: async () => null,
      }, { fetchFn, allowStreamingBody: true }),
      'wrong-pin',
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]?.[0]).not.toContain('pin=');
  });

  it('times out while a download body stalls after the headers', async () => {
    const fetchFn: SyncFetch = async () => ({
      status: 200,
      ok: true,
      body: {
        getReader: () => ({
          read: () => new Promise<SyncBodyStep>(() => undefined),
        }),
      },
    });
    await expectCode(
      downloadRemoteFileToSink(BASE, '123456', 7, async () => undefined, { fetchFn, timeoutMs: 20 }),
      'timeout',
    );
  });

  it('times out while an upload result body stalls after the headers', async () => {
    const fetchFn: SyncFetch = async () => ({
      status: 200,
      ok: true,
      json: () => new Promise<unknown>(() => undefined),
    });
    await expectCode(
      uploadLocalFile(BASE, '123456', {
        name: 'a.pdf',
        sha256: SHA_A,
        meta: { subject: null, chapter: null, lesson: null, kind: null, schoolYear: null, note: '', tags: [] },
      }, new Uint8Array([1]), { fetchFn, timeoutMs: 20 }),
      'timeout',
    );
  });
});
