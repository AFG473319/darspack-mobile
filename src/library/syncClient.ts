/**
 * Desktop LAN sync client (protocol v1).
 *
 * Talks to the desktop app's opt-in share server: manifest download,
 * per-file download, raw-byte upload with confirmed metadata, and
 * metadata-only fill-blanks. Wire shapes follow the desktop server
 * exactly; responses are parsed tolerantly — malformed manifest
 * entries are skipped, never fatal.
 *
 * The fetch implementation is injectable so unit tests run against a
 * mock with no real network.
 */
import { latinDigits, matchKey } from '../core/normalize';
import { resolveKind } from '../core/types';
import type { RemoteFile, RemoteManifest, RemoteTrashed, SyncMetaRecord } from './syncPlan';

export const SYNC_MANIFEST_FORMAT = 'darspack-sync-manifest';

/** Largest upload the desktop server accepts (200 MiB). */
export const MAX_SYNC_UPLOAD_BYTES = 200 * 1024 * 1024;

/** Largest download accepted from the desktop server (512 MiB). */
export const MAX_SYNC_DOWNLOAD_BYTES = 512 * 1024 * 1024;

export const SYNC_MANIFEST_TIMEOUT_MS = 30_000;
export const SYNC_TRANSFER_TIMEOUT_MS = 120_000;

export const MAX_MANIFEST_FILES = 5000;
export const MAX_MANIFEST_TRASHED = 5000;
export const MAX_MANIFEST_TAGS = 50;
export const MAX_MANIFEST_TEXT = 10000;
export const MAX_MANIFEST_TAG_LENGTH = 200;

export interface SyncSignalLike {
  readonly aborted: boolean;
  addEventListener?(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener?(type: 'abort', listener: () => void): void;
}

export type SyncAbortSignal = AbortSignal | SyncSignalLike;

export interface SyncFetchResponse {
  status: number;
  ok?: boolean;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  headers?:
    | { get?: (name: string) => string | null }
    | Record<string, string>;
}

export interface SyncFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: SyncAbortSignal;
}

export type SyncFetch = (url: string, init?: SyncFetchInit) => Promise<SyncFetchResponse>;

export interface SyncRequestOptions {
  fetchFn?: SyncFetch;
  signal?: SyncAbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
}

const defaultFetch: SyncFetch = (url, init) =>
  (globalThis.fetch as unknown as SyncFetch)(url, init);

export type SyncErrorCode =
  | 'bad-address'
  | 'bad-pin'
  | 'unreachable'
  | 'old-desktop'
  | 'wrong-pin'
  | 'lockout'
  | 'blocked-type'
  | 'too-large'
  | 'no-space'
  | 'busy'
  | 'bad-sha'
  | 'sha-mismatch'
  | 'incomplete'
  | 'not-found'
  | 'bad-response'
  | 'cancelled'
  | 'timeout'
  | 'http';

const ERROR_FA: Record<SyncErrorCode, string> = {
  'bad-address': 'نشانی رایانه درست نیست؛ نشانی را مثل 192.168.1.20:8765 بنویسید.',
  'bad-pin': 'رمز را کامل بنویسید؛ رمز ۶ رقم است.',
  unreachable:
    'به رایانه وصل نشد. هر دو دستگاه روی یک وای‌فای باشند و اشتراک‌گذاری در برنامهٔ روی رایانه روشن باشد.',
  'old-desktop': 'نسخهٔ درس‌پک روی رایانه قدیمی است؛ آن را به‌روز کنید.',
  'wrong-pin': 'رمز درست نیست.',
  lockout: 'چند بار رمز اشتباه زده شده است؛ کمی صبر کنید و دوباره تلاش کنید.',
  'blocked-type': 'این نوع فایل روی رایانه پذیرفته نمی‌شود.',
  'too-large': 'فایل بزرگ‌تر از حد مجاز ارسال است.',
  'no-space': 'فضای رایانه برای دریافت فایل کافی نیست.',
  busy: 'رایانه مشغول است؛ کمی بعد دوباره تلاش کنید.',
  'bad-sha': 'شناسهٔ محتوای فایل معتبر نیست.',
  'sha-mismatch': 'شناسهٔ محتوای فایل دریافتی نمی‌خواند؛ دوباره تلاش کنید.',
  incomplete: 'انتقال فایل کامل نرسید؛ دوباره تلاش کنید.',
  'not-found': 'فایل روی رایانه پیدا نشد.',
  'bad-response': 'پاسخ رایانه خوانا نبود.',
  cancelled: 'همگام‌سازی لغو شد.',
  timeout: 'ارتباط با رایانه طول کشید؛ دوباره تلاش کنید.',
  http: 'ارتباط با رایانه ناموفق بود؛ دوباره تلاش کنید.',
};

/** Persian user-facing text for a sync error code. */
export function syncErrorFa(code: SyncErrorCode): string {
  return ERROR_FA[code];
}

export class SyncError extends Error {
  readonly code: SyncErrorCode;
  readonly status?: number;

  constructor(code: SyncErrorCode, status?: number, message?: string) {
    super(message ?? ERROR_FA[code]);
    this.name = 'SyncError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

// --- address and PIN input -------------------------------------------------

const HOST_RE =
  /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/;

/**
 * Normalize a pasted or typed server address to `scheme://host:port`:
 * accepts `192.168.x.x:8765`, a full `http://…` URL, and strips any
 * trailing path/query. Persian/Arabic digits become Latin. Returns
 * null when the address is not usable.
 */
export function parseSyncAddress(input: string): string | null {
  if (typeof input !== 'string') return null;
  let text = latinDigits(input).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  text = text.replace(/\s+/g, '');
  if (!text) return null;

  let scheme = 'http';
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(text);
  if (schemeMatch) {
    const name = (schemeMatch[1] ?? '').toLowerCase();
    if (name !== 'http' && name !== 'https') return null;
    scheme = name;
    text = text.slice(schemeMatch[0].length);
  }

  const authority = text.split(/[/?#]/)[0] ?? '';
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  if (!hostPort || hostPort.startsWith('[')) return null;

  const parts = hostPort.split(':');
  if (parts.length > 2) return null;
  const host = parts[0] ?? '';
  if (!HOST_RE.test(host)) return null;
  if (/^\d+(\.\d+)+$/.test(host)) {
    const octets = host.split('.');
    if (octets.length !== 4 || octets.some((o) => Number(o) > 255 || o === '')) return null;
  }

  let port: number;
  if (parts.length === 2) {
    const portText = parts[1] ?? '';
    if (!/^\d+$/.test(portText)) return null;
    port = Number(portText);
    if (port < 1 || port > 65535) return null;
  } else {
    port = scheme === 'https' ? 443 : 80;
  }
  return `${scheme}://${host.toLowerCase()}:${port}`;
}

/**
 * Address from a scanned QR payload. The desktop share dialog's QR
 * encodes its LAN URL (`http://host:port/`), which parseSyncAddress
 * already accepts; any other QR content simply yields null and the
 * scanner keeps looking. The PIN is never in the QR — it stays a
 * manual entry.
 */
export function parseScannedAddress(data: unknown): string | null {
  return typeof data === 'string' ? parseSyncAddress(data) : null;
}

function ipv4Octets(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isPrivateIpv4(octets: readonly number[]): boolean {
  const a = octets[0] ?? -1;
  const b = octets[1] ?? -1;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isLocalIpv6(host: string): boolean {
  if (host === '::1') return true;
  const first = host.split(':')[0] ?? '';
  if (!/^[0-9a-f]{1,4}$/.test(first)) return false;
  const value = Number.parseInt(first, 16);
  return (value & 0xffc0) === 0xfe80 || (value & 0xfe00) === 0xfc00;
}

function hostCandidate(input: string): string {
  let text = latinDigits(input)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/\s+/g, '');
  const schemeEnd = text.indexOf('://');
  if (schemeEnd >= 0) text = text.slice(schemeEnd + 3);
  text = text.split(/[/?#]/)[0] ?? '';
  const at = text.lastIndexOf('@');
  if (at >= 0) text = text.slice(at + 1);
  if (text.startsWith('[')) {
    const end = text.indexOf(']');
    return (end >= 0 ? text.slice(1, end) : text.slice(1)).toLowerCase();
  }
  const firstColon = text.indexOf(':');
  if (firstColon >= 0 && text.indexOf(':', firstColon + 1) < 0) {
    text = text.slice(0, firstColon);
  }
  return text.replace(/\.+$/, '').toLowerCase();
}

const LOCAL_HOST_RE =
  /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

/** Whether a host is private, loopback, link-local, or a single label. */
export function isPrivateOrLocalHost(host: string): boolean {
  if (typeof host !== 'string') return false;
  const candidate = hostCandidate(host);
  if (!candidate) return false;
  if (candidate.includes(':')) {
    return /^[0-9a-f:]+$/.test(candidate) && isLocalIpv6(candidate);
  }
  if (candidate.length > 253 || !LOCAL_HOST_RE.test(candidate)) return false;
  if (candidate === 'localhost') return true;
  if (candidate.endsWith('.local')) return true;
  const octets = ipv4Octets(candidate);
  if (octets) return isPrivateIpv4(octets);
  if (/^\d+(\.\d+)+$/.test(candidate)) return false;
  return !candidate.includes('.');
}

/** Whether a sync address targets a private or local host. */
export function isLocalSyncAddress(address: string): boolean {
  if (typeof address !== 'string') return false;
  const parsed = parseSyncAddress(address);
  if (parsed) {
    const authority = parsed.slice(parsed.indexOf('://') + 3);
    const host = authority.split(':')[0] ?? '';
    return isPrivateOrLocalHost(host);
  }
  let rest = latinDigits(address)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/\s+/g, '');
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(rest);
  if (schemeMatch) {
    const name = (schemeMatch[1] ?? '').toLowerCase();
    if (name !== 'http' && name !== 'https') return false;
    rest = rest.slice(schemeMatch[0].length);
  }
  rest = rest.split(/[/?#]/)[0] ?? '';
  rest = rest.slice(rest.lastIndexOf('@') + 1);
  if (!rest.startsWith('[')) {
    const firstColon = rest.indexOf(':');
    if (firstColon >= 0 && rest.indexOf(':', firstColon + 1) < 0) {
      const portText = rest.slice(firstColon + 1);
      if (!/^\d+$/.test(portText)) return false;
      const port = Number(portText);
      if (port < 1 || port > 65535) return false;
    }
  }
  return isPrivateOrLocalHost(rest);
}

/** PIN digits only, Persian/Arabic digits normalized to Latin. */
export function normalizePin(input: string): string {
  if (typeof input !== 'string') return '';
  return latinDigits(input).replace(/[^0-9]/g, '');
}

/** The normalized PIN when it is a complete 6-digit code, else null. */
export function validPin(input: string): string | null {
  const pin = normalizePin(input);
  return /^\d{6}$/.test(pin) ? pin : null;
}

// --- tolerant parsing ------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SHA256_RE = /^[0-9a-f]{64}$/;

function cleanSha(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const sha = value.trim().toLowerCase();
  return SHA256_RE.test(sha) ? sha : null;
}

function intOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return null;
}

function chapterLessonOrNull(value: unknown): number | null {
  const n = intOrNull(value);
  return n !== null && n >= 1 && n <= 40 ? n : null;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function cappedString(value: unknown): string | null {
  const text = stringOrNull(value);
  return text === null ? null : text.slice(0, MAX_MANIFEST_TEXT);
}

function cappedText(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, MAX_MANIFEST_TEXT) : '';
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of value) {
    if (out.length >= MAX_MANIFEST_TAGS) break;
    if (typeof tag !== 'string' || !tag.trim()) continue;
    const cleaned = tag.trim().slice(0, MAX_MANIFEST_TAG_LENGTH);
    if (!cleaned) continue;
    const key = matchKey(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function coerceRemoteFile(entry: unknown): RemoteFile | null {
  if (!isRecord(entry)) return null;
  const sha256 = cleanSha(entry.sha256);
  if (!sha256) return null;
  const id = intOrNull(entry.id);
  const size = intOrNull(entry.size);
  const name = cappedString(entry.name);
  const importedAt = cappedString(entry.imported_at);
  return {
    sha256,
    id: id !== null && id >= 1 ? id : 0,
    name: name ?? 'فایل',
    size: size !== null && size >= 0 ? size : 0,
    available: entry.available !== false,
    subject: cappedString(entry.subject),
    chapter: chapterLessonOrNull(entry.chapter),
    lesson: chapterLessonOrNull(entry.lesson),
    kind: resolveKind(entry.kind),
    schoolYear: cappedString(entry.school_year),
    note: cappedText(entry.note),
    tags: cleanTags(entry.tags),
    importedAt:
      importedAt !== null && !Number.isNaN(Date.parse(importedAt)) ? importedAt : null,
  };
}

function coerceRemoteTrashed(entry: unknown): RemoteTrashed | null {
  if (!isRecord(entry)) return null;
  const sha256 = cleanSha(entry.sha256);
  if (!sha256) return null;
  const size = intOrNull(entry.size);
  return {
    sha256,
    name: cappedString(entry.name) ?? '',
    size: size !== null && size >= 0 ? size : 0,
    deletedAt: cappedText(entry.deleted_at),
  };
}

/**
 * Parse a sync manifest tolerantly: entries without a usable SHA-256
 * are skipped, the first entry per hash wins, and a hash that is also
 * active never appears in the trashed list.
 */
export function parseManifest(raw: unknown): RemoteManifest {
  if (!isRecord(raw) || !Array.isArray(raw.files)) {
    throw new SyncError('bad-response');
  }
  const files: RemoteFile[] = [];
  const seen = new Set<string>();
  for (const entry of raw.files) {
    if (files.length >= MAX_MANIFEST_FILES) break;
    const file = coerceRemoteFile(entry);
    if (!file || seen.has(file.sha256)) continue;
    seen.add(file.sha256);
    files.push(file);
  }
  const trashed: RemoteTrashed[] = [];
  const trashedSeen = new Set<string>();
  if (Array.isArray(raw.trashed)) {
    for (const entry of raw.trashed) {
      if (trashed.length >= MAX_MANIFEST_TRASHED) break;
      const item = coerceRemoteTrashed(entry);
      if (!item || seen.has(item.sha256) || trashedSeen.has(item.sha256)) continue;
      trashedSeen.add(item.sha256);
      trashed.push(item);
    }
  }
  return { files, trashed };
}

// --- HTTP plumbing ---------------------------------------------------------

function resolveFetch(opts?: SyncRequestOptions): SyncFetch {
  return opts?.fetchFn ?? defaultFetch;
}

function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

function networkError(e: unknown): SyncError {
  if (e instanceof SyncError) return e;
  if (isAbortError(e)) return new SyncError('cancelled');
  return new SyncError('unreachable');
}

async function readJsonBody(res: SyncFetchResponse): Promise<unknown> {
  if (typeof res.json === 'function') return res.json();
  if (typeof res.text === 'function') return JSON.parse(await res.text()) as unknown;
  throw new SyncError('bad-response', res.status);
}

async function errorField(res: SyncFetchResponse): Promise<string | null> {
  try {
    const body = await readJsonBody(res);
    if (isRecord(body) && typeof body.error === 'string') return body.error;
  } catch {
    // A non-JSON error body still maps from the status alone.
  }
  return null;
}

/** Throw the SyncError a non-200 answer stands for. */
async function throwForStatus(res: SyncFetchResponse): Promise<never> {
  const { status } = res;
  if (status === 403) {
    const err = await errorField(res);
    throw new SyncError(err === 'lockout' ? 'lockout' : 'wrong-pin', status);
  }
  if (status === 400) {
    const err = await errorField(res);
    if (err === 'sha mismatch') throw new SyncError('sha-mismatch', status);
    if (err === 'sha') throw new SyncError('bad-sha', status);
    if (err === 'incomplete') throw new SyncError('incomplete', status);
    throw new SyncError('http', status);
  }
  if (status === 404) throw new SyncError('not-found', status);
  if (status === 413) throw new SyncError('too-large', status);
  if (status === 415) throw new SyncError('blocked-type', status);
  if (status === 507) throw new SyncError('no-space', status);
  if (status === 503) throw new SyncError('busy', status);
  throw new SyncError('http', status);
}

async function callFetch(
  url: string,
  init: SyncFetchInit,
  opts?: SyncRequestOptions,
  defaultTimeoutMs: number = SYNC_TRANSFER_TIMEOUT_MS,
): Promise<SyncFetchResponse> {
  const fetchFn = resolveFetch(opts);
  const callerSignal = opts?.signal;
  const timeoutMs = opts?.timeoutMs ?? defaultTimeoutMs;
  let timedOut = false;
  let callerAborted = false;
  const controller = new AbortController();
  let rejectOnAbort: ((error: unknown) => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectOnAbort = reject;
  });
  const rejectAbort = (): void => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    rejectOnAbort?.(err);
  };
  try {
    controller.signal.addEventListener('abort', rejectAbort);
  } catch {
    // The post-fetch signal checks below still apply.
  }
  const onCallerAbort = (): void => {
    callerAborted = true;
    try {
      controller.abort();
    } catch {
      // The fetch still settles through its own abort handling.
    }
    rejectAbort();
  };
  const callerLike = callerSignal as unknown as SyncSignalLike | undefined;
  let subscribed = false;
  if (callerSignal?.aborted) {
    onCallerAbort();
  } else if (callerLike && typeof callerLike.addEventListener === 'function') {
    try {
      callerLike.addEventListener('abort', onCallerAbort, { once: true });
      subscribed = true;
    } catch {
      // A signal without usable listener support is still polled below.
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)) {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        // The fetch still settles through its own abort handling.
      }
      rejectAbort();
    }, Math.max(0, timeoutMs));
    const maybeUnref = timer as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === 'function') {
      try {
        maybeUnref.unref();
      } catch {
        // Timer cleanup is handled by clearTimeout below.
      }
    }
  }
  try {
    const fetchPromise = fetchFn(url, { ...init, signal: controller.signal });
    const res = await Promise.race([fetchPromise, abortPromise]);
    if (callerAborted || callerSignal?.aborted) throw new SyncError('cancelled');
    if (timedOut) throw new SyncError('timeout');
    return res;
  } catch (e) {
    if (e instanceof SyncError) throw e;
    if (callerAborted || callerSignal?.aborted) throw new SyncError('cancelled');
    if (timedOut) throw new SyncError('timeout');
    throw networkError(e);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (subscribed && callerLike && typeof callerLike.removeEventListener === 'function') {
      try {
        callerLike.removeEventListener('abort', onCallerAbort);
      } catch {
        // Listener cleanup is best effort.
      }
    }
  }
}

function pinQuery(pin: string): string {
  return `pin=${encodeURIComponent(pin)}`;
}

// The query param stays for the current desktop protocol; the header is sent alongside it.
function pinHeaders(pin: string): Record<string, string> {
  return { 'X-Darspack-Pin': pin };
}

/** GET /api/sync-manifest — 404 means an old desktop without sync. */
export async function fetchManifest(
  baseUrl: string,
  pin: string,
  opts?: SyncRequestOptions,
): Promise<RemoteManifest> {
  const url = `${baseUrl}/api/sync-manifest?${pinQuery(pin)}`;
  const res = await callFetch(
    url,
    { method: 'GET', headers: pinHeaders(pin) },
    opts,
    SYNC_MANIFEST_TIMEOUT_MS,
  );
  if (res.status === 404) throw new SyncError('old-desktop', res.status);
  if (res.status !== 200) await throwForStatus(res);
  let raw: unknown;
  try {
    raw = await readJsonBody(res);
  } catch (e) {
    if (e instanceof SyncError) throw e;
    throw new SyncError('bad-response', res.status);
  }
  return parseManifest(raw);
}

function downloadLimit(opts?: SyncRequestOptions): number {
  const value = opts?.maxBytes;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : MAX_SYNC_DOWNLOAD_BYTES;
}

function contentLengthOf(res: SyncFetchResponse): number | null {
  const headers = res.headers as
    | { get?: (name: string) => string | null }
    | Record<string, string>
    | undefined;
  if (!headers) return null;
  let raw: string | null | undefined;
  if (typeof (headers as { get?: unknown }).get === 'function') {
    try {
      raw = (headers as { get: (name: string) => string | null }).get('content-length');
    } catch {
      return null;
    }
  } else if (typeof headers === 'object') {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-length') {
        raw = (headers as Record<string, string>)[key];
        break;
      }
    }
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** GET /api/file/<id>?download=1 — the stored bytes of one desktop row. */
export async function downloadRemoteFile(
  baseUrl: string,
  pin: string,
  remoteId: number,
  opts?: SyncRequestOptions,
): Promise<Uint8Array> {
  const url = `${baseUrl}/api/file/${remoteId}?${pinQuery(pin)}&download=1`;
  const res = await callFetch(
    url,
    { method: 'GET', headers: pinHeaders(pin) },
    opts,
    SYNC_TRANSFER_TIMEOUT_MS,
  );
  if (res.status !== 200) await throwForStatus(res);
  const limit = downloadLimit(opts);
  const declared = contentLengthOf(res);
  if (declared !== null && declared > limit) {
    throw new SyncError('too-large', res.status);
  }
  let bytes: Uint8Array;
  if (typeof res.arrayBuffer === 'function') {
    bytes = new Uint8Array(await res.arrayBuffer());
  } else if (typeof res.text === 'function') {
    bytes = new TextEncoder().encode(await res.text());
  } else {
    throw new SyncError('bad-response', res.status);
  }
  if (bytes.byteLength > limit) throw new SyncError('too-large', res.status);
  return bytes;
}

export interface UploadLocalArgs {
  name: string;
  sha256: string;
  meta: Omit<SyncMetaRecord, 'sha256'>;
}

export interface UploadLocalResult {
  status: 'imported' | 'duplicate';
  message: string;
  sha256: string;
  metaApplied: string[];
  metaConflicts: string[];
  rows: number;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string');
}

/**
 * POST /api/sync-upload with the raw file bytes as the body and the
 * sender's confirmed metadata as query parameters (tags repeated).
 * Both `imported` and `duplicate` answers are success.
 */
export async function uploadLocalFile(
  baseUrl: string,
  pin: string,
  args: UploadLocalArgs,
  bytes: Uint8Array,
  opts?: SyncRequestOptions,
): Promise<UploadLocalResult> {
  const params = new URLSearchParams();
  params.set('pin', pin);
  params.set('name', args.name);
  params.set('sha256', args.sha256);
  const meta = args.meta;
  if (meta.subject) params.set('subject', meta.subject);
  if (meta.chapter !== null) params.set('chapter', String(meta.chapter));
  if (meta.lesson !== null) params.set('lesson', String(meta.lesson));
  if (meta.kind) params.set('kind', meta.kind);
  if (meta.schoolYear) params.set('school_year', meta.schoolYear);
  if (meta.note) params.set('note', meta.note);
  for (const tag of meta.tags) params.append('tag', tag);

  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const res = await callFetch(
    `${baseUrl}/api/sync-upload?${params.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', ...pinHeaders(pin) },
      body,
    },
    opts,
    SYNC_TRANSFER_TIMEOUT_MS,
  );
  if (res.status !== 200) await throwForStatus(res);
  let raw: unknown;
  try {
    raw = await readJsonBody(res);
  } catch (e) {
    if (e instanceof SyncError) throw e;
    throw new SyncError('bad-response', res.status);
  }
  if (!isRecord(raw) || (raw.status !== 'imported' && raw.status !== 'duplicate')) {
    const message =
      isRecord(raw) && typeof raw.message === 'string' ? raw.message : undefined;
    throw new SyncError('http', res.status, message);
  }
  return {
    status: raw.status,
    message: typeof raw.message === 'string' ? raw.message : '',
    sha256: typeof raw.sha256 === 'string' ? raw.sha256 : args.sha256,
    metaApplied: stringList(raw.meta_applied),
    metaConflicts: stringList(raw.meta_conflicts),
    rows: intOrNull(raw.rows) ?? 0,
  };
}

export interface SyncMetaResult {
  sha256: string;
  rows: number;
  applied: string[];
  conflicts: string[];
}

/**
 * POST /api/sync-meta with this device's full record for one hash.
 * The server re-derives which fields are blank itself, so sending the
 * whole record can never overwrite a value the desktop already holds.
 */
export async function postSyncMeta(
  baseUrl: string,
  pin: string,
  meta: SyncMetaRecord,
  opts?: SyncRequestOptions,
): Promise<SyncMetaResult> {
  const res = await callFetch(
    `${baseUrl}/api/sync-meta?${pinQuery(pin)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...pinHeaders(pin) },
      body: JSON.stringify({
        sha256: meta.sha256,
        subject: meta.subject,
        chapter: meta.chapter,
        lesson: meta.lesson,
        kind: meta.kind,
        school_year: meta.schoolYear,
        note: meta.note,
        tags: meta.tags,
      }),
    },
    opts,
    SYNC_TRANSFER_TIMEOUT_MS,
  );
  if (res.status !== 200) await throwForStatus(res);
  let raw: unknown;
  try {
    raw = await readJsonBody(res);
  } catch (e) {
    if (e instanceof SyncError) throw e;
    throw new SyncError('bad-response', res.status);
  }
  if (!isRecord(raw)) throw new SyncError('bad-response', res.status);
  return {
    sha256: typeof raw.sha256 === 'string' ? raw.sha256 : meta.sha256,
    rows: intOrNull(raw.rows) ?? 0,
    applied: stringList(raw.applied),
    conflicts: stringList(raw.conflicts),
  };
}
