import { describe, expect, it, vi } from 'vitest';

import { originalNameOfRecord, recordNameFrom, storedNameFor } from './filenames';
import { planSync } from './syncPlan';
import {
  SyncError,
  downloadRemoteFile,
  fetchManifest,
  normalizePin,
  parseManifest,
  parseScannedAddress,
  parseSyncAddress,
  postSyncMeta,
  syncErrorFa,
  uploadLocalFile,
  validPin,
  type SyncErrorCode,
  type SyncFetch,
  type SyncFetchResponse,
} from './syncClient';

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
      `${BASE}/api/sync-manifest?pin=123456`,
      expect.objectContaining({ method: 'GET' }),
    );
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
});

describe('downloadRemoteFile', () => {
  it('downloads by desktop row id with download=1', async () => {
    const fetchFn = vi.fn<SyncFetch>(async () => bytesRes(new Uint8Array([1, 2, 3])));
    const bytes = await downloadRemoteFile(BASE, '123456', 42, { fetchFn });
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(fetchFn.mock.calls[0]?.[0]).toBe(`${BASE}/api/file/42?pin=123456&download=1`);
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
    expect(url.searchParams.get('pin')).toBe('123456');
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
    expect(fetchFn.mock.calls[0]?.[0]).toBe(`${BASE}/api/sync-meta?pin=123456`);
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
