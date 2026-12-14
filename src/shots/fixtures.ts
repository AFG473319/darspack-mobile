/**
 * Fixed fixture data for the screenshot harness.
 *
 * Everything here is deterministic: fixed ids, sizes, hashes and
 * timestamps, so repeated captures differ only when the UI does.
 * The library fixtures exercise every row variant (each kind badge,
 * duplicate and conflict flags, an unclassified file, a missing
 * file, a long name); duplicates/conflicts and the sync plan are
 * produced by the real flagging/planning code, not hand-built.
 */
import { flagFileIssues } from '../core/dedupe';
import type { FileIssue } from '../core/dedupe';
import { detectFromText } from '../core/detect';
import type { DetectionResult } from '../core/detect';
import type { LibraryFile } from '../core/types';
import { subjectChoices } from '../library/classify';
import { stemOf } from '../library/filenames';
import { planSync } from '../library/syncPlan';
import type { RemoteManifest, SyncPlan, SyncProgress, SyncResult } from '../library/syncPlan';
import { syncErrorFa } from '../library/syncClient';
import type { PlannerTask } from '../planner/tasks';
import type { AiChat, AiModelOption, AiSettings } from '../ai/types';

/** 64-char fake SHA-256 hex (deterministic, distinct per pair). */
function fakeHash(pair: string): string {
  return pair.repeat(32);
}

const mathNotes: LibraryFile = {
  id: 1,
  name: 'جزوه ریاضی فصل ۲.pdf',
  originalName: 'جزوه ریاضی فصل ۲.pdf',
  storedName: '1-file.pdf',
  subject: 'ریاضی',
  chapter: 2,
  lesson: 3,
  kind: 'جزوه',
  size: 2400000,
  hash: fakeHash('a1'),
  available: true,
  schoolYear: '۱۴۰۴-۱۴۰۵',
  note: 'فصل ۲ و ۳ مهم است؛ تمرین‌های آخر فصل حل شود.',
  tags: ['مهم', 'امتحان'],
  importedAt: '2026-09-23T08:30:00.000Z',
};

/** Same-named pair with different content (version conflict). */
const examV1: LibraryFile = {
  id: 2,
  name: 'نمونه\u200Cسوال ریاضی فصل ۲.pdf',
  originalName: 'نمونه\u200Cسوال ریاضی.pdf',
  storedName: '2-file.pdf',
  subject: 'ریاضی',
  chapter: 2,
  lesson: null,
  kind: 'نمونه\u200Cسوال',
  size: 1100000,
  hash: fakeHash('b2'),
  available: true,
  importedAt: '2026-09-24T09:00:00.000Z',
};

const examV2: LibraryFile = {
  id: 3,
  name: 'نمونه\u200Cسوال ریاضی فصل ۲ (نسخه دوم).pdf',
  originalName: 'نمونه\u200Cسوال ریاضی.pdf',
  storedName: '3-file.pdf',
  subject: 'ریاضی',
  chapter: 2,
  lesson: null,
  kind: 'نمونه\u200Cسوال',
  size: 1300000,
  hash: fakeHash('b3'),
  available: true,
  importedAt: '2026-09-25T09:00:00.000Z',
};

/** Exact-content pair under different names (duplicate). */
const worksheetA: LibraryFile = {
  id: 4,
  name: 'کاربرگ علوم تجربی درس ۴.pdf',
  originalName: 'کاربرگ علوم تجربی درس ۴.pdf',
  storedName: '4-file.pdf',
  subject: 'علوم تجربی',
  chapter: null,
  lesson: 4,
  kind: 'کاربرگ',
  size: 640000,
  hash: fakeHash('c4'),
  available: true,
  importedAt: '2026-09-26T09:00:00.000Z',
};

const worksheetB: LibraryFile = {
  id: 5,
  name: 'کاربرگ علوم تجربی درس ۴ (کپی).pdf',
  originalName: 'کاربرگ علوم تجربی درس ۴ (کپی).pdf',
  storedName: '5-file.pdf',
  subject: 'علوم تجربی',
  chapter: null,
  lesson: 4,
  kind: 'کاربرگ',
  size: 640000,
  hash: fakeHash('c4'),
  available: true,
  importedAt: '2026-09-26T10:00:00.000Z',
};

const homework: LibraryFile = {
  id: 6,
  name: 'تکلیف فارسی – انشا.pdf',
  originalName: 'تکلیف فارسی – انشا.pdf',
  storedName: '6-file.pdf',
  subject: 'فارسی',
  chapter: null,
  lesson: null,
  kind: 'تکلیف',
  size: 210000,
  hash: fakeHash('d6'),
  available: true,
  note: 'تا جلسه بعد آماده شود.',
  importedAt: '2026-09-27T09:00:00.000Z',
};

const unclassified: LibraryFile = {
  id: 7,
  name: 'یادداشت‌های کلاسی.pdf',
  originalName: 'یادداشت‌های کلاسی.pdf',
  storedName: '7-file.pdf',
  subject: null,
  chapter: null,
  lesson: null,
  kind: 'سایر',
  size: 3800000,
  hash: fakeHash('e7'),
  available: true,
  importedAt: '2026-09-28T09:00:00.000Z',
};

/** Custom subject (not in the built-in list) + a long wrapping name. */
const geometry: LibraryFile = {
  id: 8,
  name: 'جزوه هندسه – فصل ۱: خط، زاویه و چندضلعی‌های منتظم.pdf',
  originalName: 'جزوه هندسه – فصل ۱: خط، زاویه و چندضلعی‌های منتظم.pdf',
  storedName: '8-file.pdf',
  subject: 'هندسه',
  chapter: 1,
  lesson: 2,
  kind: 'جزوه',
  size: 5200000,
  hash: fakeHash('f8'),
  available: true,
  schoolYear: '۱۴۰۴-۱۴۰۵',
  importedAt: '2026-09-29T09:00:00.000Z',
};

/** Stored copy missing on the device. */
const physicsMissing: LibraryFile = {
  id: 9,
  name: 'جزوه فیزیک فصل ۳.pdf',
  originalName: 'جزوه فیزیک فصل ۳.pdf',
  storedName: '9-file.pdf',
  subject: 'فیزیک',
  chapter: 3,
  lesson: null,
  kind: 'جزوه',
  size: 4100000,
  hash: fakeHash('a9'),
  available: false,
  importedAt: '2026-09-30T09:00:00.000Z',
};

/** Classified subject but no kind and no optional fields. */
const notice: LibraryFile = {
  id: 10,
  name: 'برگه اطلاع‌رسانی مدرسه.pdf',
  originalName: 'برگه اطلاع‌رسانی مدرسه.pdf',
  storedName: '10-file.pdf',
  subject: 'مطالعات اجتماعی',
  chapter: null,
  lesson: null,
  kind: null,
  size: 98000,
  hash: fakeHash('b0'),
  available: true,
  importedAt: '2026-10-01T09:00:00.000Z',
};

/** Active library (trash excluded), newest-timestamp order irrelevant: list order is the fixture order. */
export const SHOT_FILES: LibraryFile[] = [
  mathNotes,
  examV1,
  examV2,
  worksheetA,
  worksheetB,
  homework,
  unclassified,
  geometry,
  physicsMissing,
  notice,
];

export const SHOT_FILE_FULL: LibraryFile = mathNotes;
export const SHOT_FILE_CONFLICT: LibraryFile = examV1;
export const SHOT_FILE_DUPLICATE: LibraryFile = worksheetA;
export const SHOT_FILE_MISSING: LibraryFile = physicsMissing;
export const SHOT_FILE_MINIMAL: LibraryFile = notice;
export const SHOT_FILE_UNCLASSIFIED: LibraryFile = unclassified;
export const SHOT_BULK_FILES: LibraryFile[] = [mathNotes, examV1, worksheetA];

const trashedOld: LibraryFile = {
  id: 21,
  name: 'جزوه قدیمی ریاضی.pdf',
  originalName: 'جزوه قدیمی ریاضی.pdf',
  storedName: '21-file.pdf',
  subject: 'ریاضی',
  chapter: null,
  lesson: null,
  kind: 'جزوه',
  size: 900000,
  hash: fakeHash('c1'),
  available: true,
  importedAt: '2026-08-10T09:00:00.000Z',
  deletedAt: '2026-10-02T10:00:00.000Z',
};

const trashedExam: LibraryFile = {
  id: 22,
  name: 'نمونه\u200Cسوال فارسی.pdf',
  originalName: 'نمونه\u200Cسوال فارسی.pdf',
  storedName: '22-file.pdf',
  subject: 'فارسی',
  chapter: null,
  lesson: null,
  kind: 'نمونه\u200Cسوال',
  size: 720000,
  hash: fakeHash('c2'),
  available: true,
  importedAt: '2026-08-12T09:00:00.000Z',
  deletedAt: '2026-10-05T11:00:00.000Z',
};

const trashedPhoto: LibraryFile = {
  id: 23,
  name: 'عکس اردو.pdf',
  originalName: 'عکس اردو.pdf',
  storedName: '23-file.pdf',
  subject: null,
  chapter: null,
  lesson: null,
  kind: null,
  size: 2600000,
  hash: fakeHash('c3'),
  available: true,
  importedAt: '2026-08-15T09:00:00.000Z',
  deletedAt: '2026-10-09T09:30:00.000Z',
};

export const SHOT_TRASHED: LibraryFile[] = [trashedOld, trashedExam, trashedPhoto];

export const SHOT_SUBJECTS: string[] = subjectChoices([...SHOT_FILES, ...SHOT_TRASHED]);

/** Duplicate/conflict flags, computed exactly as the app computes them. */
export const SHOT_ISSUES: Map<number, FileIssue> = flagFileIssues(SHOT_FILES);

// --- import review ---------------------------------------------------------

const importA: LibraryFile = {
  id: 101,
  name: 'ریاضی فصل ۲ – جزوه.pdf',
  originalName: 'ریاضی فصل ۲ – جزوه.pdf',
  storedName: '101-file.pdf',
  subject: null,
  chapter: null,
  lesson: null,
  kind: null,
  size: 1900000,
  hash: fakeHash('f1'),
  available: true,
  importedAt: '2026-10-10T08:00:00.000Z',
};

const importB: LibraryFile = {
  id: 102,
  name: 'علوم کاربرگ.pdf',
  originalName: 'علوم کاربرگ.pdf',
  storedName: '102-file.pdf',
  subject: null,
  chapter: null,
  lesson: null,
  kind: null,
  size: 450000,
  hash: fakeHash('f2'),
  available: true,
  importedAt: '2026-10-10T08:00:00.000Z',
};

export const SHOT_IMPORT_FILES: LibraryFile[] = [importA, importB];
export const SHOT_IMPORT_SINGLE: LibraryFile[] = [importB];

/** Detections from the real detector over fixed sample text. */
export const SHOT_IMPORT_DETECTIONS: Map<number, DetectionResult> = new Map([
  [
    101,
    detectFromText(
      'جزوه ریاضی — فصل 2 — درس 3\nریاضی فصل دوم را با تمرین‌های ریاضی تقویت کنید. ریاضی پایه این فصل است.',
      stemOf(importA.name),
      SHOT_SUBJECTS,
    ),
  ],
  [102, detectFromText('', stemOf(importB.name), SHOT_SUBJECTS)],
]);

export const SHOT_IMPORT_ISSUES: Map<number, FileIssue> = new Map([
  [101, { kind: 'conflict', otherIds: [1], otherNames: [mathNotes.name] }],
]);

// --- sync ------------------------------------------------------------------

export const SHOT_SYNC_ADDRESS = '192.168.1.20:8765';
export const SHOT_SYNC_ERROR: string = syncErrorFa('bad-address');

const HASH_SHARED = fakeHash('51');
const HASH_UPLOAD = fakeHash('52');
const HASH_DOWNLOAD = fakeHash('53');
const HASH_DOWNLOAD_BAD = fakeHash('54');
const HASH_MISSING = fakeHash('55');
const HASH_REMOTE_TRASHED = fakeHash('56');

const syncLocals: LibraryFile[] = [
  {
    id: 201,
    name: 'نسخه گوشی.pdf',
    originalName: 'نسخه گوشی.pdf',
    storedName: '201-file.pdf',
    subject: 'ریاضی',
    chapter: null,
    lesson: 3,
    kind: null,
    size: 800000,
    hash: HASH_SHARED,
    available: true,
    note: 'یادداشت من',
    importedAt: '2026-09-20T08:00:00.000Z',
  },
  {
    id: 202,
    name: 'جزوه تازه.pdf',
    originalName: 'جزوه تازه.pdf',
    storedName: '202-file.pdf',
    subject: 'علوم تجربی',
    chapter: 1,
    lesson: null,
    kind: 'جزوه',
    size: 1200000,
    hash: HASH_UPLOAD,
    available: true,
    importedAt: '2026-09-21T08:00:00.000Z',
  },
  {
    id: 203,
    name: 'بدون شناسه.pdf',
    originalName: 'بدون شناسه.pdf',
    storedName: '203-file.pdf',
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 100000,
    available: true,
    importedAt: '2026-09-22T08:00:00.000Z',
  },
  {
    id: 204,
    name: 'گم\u200Cشده.pdf',
    originalName: 'گم\u200Cشده.pdf',
    storedName: '204-file.pdf',
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 200000,
    hash: HASH_MISSING,
    available: false,
    importedAt: '2026-09-22T09:00:00.000Z',
  },
  {
    id: 205,
    name: 'حذف\u200Cشده روی رایانه.pdf',
    originalName: 'حذف\u200Cشده روی رایانه.pdf',
    storedName: '205-file.pdf',
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 500000,
    hash: HASH_REMOTE_TRASHED,
    available: true,
    importedAt: '2026-09-22T10:00:00.000Z',
  },
];

const syncRemote: RemoteManifest = {
  files: [
    {
      sha256: HASH_SHARED,
      id: 55,
      name: 'نسخه رایانه.pdf',
      size: 800000,
      available: true,
      importedAt: '2026-09-20T08:00:00.000Z',
      subject: 'ریاضی',
      chapter: 2,
      lesson: 4,
      kind: 'جزوه',
      schoolYear: '۱۴۰۴-۱۴۰۵',
      note: '',
      tags: ['مهم'],
    },
    {
      sha256: HASH_DOWNLOAD,
      id: 56,
      name: 'جزوه جدید رایانه.pdf',
      size: 2600000,
      available: true,
      importedAt: '2026-09-23T08:00:00.000Z',
      subject: 'فارسی',
      chapter: null,
      lesson: null,
      kind: 'جزوه',
      schoolYear: null,
      note: '',
      tags: [],
    },
    {
      sha256: HASH_DOWNLOAD_BAD,
      id: 57,
      name: 'فایل خراب روی رایانه.pdf',
      size: 300000,
      available: false,
      importedAt: '2026-09-24T08:00:00.000Z',
      subject: null,
      chapter: null,
      lesson: null,
      kind: null,
      schoolYear: null,
      note: '',
      tags: [],
    },
  ],
  trashed: [
    {
      sha256: HASH_REMOTE_TRASHED,
      name: 'حذف\u200Cشده روی رایانه.pdf',
      size: 500000,
      deletedAt: '2026-10-01T08:00:00.000Z',
    },
  ],
};

/** Preview covering downloads, uploads, fills, a conflict, a rename note and skips. */
export const SHOT_SYNC_PLAN: SyncPlan = planSync(syncLocals, syncRemote);

export const SHOT_SYNC_PROGRESS: SyncProgress = {
  label: 'در حال دریافت از رایانه…',
  done: 2,
  total: 5,
  currentName: 'جزوه جدید رایانه.pdf',
};

export const SHOT_SYNC_RESULT: SyncResult = {
  downloaded: 1,
  uploaded: 1,
  metaLocal: 1,
  metaRemote: 1,
  failed: [{ name: 'جزوه بزرگ.pdf', reason: 'حافظه گوشی پر است.' }],
  cancelled: false,
};

export const SHOT_SYNC_RESULT_CANCELLED: SyncResult = {
  downloaded: 1,
  uploaded: 0,
  metaLocal: 0,
  metaRemote: 0,
  failed: [],
  cancelled: true,
};

// --- planner ------------------------------------------------------------------

/** Fixed "today" for planner fixtures (Gregorian date key). */
export const SHOT_TODAY_KEY = '2026-10-01';

const taskOverdue: PlannerTask = {
  id: 1,
  title: 'مرور فصل ۲ ریاضی',
  note: 'تمرین‌های آخر فصل حل شود.',
  dueDate: '2026-09-28',
  plannedAt: '2026-09-28T16:00',
  done: false,
  createdAt: '2026-09-25T08:00:00.000Z',
};

const taskTodayPlanned: PlannerTask = {
  id: 2,
  title: 'حل نمونه‌سوال علوم',
  dueDate: '2026-10-01',
  plannedAt: '2026-10-01T17:00',
  done: false,
  createdAt: '2026-09-26T08:00:00.000Z',
};

const taskTodayDue: PlannerTask = {
  id: 3,
  title: 'تحویل انشای فارسی',
  dueDate: '2026-10-01',
  plannedAt: null,
  done: false,
  createdAt: '2026-09-27T08:00:00.000Z',
};

const taskTomorrow: PlannerTask = {
  id: 4,
  title: 'مطالعه فیزیک فصل ۳',
  note: 'جزوه فیزیک فصل ۳ را هم مرور کن.',
  dueDate: '2026-10-02',
  plannedAt: null,
  done: false,
  createdAt: '2026-09-28T08:00:00.000Z',
};

const taskUpcoming: PlannerTask = {
  id: 5,
  title: 'آزمون آزمایشی ریاضی',
  dueDate: '2026-10-05',
  plannedAt: '2026-10-05T09:00',
  done: false,
  createdAt: '2026-09-29T08:00:00.000Z',
};

const taskNoDate: PlannerTask = {
  id: 6,
  title: 'خرید دفتر و مداد',
  dueDate: null,
  plannedAt: null,
  done: false,
  createdAt: '2026-09-30T08:00:00.000Z',
};

const taskDone: PlannerTask = {
  id: 7,
  title: 'مرور لغات انگلیسی',
  dueDate: '2026-09-30',
  plannedAt: '2026-09-30T18:00',
  done: true,
  createdAt: '2026-09-24T08:00:00.000Z',
  completedAt: '2026-09-30T18:20:00.000Z',
};

/** Planner fixtures covering every section around SHOT_TODAY_KEY. */
export const SHOT_TASKS: PlannerTask[] = [
  taskOverdue,
  taskTodayPlanned,
  taskTodayDue,
  taskTomorrow,
  taskUpcoming,
  taskNoDate,
  taskDone,
];

export const SHOT_TASK_FORM: PlannerTask = taskTodayPlanned;

// --- ai chat ------------------------------------------------------------------

export const SHOT_AI_SETTINGS: AiSettings = {
  provider: 'google',
  openrouterModel: 'anthropic/claude-sonnet-4.5',
  googleModel: 'gemini-3.5-flash-lite',
  defaultTier: 'strict',
  titleProvider: 'openrouter',
  titleModel: null,
};

export const SHOT_AI_CHAT_EMPTY: AiChat = {
  id: 'shot-chat-1',
  title: 'گفتگوی تازه',
  createdAt: Date.parse('2026-10-01T08:00:00.000Z'),
  updatedAt: Date.parse('2026-10-01T08:00:00.000Z'),
  tier: 'full',
  messages: [],
};

/** Catalog fixture for the model-picker scene (same shape the providers return). */
export const SHOT_AI_MODELS: AiModelOption[] = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', detail: '1,048,576 توکن ورودی' },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', detail: '1,048,576 توکن ورودی' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', detail: '1,048,576 توکن ورودی' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', detail: '1,048,576 توکن ورودی' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', detail: '1,048,576 توکن ورودی' },
  { id: 'gemma-3-27b-it', label: 'Gemma 3 27B', detail: '131,072 توکن ورودی' },
  { id: 'gemma-3-12b-it', label: 'Gemma 3 12B', detail: '131,072 توکن ورودی' },
];

/** Fixture catalog fetch time, about two hours before capture. */
export const SHOT_AI_CATALOG_FETCHED_AT = Date.now() - 2 * 3600000;
