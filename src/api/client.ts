// LAN API client for the desktop share server (DarsPack web/server.py).
// Every /api/* call carries ?pin=<6-digit PIN>; the desktop answers 403
// {"error":"pin"|"lockout"} otherwise, so those two get dedicated Persian
// messages instead of a generic HTTP failure.
import {
  resolveKind,
  type FileKind,
  type LibraryFile,
  type SearchResponse,
  type SubjectSummary,
  type SubjectsResponse,
} from '../core/types';

export interface LanConfig {
  baseUrl: string;
  pin: string;
}

export type LanErrorCode = 'pin' | 'lockout' | 'http' | 'network' | 'bad-response';

const REQUEST_TIMEOUT_MS = 15_000;

// Same wording as the desktop web client: the user just mistyped a digit,
// or the desktop locked that IP after 5 wrong tries for 30 s.
const PIN_MESSAGE = 'رمز درست نیست؛ دوباره امتحان کنید.';
const LOCKOUT_MESSAGE = 'به دلیل اشتباه پیاپی، ۳۰ ثانیه قفل شد؛ کمی صبر کنید.';
const NETWORK_MESSAGE = 'به کامپیوتر وصل نشد؛ نشانی و وای‌فای را بررسی کنید.';
const TIMEOUT_MESSAGE = 'رایانه دیر جواب داد؛ نشانی و وای‌فای را بررسی کنید.';
const BAD_RESPONSE_MESSAGE = 'پاسخ رایانه خوانا نبود؛ دوباره تلاش کنید.';

export class LanError extends Error {
  readonly code: LanErrorCode;
  readonly status?: number;

  constructor(code: LanErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'LanError';
    this.code = code;
    if (status !== undefined) this.status = status;
    // Transpiled Error subclasses break instanceof without this fix-up.
    Object.setPrototypeOf(this, LanError.prototype);
  }
}

// The desktop binds port 0 and lets the OS pick an ephemeral port, so the
// user types host:port exactly as shown on the share screen — there is no
// fixed default port to fall back to.
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(/\/+$/, '');
  if (!stripped) return '';
  if (stripped.startsWith('//')) return `http:${stripped}`;
  return /^https?:\/\//i.test(stripped) ? stripped : `http://${stripped}`;
}

export interface SearchFilters {
  query?: string;
  subjectId?: number | null;
  kind?: FileKind | null;
  unclassified?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIntOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

// The desktop is trusted but version-skewed shapes must not crash the
// list screen: missing fields fall back to the contract defaults.
function coerceFile(raw: unknown): LibraryFile | null {
  if (!isRecord(raw)) return null;
  const rawKind = raw.kind;
  const file: LibraryFile = {
    id: toIntOrNull(raw.id) ?? 0,
    name: toStringOrNull(raw.name) ?? '',
    subject: toStringOrNull(raw.subject),
    chapter: toIntOrNull(raw.chapter),
    lesson: toIntOrNull(raw.lesson),
    kind: typeof rawKind === 'string' ? (resolveKind(rawKind) ?? null) : null,
    size: toIntOrNull(raw.size) ?? 0,
    available: Boolean(raw.available),
  };
  // Not sent by the desktop search payload today; keep them when a newer
  // desktop sends them so the UI never special-cases the shape.
  const schoolYear = raw.schoolYear;
  if (typeof schoolYear === 'string' || schoolYear === null) file.schoolYear = schoolYear;
  const note = raw.note;
  if (typeof note === 'string') file.note = note;
  if (Array.isArray(raw.tags)) file.tags = raw.tags.filter((t): t is string => typeof t === 'string');
  const importedAt = raw.importedAt;
  if (typeof importedAt === 'string') file.importedAt = importedAt;
  return file;
}

function coerceSubject(raw: unknown): SubjectSummary | null {
  if (!isRecord(raw)) return null;
  return {
    id: toIntOrNull(raw.id) ?? 0,
    name: toStringOrNull(raw.name) ?? '',
    count: toIntOrNull(raw.count) ?? 0,
  };
}

export function createLanClient(config: LanConfig, fetchFn: typeof fetch = fetch) {
  // Settings are saved normalized already; normalizing again keeps a raw
  // paste like "192.168.1.5:52341/" from producing "//api" URLs.
  const effectiveConfig: LanConfig = { baseUrl: normalizeBaseUrl(config.baseUrl), pin: config.pin };
  const { baseUrl, pin } = effectiveConfig;

  async function getJson(path: string, params: URLSearchParams): Promise<unknown> {
    params.set('pin', pin);
    const url = `${baseUrl}${path}?${params.toString()}`;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchFn(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    } catch {
      throw new LanError('network', timedOut ? TIMEOUT_MESSAGE : NETWORK_MESSAGE);
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) {
      // Desktop sends 403 here; 401 gets the same treatment so a future
      // desktop/proxy cannot turn a wrong PIN into a generic error.
      let code: LanErrorCode = 'pin';
      try {
        const body: unknown = await res.json();
        if (isRecord(body) && body.error === 'lockout') code = 'lockout';
      } catch {
        // Empty/non-JSON body on 401/403 is still a PIN failure.
      }
      throw new LanError(
        code,
        code === 'lockout' ? LOCKOUT_MESSAGE : PIN_MESSAGE,
        res.status,
      );
    }
    if (!res.ok) {
      throw new LanError('http', `پاسخ رایانه خطا بود (کد ${res.status})؛ دوباره تلاش کنید.`, res.status);
    }
    try {
      return await res.json();
    } catch {
      throw new LanError('bad-response', BAD_RESPONSE_MESSAGE, res.status);
    }
  }

  function badResponse(): LanError {
    return new LanError('bad-response', BAD_RESPONSE_MESSAGE);
  }

  async function search(filters: SearchFilters = {}): Promise<SearchResponse> {
    const params = new URLSearchParams();
    const q = filters.query?.trim();
    if (q) params.set('q', q);
    if (filters.subjectId != null) params.set('subject_id', String(filters.subjectId));
    if (filters.kind != null) params.set('kind', filters.kind);
    // Desktop _flag_param accepts "1"/"true"; "1" matches the web client.
    if (filters.unclassified) params.set('unclassified', '1');
    const body = await getJson('/api/search', params);
    if (!isRecord(body) || !Array.isArray(body.files)) throw badResponse();
    const files = body.files.map(coerceFile).filter((f): f is LibraryFile => f !== null);
    const total = toIntOrNull(body.total) ?? files.length;
    const truncated =
      typeof body.truncated === 'boolean' ? body.truncated : total > files.length;
    return { files, total, truncated };
  }

  async function subjects(): Promise<SubjectsResponse> {
    const body = await getJson('/api/subjects', new URLSearchParams());
    if (!isRecord(body) || !Array.isArray(body.subjects)) throw badResponse();
    return {
      subjects: body.subjects.map(coerceSubject).filter((s): s is SubjectSummary => s !== null),
      unclassified: toIntOrNull(body.unclassified) ?? 0,
    };
  }

  async function manifest(): Promise<unknown> {
    // Raw catalog map {sha256: {name, size}} — sync consumers own its shape.
    return getJson('/api/manifest', new URLSearchParams());
  }

  function fileUrl(id: number): string {
    const params = new URLSearchParams({ pin });
    return `${baseUrl}/api/file/${id}?${params.toString()}`;
  }

  return { search, subjects, manifest, fileUrl, config: effectiveConfig };
}
