import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLanClient, LanError, normalizeBaseUrl, type LanConfig } from './client';

interface FakeResponseShape {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

function jsonResponse(body: unknown, status = 200): FakeResponseShape {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function brokenJsonResponse(status = 200): FakeResponseShape {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new SyntaxError('Unexpected token');
    },
  };
}

interface RecordedCall {
  url: string;
  init?: RequestInit;
}

function fakeFetch(handler: (url: string) => FakeResponseShape | Promise<FakeResponseShape>) {
  const calls: RecordedCall[] = [];
  const fn = async (input: unknown, init?: RequestInit): Promise<FakeResponseShape> => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url);
  };
  return { calls, fetchFn: fn as unknown as typeof fetch };
}

function firstCall(calls: RecordedCall[]): RecordedCall {
  const call = calls[0];
  if (!call) throw new Error('no fetch call recorded');
  return call;
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected promise to reject');
}

const config: LanConfig = { baseUrl: 'http://192.168.1.10:5000', pin: '123456' };
const emptySearch = { files: [], total: 0, truncated: false };

afterEach(() => {
  vi.useRealTimers();
});

describe('normalizeBaseUrl', () => {
  it('keeps empty input empty', () => {
    expect(normalizeBaseUrl('')).toBe('');
    expect(normalizeBaseUrl('   ')).toBe('');
  });

  it('prepends http:// when no scheme is present', () => {
    expect(normalizeBaseUrl('192.168.1.10:52341')).toBe('http://192.168.1.10:52341');
    expect(normalizeBaseUrl('//192.168.1.10:52341')).toBe('http://192.168.1.10:52341');
  });

  it('trims whitespace and strips trailing slashes', () => {
    expect(normalizeBaseUrl('  http://192.168.1.10:5000/  ')).toBe('http://192.168.1.10:5000');
    expect(normalizeBaseUrl('http://192.168.1.10:5000///')).toBe('http://192.168.1.10:5000');
    expect(normalizeBaseUrl('192.168.1.10:5000/')).toBe('http://192.168.1.10:5000');
  });

  it('preserves an explicit https scheme', () => {
    expect(normalizeBaseUrl('https://example.com/')).toBe('https://example.com');
  });
});

describe('search URL building', () => {
  it('sends pin, Persian q, subject_id, kind and unclassified=1', async () => {
    const { calls, fetchFn } = fakeFetch(() => jsonResponse(emptySearch));
    const client = createLanClient(config, fetchFn);

    await client.search({ query: 'ریاضی فصل ۲', subjectId: 7, kind: 'جزوه', unclassified: true });

    const url = new URL(firstCall(calls).url);
    expect(url.pathname).toBe('/api/search');
    expect(url.searchParams.get('pin')).toBe('123456');
    expect(url.searchParams.get('q')).toBe('ریاضی فصل ۲');
    expect(url.searchParams.get('subject_id')).toBe('7');
    expect(url.searchParams.get('kind')).toBe('جزوه');
    expect(url.searchParams.get('unclassified')).toBe('1');
  });

  it('omits empty query, null subject/kind and unclassified=false', async () => {
    const { calls, fetchFn } = fakeFetch(() => jsonResponse(emptySearch));
    const client = createLanClient(config, fetchFn);

    await client.search({ query: '   ', subjectId: null, kind: null, unclassified: false });

    const params = new URL(firstCall(calls).url).searchParams;
    expect(params.get('q')).toBeNull();
    expect(params.get('subject_id')).toBeNull();
    expect(params.get('kind')).toBeNull();
    expect(params.get('unclassified')).toBeNull();
    expect(params.get('pin')).toBe('123456');
  });

  it('sends subject_id=0 and still sends pin for a bare search()', async () => {
    const { calls, fetchFn } = fakeFetch(() => jsonResponse(emptySearch));
    const client = createLanClient(config, fetchFn);

    await client.search({ subjectId: 0 });
    expect(new URL(firstCall(calls).url).searchParams.get('subject_id')).toBe('0');

    await client.search();
    const params = new URL(calls[1]!.url).searchParams;
    expect(params.get('pin')).toBe('123456');
    expect(params.get('subject_id')).toBeNull();
  });

  it('normalizes a trailing-slash baseUrl so paths never double-slash', async () => {
    const { calls, fetchFn } = fakeFetch(() => jsonResponse(emptySearch));
    const client = createLanClient({ baseUrl: '192.168.1.10:5000/', pin: '123456' }, fetchFn);

    await client.search({});

    expect(firstCall(calls).url.startsWith('http://192.168.1.10:5000/api/search?')).toBe(true);
    expect(client.config).toEqual({ baseUrl: 'http://192.168.1.10:5000', pin: '123456' });
  });
});

describe('fileUrl', () => {
  it('builds the desktop file URL with the pin', () => {
    const { fetchFn } = fakeFetch(() => jsonResponse(emptySearch));
    const client = createLanClient(config, fetchFn);

    expect(client.fileUrl(42)).toBe('http://192.168.1.10:5000/api/file/42?pin=123456');
  });

  it('normalizes a scheme-less baseUrl with trailing slash', () => {
    const { fetchFn } = fakeFetch(() => jsonResponse(emptySearch));
    const client = createLanClient({ baseUrl: '192.168.1.10:5000/', pin: '654321' }, fetchFn);

    expect(client.fileUrl(7)).toBe('http://192.168.1.10:5000/api/file/7?pin=654321');
  });
});

describe('response coercion', () => {
  it('coerces missing optional file fields to contract defaults', async () => {
    const payload = {
      files: [
        {
          id: 1,
          name: 'ریاضی.pdf',
          subject: 'ریاضی',
          chapter: 2,
          lesson: 3,
          kind: 'جزوه',
          size: 2048,
          available: true,
        },
        { id: 2, name: 'b.pdf', size: 10, available: false },
        { id: 3, name: 'c.pdf', subject: null, chapter: null, lesson: null, kind: 'نامشخص', size: 5, available: true },
      ],
      total: 9,
      truncated: true,
    };
    const { fetchFn } = fakeFetch(() => jsonResponse(payload));
    const client = createLanClient(config, fetchFn);

    const res = await client.search({});

    expect(res.total).toBe(9);
    expect(res.truncated).toBe(true);
    expect(res.files[0]).toEqual({
      id: 1,
      name: 'ریاضی.pdf',
      subject: 'ریاضی',
      chapter: 2,
      lesson: 3,
      kind: 'جزوه',
      size: 2048,
      available: true,
    });
    expect(res.files[1]).toEqual({
      id: 2,
      name: 'b.pdf',
      subject: null,
      chapter: null,
      lesson: null,
      kind: null,
      size: 10,
      available: false,
    });
    // Unknown kinds collapse to null via resolveKind, never pass through.
    expect(res.files[2]?.kind).toBeNull();
  });

  it('derives total/truncated when the payload omits them', async () => {
    const payload = { files: [{ id: 1, name: 'a.pdf', size: 1, available: true }] };
    const { fetchFn } = fakeFetch(() => jsonResponse(payload));
    const client = createLanClient(config, fetchFn);

    const res = await client.search({});

    expect(res.total).toBe(1);
    expect(res.truncated).toBe(false);
  });

  it('parses subjects with counts and the unclassified total', async () => {
    const payload = {
      subjects: [
        { id: 1, name: 'ریاضی', count: 3 },
        { id: 2, name: 'فیزیک' },
      ],
      unclassified: 4,
    };
    const { calls, fetchFn } = fakeFetch(() => jsonResponse(payload));
    const client = createLanClient(config, fetchFn);

    const res = await client.subjects();

    const url = new URL(firstCall(calls).url);
    expect(url.pathname).toBe('/api/subjects');
    expect(url.searchParams.get('pin')).toBe('123456');
    expect(res).toEqual({
      subjects: [
        { id: 1, name: 'ریاضی', count: 3 },
        { id: 2, name: 'فیزیک', count: 0 },
      ],
      unclassified: 4,
    });
  });

  it('returns the manifest payload raw', async () => {
    const payload = { abc123: { name: 'a.pdf', size: 12 } };
    const { calls, fetchFn } = fakeFetch(() => jsonResponse(payload));
    const client = createLanClient(config, fetchFn);

    await expect(client.manifest()).resolves.toEqual(payload);

    const url = new URL(firstCall(calls).url);
    expect(url.pathname).toBe('/api/manifest');
    expect(url.searchParams.get('pin')).toBe('123456');
  });
});

describe('error mapping', () => {
  it('maps 403 {error:"pin"} to a pin LanError with the status', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ error: 'pin' }, 403));
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.search({}));

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('pin');
    expect((err as LanError).status).toBe(403);
    expect((err as LanError).message).toContain('رمز درست نیست');
  });

  it('maps 401 {error:"pin"} to a pin LanError as well', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ error: 'pin' }, 401));
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.subjects());

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('pin');
    expect((err as LanError).status).toBe(401);
  });

  it('maps 403 {error:"lockout"} to a lockout LanError', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ error: 'lockout' }, 403));
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.manifest());

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('lockout');
    expect((err as LanError).status).toBe(403);
    expect((err as LanError).message).toContain('۳۰ ثانیه');
  });

  it('treats a body-less 403 as a pin failure, not a crash', async () => {
    const { fetchFn } = fakeFetch(() => brokenJsonResponse(403));
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.search({}));

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('pin');
  });

  it('maps other non-OK statuses to http errors', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ error: 'db' }, 500));
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.search({}));

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('http');
    expect((err as LanError).status).toBe(500);
  });

  it('maps a thrown fetch to a network LanError', async () => {
    const { fetchFn } = fakeFetch(() => {
      throw new TypeError('Network request failed');
    });
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.search({}));

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('network');
    expect((err as LanError).message).toContain('به کامپیوتر وصل نشد');
  });

  it('maps a 15s abort to a network LanError saying the desktop was slow', async () => {
    vi.useFakeTimers();
    const hangingFetch = ((_input: unknown, init?: RequestInit) =>
      new Promise<FakeResponseShape>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        });
      })) as unknown as typeof fetch;
    const client = createLanClient(config, hangingFetch);

    const captured = client.search({ query: 'ریاضی' }).then(
      () => null,
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    const err = await captured;

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('network');
    expect((err as LanError).message).toContain('دیر جواب داد');
  });

  it('maps unparseable JSON on a 200 to bad-response', async () => {
    const { fetchFn } = fakeFetch(() => brokenJsonResponse(200));
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.search({}));

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('bad-response');
  });

  it('maps a wrong-shaped search payload to bad-response', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ files: 'nope' }));
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.search({}));

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('bad-response');
  });

  it('maps a wrong-shaped subjects payload to bad-response', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ subjects: {} }));
    const client = createLanClient(config, fetchFn);

    const err = await captureError(client.subjects());

    expect(err).toBeInstanceOf(LanError);
    expect((err as LanError).code).toBe('bad-response');
  });
});
