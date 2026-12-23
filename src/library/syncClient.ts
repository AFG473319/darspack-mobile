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
import { concatChunks, STREAM_CHUNK_BYTES } from './streaming';
import type { ChunkPull, ChunkSink } from './streaming';
import {
  MAX_SYNC_UNKNOWN_SIZE_DOWNLOAD_BYTES,
  type RemoteFile,
  type RemoteManifest,
  type RemoteTrashed,
  type SyncMetaRecord,
} from './syncPlan';

export const SYNC_MANIFEST_FORMAT = 'darspack-sync-manifest';

/** Largest upload the desktop server accepts (200 MiB). */
export const MAX_SYNC_UPLOAD_BYTES = 200 * 1024 * 1024;

/** Largest download accepted from the desktop server (512 MiB). */
export const MAX_SYNC_DOWNLOAD_BYTES = 512 * 1024 * 1024;

/**
 * Largest body the whole-buffer download fallback may read (32 MiB).
 * When the fetch implementation offers no streaming body reader, the
 * body is held in memory whole before it can be sliced to the sink,
 * so bodies above this cap — or with no declared length proving they
 * fit — are refused before any whole-body read instead of being
 * allocated unbounded.
 */
export const MAX_SYNC_DOWNLOAD_FALLBACK_BYTES = MAX_SYNC_UNKNOWN_SIZE_DOWNLOAD_BYTES;

/**
 * Largest upload sent as one collected buffer (32 MiB). Uploads above
 * this size need a verified streaming request body (see
 * `allowStreamingBody`); the buffered path otherwise holds the file
 * in memory and must stay within what that can survive.
 */
export const MAX_SYNC_UPLOAD_BUFFERED_BYTES = 32 * 1024 * 1024;

/** Byte cap for a sync manifest body (16 MiB). */
export const MAX_SYNC_MANIFEST_BYTES = 16 * 1024 * 1024;

/** Byte cap for small JSON responses (upload result, sync-meta). */
export const MAX_SYNC_JSON_BYTES = 1024 * 1024;

/** Byte cap for error bodies read only for their `error` field. */
export const MAX_SYNC_ERROR_BODY_BYTES = 64 * 1024;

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

/** One step of a streamed response body. */
export interface SyncBodyStep {
  done: boolean;
  value?: Uint8Array;
}

/** Reader over a streamed response body (fetch `body.getReader()` shape). */
export interface SyncBodyReader {
  read(): Promise<SyncBodyStep>;
  cancel?: () => Promise<void> | void;
}

/**
 * Streamed response body, when the fetch implementation offers one.
 * React Native's fetch does not reliably stream response bodies, so
 * this stays optional: downloads without a streaming reader use the
 * `arrayBuffer()` fallback, which is refused above
 * `MAX_SYNC_DOWNLOAD_FALLBACK_BYTES` (see `forEachResponseChunk`).
 */
export interface SyncBodyLike {
  getReader?: () => SyncBodyReader | null;
  [Symbol.asyncIterator]?: () => { next(): Promise<SyncBodyStep>; return?(): Promise<unknown> };
}

export interface SyncFetchResponse {
  status: number;
  ok?: boolean;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  body?: SyncBodyLike | null;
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
  | 'response-too-large'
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
  'response-too-large': 'پاسخ رایانه بزرگ‌تر از حد مجاز است.',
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
 * Expand an IPv6 literal (without brackets) to its eight 16-bit
 * groups, or null when it is not a valid literal. A dotted-IPv4 tail
 * counts as the final two groups; a zone identifier is not accepted.
 */
function expandIpv6Groups(addr: string): number[] | null {
  if (typeof addr !== 'string' || !addr || addr.includes('%')) return null;
  const text = addr.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(text)) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const parts = side.split(':');
    const groups: number[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i] ?? '';
      if (part.includes('.')) {
        if (i !== parts.length - 1) return null;
        const octets = part.split('.');
        if (octets.length !== 4) return null;
        const nums: number[] = [];
        for (const octet of octets) {
          if (!/^\d+$/.test(octet)) return null;
          const n = Number(octet);
          if (n > 255) return null;
          nums.push(n);
        }
        groups.push(((nums[0] ?? 0) << 8) | (nums[1] ?? 0), ((nums[2] ?? 0) << 8) | (nums[3] ?? 0));
      } else if (/^[0-9a-f]{1,4}$/.test(part)) {
        groups.push(Number.parseInt(part, 16));
      } else {
        return null;
      }
    }
    return groups;
  };
  const halves = text.split('::');
  if (halves.length > 2) return null;
  if (halves.length === 2) {
    const left = parseSide(halves[0] ?? '');
    const right = parseSide(halves[1] ?? '');
    if (left === null || right === null) return null;
    const zeros = 8 - (left.length + right.length);
    if (zeros < 1) return null;
    return [...left, ...Array.from({ length: zeros }, () => 0), ...right];
  }
  const groups = parseSide(text);
  return groups !== null && groups.length === 8 ? groups : null;
}

function isValidIpv6Literal(addr: string): boolean {
  return expandIpv6Groups(addr) !== null;
}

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
  if (!hostPort) return null;

  if (hostPort.startsWith('[')) {
    const end = hostPort.indexOf(']');
    if (end < 0) return null;
    const hostInner = hostPort.slice(1, end);
    if (!isValidIpv6Literal(hostInner)) return null;
    const tail = hostPort.slice(end + 1);
    let ipv6Port: number;
    if (tail === '') {
      ipv6Port = scheme === 'https' ? 443 : 80;
    } else if (tail.startsWith(':')) {
      const portText = tail.slice(1);
      if (!/^\d+$/.test(portText)) return null;
      ipv6Port = Number(portText);
      if (ipv6Port < 1 || ipv6Port > 65535) return null;
    } else {
      return null;
    }
    return `${scheme}://[${hostInner.toLowerCase()}]:${ipv6Port}`;
  }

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
  const groups = expandIpv6Groups(host);
  if (!groups) return false;
  if (groups.every((g, i) => (i === 7 ? g === 1 : g === 0))) return true; // ::1
  const first = groups[0] ?? 0;
  return (first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00;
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

/**
 * Dotted name suffixes that only resolve on a local network (mDNS and
 * router-assigned LAN names). Single-label names are not accepted:
 * resolver search domains can expand them to public names, and plain
 * dotted public names (example.com) are not local either.
 */
const LAN_HOST_SUFFIXES: readonly string[] = [
  '.local',
  '.lan',
  '.internal',
  '.localhost',
  '.home.arpa',
  '.home',
];

/**
 * Whether a host is a private/loopback/link-local IP literal,
 * `localhost`, or a dotted LAN name. Resolution is never consulted:
 * only literal addresses and known LAN suffixes count as local.
 */
export function isPrivateOrLocalHost(host: string): boolean {
  if (typeof host !== 'string') return false;
  const candidate = hostCandidate(host);
  if (!candidate) return false;
  if (candidate.includes(':')) {
    return isLocalIpv6(candidate);
  }
  if (candidate.length > 253 || !LOCAL_HOST_RE.test(candidate)) return false;
  if (candidate === 'localhost') return true;
  const octets = ipv4Octets(candidate);
  if (octets) return isPrivateIpv4(octets);
  if (/^\d+(\.\d+)+$/.test(candidate)) return false;
  return LAN_HOST_SUFFIXES.some(
    (suffix) => candidate.endsWith(suffix) && candidate.length > suffix.length,
  );
}

/**
 * Lowest port a local sync peer may listen on. The desktop share
 * server binds a high/ephemeral port (its QR address uses one, e.g.
 * 65014, and the manual-entry placeholder is 8765), so privileged
 * ports — other services such as SSH or a router admin page — are
 * never treated as the desktop peer.
 */
export const MIN_LOCAL_SYNC_PORT = 1024;

function localSyncPortAllowed(port: number): boolean {
  return Number.isFinite(port) && port >= MIN_LOCAL_SYNC_PORT && port <= 65535;
}

/**
 * Whether a sync address targets a private or local host on an
 * allowed local port (see `MIN_LOCAL_SYNC_PORT`). Addresses that
 * `parseSyncAddress` accepts but that are public, single-label, or on
 * a privileged port are not local peers.
 */
export function isLocalSyncAddress(address: string): boolean {
  if (typeof address !== 'string') return false;
  const parsed = parseSyncAddress(address);
  if (parsed) {
    const authority = parsed.slice(parsed.indexOf('://') + 3);
    if (authority.startsWith('[')) {
      const end = authority.indexOf(']');
      if (end < 0) return false;
      const tail = authority.slice(end + 1);
      const port = tail.startsWith(':') ? Number(tail.slice(1)) : Number.NaN;
      return localSyncPortAllowed(port) && isPrivateOrLocalHost(authority.slice(0, end + 1));
    }
    const parts = authority.split(':');
    const host = parts[0] ?? '';
    const port = Number(parts[1] ?? '');
    return localSyncPortAllowed(port) && isPrivateOrLocalHost(host);
  }
  let rest = latinDigits(address)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/\s+/g, '');
  let scheme = 'http';
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(rest);
  if (schemeMatch) {
    const name = (schemeMatch[1] ?? '').toLowerCase();
    if (name !== 'http' && name !== 'https') return false;
    scheme = name;
    rest = rest.slice(schemeMatch[0].length);
  }
  rest = rest.split(/[/?#]/)[0] ?? '';
  rest = rest.slice(rest.lastIndexOf('@') + 1);
  if (rest.startsWith('[')) {
    const end = rest.indexOf(']');
    if (end < 0) return false;
    const tail = rest.slice(end + 1);
    if (!tail.startsWith(':')) return false; // no port: the scheme default is privileged
    const portText = tail.slice(1);
    if (!/^\d+$/.test(portText) || !localSyncPortAllowed(Number(portText))) return false;
    return isPrivateOrLocalHost(rest);
  }
  const firstColon = rest.indexOf(':');
  if (firstColon >= 0 && rest.indexOf(':', firstColon + 1) < 0) {
    const portText = rest.slice(firstColon + 1);
    if (!/^\d+$/.test(portText) || !localSyncPortAllowed(Number(portText))) return false;
  } else {
    if (!localSyncPortAllowed(scheme === 'https' ? 443 : 80)) return false;
  }
  return isPrivateOrLocalHost(rest);
}

export type SyncAddressHostKind = 'ipv4' | 'ipv6' | 'localhost' | 'dns-name' | 'unknown';

/**
 * Host kind of a sync address, from its parsed form. A `dns-name`
 * host (a LAN-suffix or other name, not an IP literal) is resolved by
 * the device's resolver, so the machine that answers is not the
 * numeric address shown; callers should surface that distinctly
 * before a PIN is sent to whatever answers.
 */
export function syncAddressHostKind(address: string): SyncAddressHostKind {
  const parsed = parseSyncAddress(address);
  if (!parsed) return 'unknown';
  const authority = parsed.slice(parsed.indexOf('://') + 3);
  if (authority.startsWith('[')) return 'ipv6';
  const host = (authority.split(':')[0] ?? '').toLowerCase();
  if (host === 'localhost') return 'localhost';
  if (ipv4Octets(host) !== null) return 'ipv4';
  return 'dns-name';
}

/** True when the address host is a DNS name rather than an IP literal. */
export function syncAddressNeedsNameWarning(address: string): boolean {
  return syncAddressHostKind(address) === 'dns-name';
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
  const declaredSize = intOrNull(entry.size);
  const declaredSizeKnown = declaredSize !== null && declaredSize >= 0;
  const size = declaredSizeKnown ? declaredSize : 0;
  const name = cappedString(entry.name);
  const importedAt = cappedString(entry.imported_at);
  return {
    sha256,
    id: id !== null && id >= 1 ? id : 0,
    name: name ?? 'فایل',
    size,
    sizeKnown: declaredSizeKnown,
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
  if (e instanceof Error) return e.name === 'AbortError';
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * Deadline/abort guard spanning one whole request including its
 * response body: the timer stays armed after headers arrive (and can
 * be reset after each downloaded chunk, making it an inactivity
 * deadline for transfers), and `guard` races body reads against
 * caller aborts and timeouts even when a read ignores the signal.
 */
interface SyncGuard {
  readonly signal: AbortSignal;
  timedOut: () => boolean;
  guard: <T>(promise: Promise<T>) => Promise<T>;
  reset: () => void;
  finish: () => void;
}

function createSyncGuard(opts: SyncRequestOptions | undefined, timeoutMs: number): SyncGuard {
  const callerSignal = opts?.signal;
  const controller = new AbortController();
  let timedOut = false;
  let callerAborted = false;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: (error: unknown) => void = () => undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  abortPromise.catch(() => undefined);
  const onControllerAbort = (): void => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    rejectAbort(err);
  };
  try {
    controller.signal.addEventListener('abort', onControllerAbort);
  } catch {
    // Guard checks below still apply.
  }
  const onCallerAbort = (): void => {
    callerAborted = true;
    try {
      controller.abort();
    } catch {
      // The guard race still settles through abortPromise.
    }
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
      // A signal without usable listener support is polled in guard.
    }
  }
  const schedule = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (finished || !Number.isFinite(timeoutMs)) return;
    timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        // The guard race still settles through abortPromise.
      }
    }, Math.max(0, timeoutMs));
    const maybeUnref = timer as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === 'function') {
      try {
        maybeUnref.unref();
      } catch {
        // Timer cleanup is handled by finish below.
      }
    }
  };
  schedule();
  const guard = async <T>(promise: Promise<T>): Promise<T> => {
    if (timedOut) throw new SyncError('timeout');
    if (callerAborted || callerSignal?.aborted) throw new SyncError('cancelled');
    try {
      return await Promise.race([promise, abortPromise]);
    } catch (e) {
      if (e instanceof SyncError) throw e;
      if (timedOut) throw new SyncError('timeout');
      if (callerAborted || callerSignal?.aborted || controller.signal.aborted) {
        throw new SyncError('cancelled');
      }
      throw e;
    }
  };
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    guard,
    reset: () => {
      if (!finished && !timedOut && !callerAborted) schedule();
    },
    finish: () => {
      finished = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      try {
        controller.signal.removeEventListener?.('abort', onControllerAbort);
      } catch {
        // Listener cleanup is best effort.
      }
      if (subscribed && callerLike && typeof callerLike.removeEventListener === 'function') {
        try {
          callerLike.removeEventListener('abort', onCallerAbort);
        } catch {
          // Listener cleanup is best effort.
        }
      }
    },
  };
}

function networkError(e: unknown): SyncError {
  if (e instanceof SyncError) return e;
  if (isAbortError(e)) return new SyncError('cancelled');
  return new SyncError('unreachable');
}

/** UTF-8 byte length of a string, computed without encoding a copy. */
function utf8ByteLength(text: string): number {
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      total += 1;
    } else if (code < 0x800) {
      total += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        total += 4;
        i += 1;
      } else {
        total += 3;
      }
    } else {
      total += 3;
    }
  }
  return total;
}

/**
 * Read a streamed body as text with `maxBytes` enforced as chunks
 * arrive (an over-cap chunk is rejected and the reader cancelled
 * before it is kept). Returns null when the body offers no streaming
 * reader, so the caller can fall back to `text()`/`arrayBuffer()`.
 */
async function readStreamedTextBounded(
  res: SyncFetchResponse,
  guard: SyncGuard | undefined,
  maxBytes: number,
): Promise<string | null> {
  const body = res.body;
  if (!body) return null;
  const decoder = new TextDecoder();
  let total = 0;
  const parts: string[] = [];
  const accept = (chunk: Uint8Array): void => {
    if (total + chunk.length > maxBytes) {
      throw new SyncError('response-too-large', res.status);
    }
    total += chunk.length;
    parts.push(decoder.decode(chunk, { stream: true }));
  };

  if (typeof body.getReader === 'function') {
    let reader: SyncBodyReader | null = null;
    try {
      reader = body.getReader();
    } catch {
      reader = null;
    }
    if (reader) {
      try {
        for (;;) {
          const step = guard ? await guard.guard(reader.read()) : await reader.read();
          if (step.done) break;
          if (step.value) accept(step.value);
        }
      } catch (e) {
        try {
          await reader.cancel?.();
        } catch {
          // The read error below is the one that matters.
        }
        throw e;
      }
      parts.push(decoder.decode());
      return parts.join('');
    }
  }

  const asyncIteratorFn = body[Symbol.asyncIterator];
  if (typeof asyncIteratorFn === 'function') {
    const iterator = asyncIteratorFn.call(body);
    try {
      for (;;) {
        const step = guard ? await guard.guard(iterator.next()) : await iterator.next();
        if (step.done) break;
        if (step.value) accept(step.value);
      }
    } catch (e) {
      try {
        await iterator.return?.();
      } catch {
        // The read error below is the one that matters.
      }
      throw e;
    }
    parts.push(decoder.decode());
    return parts.join('');
  }
  return null;
}

/**
 * Parse a JSON response body with `maxBytes` enforced before parsing:
 * a declared length over the cap is refused unread, streamed and
 * whole-text bodies are measured as they are read, and a `json()`-only
 * response (no readable body of its own) is measured after parsing as
 * a last resort. Parse failures propagate for the caller to map.
 */
async function readBoundedJson(
  res: SyncFetchResponse,
  guard: SyncGuard | undefined,
  maxBytes: number,
): Promise<unknown> {
  const declared = contentLengthOf(res);
  if (declared !== null && declared > maxBytes) {
    throw new SyncError('response-too-large', res.status);
  }
  const streamed = await readStreamedTextBounded(res, guard, maxBytes);
  if (streamed !== null) return JSON.parse(streamed) as unknown;
  if (typeof res.text === 'function') {
    const text = guard ? await guard.guard(res.text()) : await res.text();
    if (utf8ByteLength(text) > maxBytes) {
      throw new SyncError('response-too-large', res.status);
    }
    return JSON.parse(text) as unknown;
  }
  if (typeof res.arrayBuffer === 'function') {
    const buffer = guard ? await guard.guard(res.arrayBuffer()) : await res.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new SyncError('response-too-large', res.status);
    }
    return JSON.parse(new TextDecoder().decode(buffer)) as unknown;
  }
  if (typeof res.json === 'function') {
    const value = guard ? await guard.guard(res.json()) : await res.json();
    const serialized = JSON.stringify(value);
    if (typeof serialized === 'string' && utf8ByteLength(serialized) > maxBytes) {
      throw new SyncError('response-too-large', res.status);
    }
    return value;
  }
  throw new SyncError('bad-response', res.status);
}

async function guardedJson(
  res: SyncFetchResponse,
  guard?: SyncGuard,
  maxBytes: number = MAX_SYNC_JSON_BYTES,
): Promise<unknown> {
  return readBoundedJson(res, guard, maxBytes);
}

async function errorField(res: SyncFetchResponse, guard?: SyncGuard): Promise<string | null> {
  try {
    const body = await guardedJson(res, guard, MAX_SYNC_ERROR_BODY_BYTES);
    if (isRecord(body) && typeof body.error === 'string') return body.error;
  } catch (e) {
    // A deadline/cancellation during the error body is the real error.
    if (e instanceof SyncError && (e.code === 'timeout' || e.code === 'cancelled')) throw e;
    // A non-JSON error body still maps from the status alone.
  }
  return null;
}

/** An error body already read (and consumed) by an earlier step. */
interface PreReadErrorInfo {
  readonly error: string | null;
}

/** Throw the SyncError a non-200 answer stands for. */
async function throwForStatus(
  res: SyncFetchResponse,
  guard?: SyncGuard,
  preRead?: PreReadErrorInfo,
): Promise<never> {
  const { status } = res;
  if (status === 403) {
    const err = preRead ? preRead.error : await errorField(res, guard);
    throw new SyncError(err === 'lockout' ? 'lockout' : 'wrong-pin', status);
  }
  if (status === 400) {
    const err = preRead ? preRead.error : await errorField(res, guard);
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
  guard?: SyncGuard,
): Promise<SyncFetchResponse> {
  const fetchFn = resolveFetch(opts);
  if (guard) {
    // The caller owns the guard (timer and listeners stay alive for
    // the response body); this branch only races the fetch itself.
    try {
      const res = await guard.guard(fetchFn(url, { ...init, signal: guard.signal }));
      if (opts?.signal?.aborted) throw new SyncError('cancelled');
      if (guard.timedOut()) throw new SyncError('timeout');
      return res;
    } catch (e) {
      if (e instanceof SyncError) throw e;
      if (opts?.signal?.aborted) throw new SyncError('cancelled');
      if (guard.timedOut()) throw new SyncError('timeout');
      throw networkError(e);
    }
  }
  const callerSignal = opts?.signal;
  const timeoutMs = opts?.timeoutMs ?? defaultTimeoutMs;
  let timedOut = false;
  let callerAborted = false;
  const controller = new AbortController();
  let rejectOnAbort: ((error: unknown) => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectOnAbort = reject;
  });
  void abortPromise.catch(() => undefined);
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

function pinHeaders(pin: string): Record<string, string> {
  return { 'X-Darspack-Pin': pin };
}

/**
 * PIN transport per desktop host. Protocol v1 desktops read the PIN
 * from the query string, where it lands in request logs; newer
 * desktops read the `X-Darspack-Pin` header instead. Requests go
 * header-first (no PIN in the URL); the query form is retried only
 * when a 403 body signals that the PIN was not seen at all (missing /
 * not-seen wording), never for a wrong PIN or a lockout, and never
 * with a file-upload body, which is sent exactly once. The transport
 * that succeeded is remembered for that host for the rest of the
 * session, so later requests go straight to the working form. The
 * first response body is consumed or cancelled before any retry.
 */
type PinTransport = 'header' | 'query';
const pinTransportByBaseUrl = new Map<string, PinTransport>();

/** Forget remembered per-host PIN transports (tests / reconnects). */
export function clearSyncPinTransportCache(): void {
  pinTransportByBaseUrl.clear();
}

function isSuccessResponse(res: SyncFetchResponse): boolean {
  if (typeof res.ok === 'boolean') return res.ok;
  return res.status >= 200 && res.status < 300;
}

interface PinAttempt {
  res: SyncFetchResponse;
  guard: SyncGuard;
  transport: PinTransport;
  /** Error field already read from this response, when a retry decision consumed it. */
  bodyError?: PreReadErrorInfo;
}

const PIN_NOT_SEEN_ERRORS: ReadonlySet<string> = new Set([
  'pin-not-seen',
  'not-seen',
  'pin-missing',
  'missing-pin',
  'pin-required',
  'pin-absent',
  'absent-pin',
  'no-pin',
  'pin-not-provided',
  'not-provided',
  'pin-unsupported',
  'unsupported-pin',
]);

/**
 * Whether a 403 error field says the PIN was not seen (so the query
 * form may be tried), as opposed to a wrong PIN or a lockout, which
 * must never be retried in the other transport.
 */
function pinNotSeen(error: string | null): boolean {
  if (!error) return false;
  const e = error.trim().toLowerCase().replace(/_/g, '-');
  if (PIN_NOT_SEEN_ERRORS.has(e)) return true;
  return (
    e.includes('pin') &&
    (e.includes('missing') ||
      e.includes('absent') ||
      e.includes('not seen') ||
      e.includes('not-seen') ||
      e.includes('not provided') ||
      e.includes('required') ||
      e.includes('unsupported'))
  );
}

/** Best-effort consume/cancel of a response body before a retry. */
async function discardResponseBody(res: SyncFetchResponse, guard: SyncGuard): Promise<void> {
  const body = res.body;
  if (body && typeof body.getReader === 'function') {
    let reader: SyncBodyReader | null = null;
    try {
      reader = body.getReader();
    } catch {
      reader = null;
    }
    if (reader) {
      try {
        await reader.cancel?.();
      } catch {
        // Best effort: the retry decision is already made.
      }
      return;
    }
  }
  const asyncIteratorFn = body?.[Symbol.asyncIterator];
  if (typeof asyncIteratorFn === 'function') {
    try {
      await asyncIteratorFn.call(body).return?.();
    } catch {
      // Best effort: the retry decision is already made.
    }
    return;
  }
  try {
    if (typeof res.text === 'function') {
      await guard.guard(res.text());
    } else if (typeof res.json === 'function') {
      await guard.guard(res.json());
    } else if (typeof res.arrayBuffer === 'function') {
      await guard.guard(res.arrayBuffer());
    }
  } catch {
    // Best effort: the retry decision is already made.
  }
}

async function callWithPinTransport(args: {
  baseUrl: string;
  pin: string;
  opts?: SyncRequestOptions;
  defaultTimeoutMs: number;
  headerUrl: string;
  queryUrl: string;
  headerInit: SyncFetchInit;
  queryInit?: SyncFetchInit;
  fallbackStatuses?: readonly number[];
  canRetry?: boolean;
}): Promise<PinAttempt> {
  const attempt = async (transport: PinTransport): Promise<PinAttempt> => {
    const guard = createSyncGuard(args.opts, args.opts?.timeoutMs ?? args.defaultTimeoutMs);
    try {
      const res = await callFetch(
        transport === 'header' ? args.headerUrl : args.queryUrl,
        transport === 'header' ? args.headerInit : (args.queryInit ?? args.headerInit),
        args.opts,
        args.defaultTimeoutMs,
        guard,
      );
      return { res, guard, transport };
    } catch (e) {
      guard.finish();
      throw e;
    }
  };
  const preferred = pinTransportByBaseUrl.get(args.baseUrl) ?? 'header';
  const first = await attempt(preferred);
  if (isSuccessResponse(first.res)) {
    pinTransportByBaseUrl.set(args.baseUrl, preferred);
    return first;
  }
  const fallbackStatuses = args.fallbackStatuses ?? [403];
  if (preferred !== 'header' || args.canRetry === false || !fallbackStatuses.includes(first.res.status)) {
    return first;
  }
  // Read (and thereby consume) the first error body to tell a PIN
  // that was never seen from a wrong PIN or a lockout; only the
  // not-seen case may retry in the other transport.
  let firstError: string | null;
  try {
    firstError = await errorField(first.res, first.guard);
  } catch (e) {
    first.guard.finish();
    throw e;
  }
  first.bodyError = { error: firstError };
  if (!pinNotSeen(firstError)) {
    return first;
  }
  await discardResponseBody(first.res, first.guard);
  first.guard.finish();
  const second = await attempt('query');
  if (isSuccessResponse(second.res)) {
    pinTransportByBaseUrl.set(args.baseUrl, 'query');
  }
  return second;
}

/** GET /api/sync-manifest — 404 means an old desktop without sync. */
export async function fetchManifest(
  baseUrl: string,
  pin: string,
  opts?: SyncRequestOptions,
): Promise<RemoteManifest> {
  const attempt = await callWithPinTransport({
    baseUrl,
    pin,
    opts,
    defaultTimeoutMs: SYNC_MANIFEST_TIMEOUT_MS,
    headerUrl: `${baseUrl}/api/sync-manifest`,
    queryUrl: `${baseUrl}/api/sync-manifest?${pinQuery(pin)}`,
    headerInit: { method: 'GET', headers: pinHeaders(pin) },
  });
  const { res, guard } = attempt;
  try {
    if (res.status === 404) throw new SyncError('old-desktop', res.status);
    if (res.status !== 200) await throwForStatus(res, guard, attempt.bodyError);
    let raw: unknown;
    try {
      raw = await guardedJson(res, guard, MAX_SYNC_MANIFEST_BYTES);
    } catch (e) {
      if (e instanceof SyncError) throw e;
      throw new SyncError('bad-response', res.status);
    }
    return parseManifest(raw);
  } finally {
    guard.finish();
  }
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

/**
 * GET /api/file/<id>?download=1 with the status and declared-size
 * checks applied before any body bytes move. The returned guard
 * stays armed for the body reads and must be finished by the caller.
 */
async function fetchDownloadAttempt(
  baseUrl: string,
  pin: string,
  remoteId: number,
  opts?: SyncRequestOptions,
): Promise<PinAttempt> {
  const attempt = await callWithPinTransport({
    baseUrl,
    pin,
    opts,
    defaultTimeoutMs: SYNC_TRANSFER_TIMEOUT_MS,
    headerUrl: `${baseUrl}/api/file/${remoteId}?download=1`,
    queryUrl: `${baseUrl}/api/file/${remoteId}?${pinQuery(pin)}&download=1`,
    headerInit: { method: 'GET', headers: pinHeaders(pin) },
  });
  const { res, guard } = attempt;
  try {
    if (res.status !== 200) await throwForStatus(res, guard, attempt.bodyError);
    const limit = downloadLimit(opts);
    const declared = contentLengthOf(res);
    if (declared !== null && declared > limit) {
      throw new SyncError('too-large', res.status);
    }
    return attempt;
  } catch (e) {
    guard.finish();
    throw e;
  }
}

/**
 * Feed a download body to `sink` in bounded chunks: streamed readers
 * first, then the async-iterator body, then the `arrayBuffer()` /
 * `text()` fallback sliced into chunk views. The byte limit is
 * enforced as chunks arrive — a chunk that crosses it is rejected
 * before the sink sees it — and the caller's abort signal is checked
 * between chunks. The whole-body fallback holds the body in memory
 * before any chunk exists, so it is refused before reading when the
 * declared length is missing or above
 * `MAX_SYNC_DOWNLOAD_FALLBACK_BYTES`, and the returned length is
 * rechecked against that cap before the first chunk is sunk.
 * Returns the total byte count. On failure the sink may already hold
 * a prefix of the body; discarding it is the caller's job.
 */
async function forEachResponseChunk(
  res: SyncFetchResponse,
  sink: ChunkSink,
  opts?: SyncRequestOptions,
  guard?: SyncGuard,
): Promise<number> {
  const limit = downloadLimit(opts);
  let total = 0;
  let sinkError: unknown = null;
  const throwIfAborted = (): void => {
    if (opts?.signal?.aborted) throw new SyncError('cancelled');
  };
  const emit = async (chunk: Uint8Array): Promise<void> => {
    throwIfAborted();
    if (guard?.timedOut()) throw new SyncError('timeout');
    if (chunk.length === 0) return;
    total += chunk.length;
    if (total > limit) throw new SyncError('too-large', res.status);
    try {
      await sink(chunk);
    } catch (e) {
      // A sink failure (e.g. a full disk) is not a transfer failure:
      // keep the original error for the caller.
      sinkError = e;
      throw e;
    }
    // Progress arrived: restart the inactivity deadline for the
    // next chunk instead of bounding the whole transfer.
    guard?.reset();
  };
  const bodyError = (e: unknown): SyncError => {
    if (e instanceof SyncError) return e;
    if (opts?.signal?.aborted) return new SyncError('cancelled');
    return new SyncError('incomplete', res.status);
  };

  const body = res.body;
  if (body && typeof body.getReader === 'function') {
    let reader: SyncBodyReader | null = null;
    try {
      reader = body.getReader();
    } catch {
      reader = null;
    }
    if (reader) {
      try {
        for (;;) {
          throwIfAborted();
          const readPromise = reader.read();
          const step = guard ? await guard.guard(readPromise) : await readPromise;
          if (step.done) break;
          if (step.value) await emit(step.value);
        }
      } catch (e) {
        try {
          await reader.cancel?.();
        } catch {
          // The body error below is the one that matters.
        }
        throw sinkError !== null ? sinkError : bodyError(e);
      }
      return total;
    }
  }

  const asyncIteratorFn = body?.[Symbol.asyncIterator];
  if (typeof asyncIteratorFn === 'function') {
    const iterator = asyncIteratorFn.call(body);
    try {
      for (;;) {
        throwIfAborted();
        const nextPromise = iterator.next();
        const step = guard ? await guard.guard(nextPromise) : await nextPromise;
        if (step.done) break;
        if (step.value) await emit(step.value);
      }
    } catch (e) {
      try {
        await iterator.return?.();
      } catch {
        // The body error below is the one that matters.
      }
      throw sinkError !== null ? sinkError : bodyError(e);
    }
    return total;
  }

  const fallbackCap = Math.min(limit, MAX_SYNC_DOWNLOAD_FALLBACK_BYTES);
  const declaredFallback = contentLengthOf(res);
  if (declaredFallback === null || declaredFallback > fallbackCap) {
    throw new SyncError('too-large', res.status);
  }
  let bytes: Uint8Array;
  try {
    const readAll = async (): Promise<Uint8Array> => {
      if (typeof res.arrayBuffer === 'function') {
        return new Uint8Array(await res.arrayBuffer());
      }
      if (typeof res.text === 'function') {
        return new TextEncoder().encode(await res.text());
      }
      throw new SyncError('bad-response', res.status);
    };
    bytes = guard ? await guard.guard(readAll()) : await readAll();
  } catch (e) {
    throw bodyError(e);
  }
  if (bytes.length > fallbackCap) {
    throw new SyncError('too-large', res.status);
  }
  for (let offset = 0; offset < bytes.length; offset += STREAM_CHUNK_BYTES) {
    await emit(bytes.subarray(offset, Math.min(bytes.length, offset + STREAM_CHUNK_BYTES)));
  }
  return total;
}

/** GET /api/file/<id>?download=1 — the stored bytes of one desktop row. */
export async function downloadRemoteFile(
  baseUrl: string,
  pin: string,
  remoteId: number,
  opts?: SyncRequestOptions,
): Promise<Uint8Array> {
  const attempt = await fetchDownloadAttempt(baseUrl, pin, remoteId, opts);
  try {
    const chunks: Uint8Array[] = [];
    await forEachResponseChunk(
      attempt.res,
      async (chunk) => {
        chunks.push(chunk);
      },
      opts,
      attempt.guard,
    );
    return concatChunks(chunks);
  } finally {
    attempt.guard.finish();
  }
}

/**
 * Stream one desktop file to `sink` chunk by chunk (the bounded-memory
 * download path: pair with a file writer so a 512 MiB download never
 * sits in memory whole). Returns the byte count; on failure the sink
 * holds at most a prefix of the body and must be discarded.
 */
export async function downloadRemoteFileToSink(
  baseUrl: string,
  pin: string,
  remoteId: number,
  sink: ChunkSink,
  opts?: SyncRequestOptions,
): Promise<number> {
  const attempt = await fetchDownloadAttempt(baseUrl, pin, remoteId, opts);
  try {
    return await forEachResponseChunk(attempt.res, sink, opts, attempt.guard);
  } finally {
    attempt.guard.finish();
  }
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

function uploadUrl(baseUrl: string, pin: string | null, args: UploadLocalArgs): string {
  const params = new URLSearchParams();
  if (pin !== null) params.set('pin', pin);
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
  return `${baseUrl}/api/sync-upload?${params.toString()}`;
}

async function parseUploadResult(
  res: SyncFetchResponse,
  args: UploadLocalArgs,
  guard?: SyncGuard,
): Promise<UploadLocalResult> {
  let raw: unknown;
  try {
    raw = await guardedJson(res, guard);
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

async function postUploadBody(
  baseUrl: string,
  pin: string,
  args: UploadLocalArgs,
  body: unknown,
  opts?: SyncRequestOptions,
): Promise<UploadLocalResult> {
  const init: SyncFetchInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...pinHeaders(pin) },
    body,
  };
  // An upload body is sent exactly once, in whichever transport the
  // host already uses: it is never replayed for the PIN fallback,
  // because the first attempt may already have been processed. The
  // working transport is learned from earlier requests (the manifest
  // fetch that precedes a sync execution) and remembered per host.
  const attempt = await callWithPinTransport({
    baseUrl,
    pin,
    opts,
    defaultTimeoutMs: SYNC_TRANSFER_TIMEOUT_MS,
    headerUrl: uploadUrl(baseUrl, null, args),
    queryUrl: uploadUrl(baseUrl, pin, args),
    headerInit: init,
    canRetry: false,
  });
  const { res, guard } = attempt;
  try {
    if (res.status !== 200) await throwForStatus(res, guard, attempt.bodyError);
    return await parseUploadResult(res, args, guard);
  } finally {
    guard.finish();
  }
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
  if (bytes.byteLength > MAX_SYNC_UPLOAD_BYTES) {
    throw new SyncError('too-large');
  }
  // Reuse the caller's buffer when the view spans it whole instead of
  // copying the bytes a second time for the request body.
  const body =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return postUploadBody(baseUrl, pin, args, body, opts);
}

/** A chunked upload source: declared size plus a pull for the bytes. */
export interface UploadChunkSource {
  size: number;
  pull: ChunkPull;
}

export interface UploadFromSourceOptions extends SyncRequestOptions {
  /**
   * Pass the chunks to fetch as an async-iterable request body. Only
   * enable this for fetch implementations verified to accept
   * streaming bodies — React Native's stock fetch is not assumed to,
   * and otherwise the source is collected into one buffer first,
   * capped at `MAX_SYNC_UPLOAD_BUFFERED_BYTES` (enforced before and
   * while pulling). The full `MAX_SYNC_UPLOAD_BYTES` cap applies to
   * the streaming path only.
   */
  allowStreamingBody?: boolean;
}

/**
 * Upload from a chunk source instead of a whole byte array: the
 * declared size is checked against the upload cap before anything is
 * pulled, the streamed total is checked again as chunks arrive, and
 * (without a streaming-capable fetch) the chunks are concatenated
 * once into the request body — no second copy of the file.
 */
export async function uploadLocalFileFromSource(
  baseUrl: string,
  pin: string,
  args: UploadLocalArgs,
  source: UploadChunkSource,
  opts?: UploadFromSourceOptions,
): Promise<UploadLocalResult> {
  if (source.size > MAX_SYNC_UPLOAD_BYTES) {
    throw new SyncError('too-large');
  }
  if (opts?.allowStreamingBody && typeof Symbol.asyncIterator === 'symbol') {
    let streamed = 0;
    let finished = false;
    const body = {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<SyncBodyStep> => {
          if (finished) return { done: true };
          if (opts?.signal?.aborted) throw new SyncError('cancelled');
          const chunk = await source.pull();
          if (chunk === null) {
            finished = true;
            return { done: true };
          }
          streamed += chunk.length;
          if (streamed > MAX_SYNC_UPLOAD_BYTES) throw new SyncError('too-large');
          return { done: false, value: chunk };
        },
      }),
    };
    // A streamed body is single-use: it cannot be replayed for the
    // query-PIN fallback, so this attempt never retries.
    return postUploadBody(baseUrl, pin, args, body, opts);
  }

  if (source.size > MAX_SYNC_UPLOAD_BUFFERED_BYTES) {
    throw new SyncError('too-large');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    if (opts?.signal?.aborted) throw new SyncError('cancelled');
    const chunk = await source.pull();
    if (chunk === null) break;
    total += chunk.length;
    if (total > MAX_SYNC_UPLOAD_BUFFERED_BYTES) throw new SyncError('too-large');
    chunks.push(chunk);
  }
  return postUploadBody(baseUrl, pin, args, concatChunks(chunks).buffer, opts);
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
  const init: SyncFetchInit = {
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
  };
  const attempt = await callWithPinTransport({
    baseUrl,
    pin,
    opts,
    defaultTimeoutMs: SYNC_TRANSFER_TIMEOUT_MS,
    headerUrl: `${baseUrl}/api/sync-meta`,
    queryUrl: `${baseUrl}/api/sync-meta?${pinQuery(pin)}`,
    headerInit: init,
  });
  const { res, guard } = attempt;
  try {
    if (res.status !== 200) await throwForStatus(res, guard);
    let raw: unknown;
    try {
      raw = await guardedJson(res, guard);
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
  } finally {
    guard.finish();
  }
}
