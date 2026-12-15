/**
 * Library tool executor (اجرای ابزارها) — maps each canonical tool to
 * the app's real operations through a context implemented in App.tsx
 * (catalog access, import, backup, sync, theme). Nothing here touches
 * navigation: the chat stays on screen while tools run, so mutations
 * go through the context's navigation-free variants.
 *
 * The executor takes the run's AbortSignal like the agent loop
 * passes it: work never starts after a cancellation, the signal is
 * forwarded to long-running context operations, and a cancellation
 * during them surfaces as an AbortError the agent records at once.
 *
 * New files enter the library through chat attachments (imported by
 * App before the message is sent), never through a folder grant. The
 * sync PIN never passes through here as a tool argument —
 * prepare_sync obtains it from the user via the context's PIN prompt
 * and keeps it in app memory until execute_sync.
 */
import { resolveKind, ALLOWED_KINDS, type LibraryFile } from '../core/types';
import { searchFiles } from '../core/search';
import { countBySubject, unclassifiedCount } from '../core/search';
import type { BulkApplyValues, ClassifyValues } from '../library/classify';
import { draftFromFile, parseChapterLesson, parseTags } from '../library/classify';
import {
  clampReadChars,
  extractTextDeep,
  IMPORT_CANCELLED,
  recordExists,
  storedFileFor,
  type CancelToken,
  type PickedSource,
} from '../library/files';
import { isValidDateKey } from '../core/jalali';
import {
  describeTaskTiming,
  groupTasks,
  isValidPlannedAt,
  searchTasks,
  taskValuesFromTask,
  type PlannerTask,
  type TaskSectionId,
  type TaskStore,
  type TaskValues,
} from '../planner/tasks';
import type { ThemeFamily } from '../ui/theme';
import type { ToolCall } from './types';

export interface AiToolContext {
  getFiles: () => readonly LibraryFile[];
  findFile: (id: number) => LibraryFile | undefined;
  /** Apply a full classify draft (canonicalizes subject, teaches hints). */
  updateFileMetadata: (id: number, draft: ClassifyValues) => LibraryFile;
  bulkUpdate: (ids: readonly number[], values: BulkApplyValues) => number;
  trashFile: (id: number, signal?: AbortSignal) => Promise<void>;
  restoreFile: (id: number, signal?: AbortSignal) => Promise<void>;
  eraseFile: (id: number, signal?: AbortSignal) => Promise<void>;
  eraseAllTrash: (signal?: AbortSignal) => Promise<number>;
  /** Copy chat-attachment sources into the library (unclassified). */
  importSources: (sources: readonly PickedSource[], signal?: AbortSignal) => Promise<LibraryFile[]>;
  openFile: (file: LibraryFile, signal?: AbortSignal) => Promise<void>;
  shareFile: (file: LibraryFile, signal?: AbortSignal) => Promise<void>;
  saveToDownloads: (file: LibraryFile, signal?: AbortSignal) => Promise<void>;
  setDetectFromContent: (enabled: boolean) => void;
  setTheme: (patch: { family?: ThemeFamily; dark?: boolean; followSystem?: boolean }) => void;
  exportBackup: (signal?: AbortSignal) => Promise<{ fileName: string; included: number; missing: number }>;
  prepareBackupRestore: (signal?: AbortSignal) => Promise<Record<string, unknown>>;
  executeBackupRestore: (backupId: string, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  describeBackupRestore: (backupId: string) => string[] | null;
  prepareSync: (address?: string, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  executeSync: (planId: string, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  describeSyncPlan: (planId: string) => string[] | null;
  moveLibrary: (destination: 'picked' | 'internal', signal?: AbortSignal) => Promise<{ location: string }>;
  /** Raw bytes (base64) of a stored file for read_file_content / replay. */
  readStoredFilePart: (file: LibraryFile, signal?: AbortSignal) => Promise<{ name: string; mimeType: string; dataBase64: string }>;
  // Planner tasks (برنامه‌ریزی)
  getTaskStore: () => TaskStore;
  todayKey: () => string;
  createTaskRecord: (values: TaskValues) => PlannerTask;
  updateTaskRecord: (id: number, values: TaskValues) => PlannerTask;
  setTaskDoneRecord: (id: number, done: boolean) => PlannerTask;
  deleteTaskRecord: (id: number) => void;
}

export function summarizeFile(file: LibraryFile): Record<string, unknown> {
  return {
    id: file.id,
    name: file.name,
    subject: file.subject,
    chapter: file.chapter,
    lesson: file.lesson,
    kind: file.kind,
    size: file.size,
    tags: file.tags ?? [],
    schoolYear: file.schoolYear ?? null,
    available: file.available,
    trashed: Boolean(file.deletedAt),
  };
}

function reqInt(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`argument "${key}" must be a number`);
  }
  return Math.trunc(value);
}

function optInt(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function reqString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`argument "${key}" must be a non-empty string`);
  }
  return value;
}

function has(args: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(args, key);
}

function chapterLessonArg(value: unknown, field: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`argument "${field}" must be a number or null`);
  }
  const parsed = parseChapterLesson(String(Math.trunc(value)));
  if (parsed === null) throw new Error(`argument "${field}" must be between 1 and 40`);
  return parsed;
}

function mustFind(ctx: AiToolContext, id: number): LibraryFile {
  const file = ctx.findFile(id);
  if (!file) throw new Error(`no library file with id ${id}`);
  return file;
}

export function summarizeTask(task: PlannerTask, todayKey: string): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    note: task.note ?? null,
    dueDate: task.dueDate,
    plannedAt: task.plannedAt,
    done: task.done,
    timing: describeTaskTiming(task, todayKey),
  };
}

function mustFindTask(ctx: AiToolContext, id: number): PlannerTask {
  const task = ctx.getTaskStore().tasks.find((t) => t.id === id);
  if (!task) throw new Error(`no planner task with id ${id}`);
  return task;
}

const TASK_SCOPES: readonly TaskSectionId[] = ['overdue', 'today', 'tomorrow', 'upcoming', 'nodate', 'done'];

function taskValuesFromArgs(
  args: Record<string, unknown>,
  base: TaskValues,
): TaskValues {
  const values: TaskValues = { ...base };
  if (Object.prototype.hasOwnProperty.call(args, 'title')) {
    const title = reqString(args, 'title');
    values.title = title;
  }
  if (Object.prototype.hasOwnProperty.call(args, 'note')) {
    values.note = args.note === null ? '' : reqString(args, 'note');
  }
  if (Object.prototype.hasOwnProperty.call(args, 'dueDate')) {
    if (args.dueDate === null) values.dueDate = null;
    else if (typeof args.dueDate === 'string' && isValidDateKey(args.dueDate)) values.dueDate = args.dueDate;
    else throw new Error('argument "dueDate" must be a YYYY-MM-DD Gregorian date key or null');
  }
  if (Object.prototype.hasOwnProperty.call(args, 'plannedAt')) {
    if (args.plannedAt === null) values.plannedAt = null;
    else if (typeof args.plannedAt === 'string' && isValidPlannedAt(args.plannedAt)) values.plannedAt = args.plannedAt;
    else throw new Error('argument "plannedAt" must be YYYY-MM-DDTHH:MM or null');
  }
  return values;
}

/** AbortError-shaped error the agent loop records as a cancellation. */
export function createToolAbortError(): Error {
  const error = new Error('cancelled by user');
  error.name = 'AbortError';
  return error;
}

/** Throw the cancellation error when `signal` has already fired. */
export function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createToolAbortError();
}

function isToolAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

/**
 * Await a context operation without waiting past a cancellation.
 * The signal is also handed to the operation itself (where the
 * context signature allows) so it can stop between steps; this race
 * only bounds how long the executor waits. An abandoned operation
 * may still settle in the background, so context implementations
 * that accept a signal should check it between phases and avoid
 * committing further effects once it fires.
 */
async function awaitWithAbort<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  assertNotAborted(signal);
  if (!signal || typeof signal.addEventListener !== 'function') return operation;
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createToolAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener?.('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener?.('abort', onAbort);
        reject(error);
      },
    );
  });
}

export type LibraryToolExecutor = (call: ToolCall, signal?: AbortSignal) => Promise<unknown>;

export function createLibraryToolExecutor(ctx: AiToolContext): LibraryToolExecutor {
  return async (call, signal) => {
    assertNotAborted(signal);
    // Run one async context operation with the cancellation checks
    // around it: never start after the run was cancelled, never
    // report success for work that finished after it.
    const guarded = async <T>(operation: () => Promise<T>): Promise<T> => {
      assertNotAborted(signal);
      const result = await awaitWithAbort(operation(), signal);
      assertNotAborted(signal);
      return result;
    };
    const args = call.args ?? {};
    switch (call.name) {
      case 'search_files': {
        const files = ctx.getFiles();
        const pool = args.trashedOnly === true ? files.filter((f) => f.deletedAt) : files.filter((f) => !f.deletedAt);
        const kindRaw = typeof args.kind === 'string' ? resolveKind(args.kind) : null;
        const matched = searchFiles(pool, typeof args.query === 'string' ? args.query : '', {
          subjectName: typeof args.subject === 'string' && args.subject.trim() ? args.subject : null,
          kind: kindRaw,
          unclassifiedOnly: args.unclassifiedOnly === true,
        });
        const limit = Math.max(1, Math.min(200, optInt(args, 'limit') ?? 50));
        return {
          count: matched.length,
          showing: Math.min(limit, matched.length),
          files: matched.slice(0, limit).map(summarizeFile),
        };
      }
      case 'get_file': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        return {
          ...summarizeFile(file),
          note: file.note ?? null,
          originalName: file.originalName ?? null,
          hash: file.hash ?? null,
          importedAt: file.importedAt ?? null,
        };
      }
      case 'list_subjects': {
        const active = ctx.getFiles().filter((f) => !f.deletedAt);
        return {
          subjects: countBySubject(active),
          unclassified: unclassifiedCount(active),
        };
      }
      case 'get_library_stats': {
        const files = ctx.getFiles();
        const active = files.filter((f) => !f.deletedAt);
        return {
          activeFiles: active.length,
          trashedFiles: files.length - active.length,
          unclassified: unclassifiedCount(active),
          subjects: countBySubject(active).length,
          totalBytes: active.reduce((sum, f) => sum + (f.size || 0), 0),
        };
      }
      case 'read_file_text': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        if (!recordExists(file)) throw new Error(`stored copy of file ${file.id} is not on the phone`);
        assertNotAborted(signal);
        // Link the extraction token to the run signal so the read
        // itself stops at its next checkpoint; the abort race below
        // bounds the wait even between checkpoints.
        const token: CancelToken = { cancelled: false };
        const onAbort = (): void => {
          token.cancelled = true;
        };
        if (signal && typeof signal.addEventListener === 'function') {
          signal.addEventListener('abort', onAbort, { once: true });
        }
        try {
          const budget = clampReadChars(optInt(args, 'maxChars'));
          const extracted = await awaitWithAbort(
            extractTextDeep(storedFileFor(file), file.name, budget, token),
            signal,
          );
          assertNotAborted(signal);
          const text = extracted.text.slice(0, budget);
          return {
            id: file.id,
            name: file.name,
            text,
            truncated: extracted.truncated || text.length < extracted.text.length,
          };
        } catch (e) {
          if (isToolAbortError(e) || (e instanceof Error && e.message === IMPORT_CANCELLED)) {
            throw createToolAbortError();
          }
          throw e;
        } finally {
          signal?.removeEventListener?.('abort', onAbort);
        }
      }
      case 'read_file_content': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        if (!recordExists(file)) throw new Error(`stored copy of file ${file.id} is not on the phone`);
        const part = await guarded(() => ctx.readStoredFilePart(file, signal));
        return {
          filePart: { fileId: file.id, name: part.name, mimeType: part.mimeType, dataBase64: part.dataBase64 },
          id: file.id,
          name: part.name,
          mimeType: part.mimeType,
          sentToModel: true,
        };
      }
      case 'update_file': {
        const id = reqInt(args, 'id');
        const file = mustFind(ctx, id);
        const draft = draftFromFile(file);
        const changed: string[] = [];
        if (has(args, 'name')) {
          const name = reqString(args, 'name');
          draft.name = name;
          changed.push('name');
        }
        if (has(args, 'subject')) {
          draft.subject = args.subject === null ? null : reqString(args, 'subject');
          changed.push('subject');
        }
        if (has(args, 'chapter')) {
          draft.chapter = chapterLessonArg(args.chapter, 'chapter');
          changed.push('chapter');
        }
        if (has(args, 'lesson')) {
          draft.lesson = chapterLessonArg(args.lesson, 'lesson');
          changed.push('lesson');
        }
        if (has(args, 'kind') && args.kind !== null) {
          const kind = typeof args.kind === 'string' ? resolveKind(args.kind) : null;
          if (!kind) throw new Error(`kind must be one of: ${ALLOWED_KINDS.join('، ')}`);
          draft.kind = kind;
          changed.push('kind');
        }
        if (has(args, 'tags')) {
          const tags = Array.isArray(args.tags) ? args.tags.filter((t): t is string => typeof t === 'string') : [];
          draft.tags = parseTags(tags.join(','));
          changed.push('tags');
        }
        if (has(args, 'note')) {
          draft.note = args.note === null ? '' : reqString(args, 'note');
          changed.push('note');
        }
        if (has(args, 'schoolYear')) {
          draft.schoolYear = args.schoolYear === null ? null : reqString(args, 'schoolYear');
          changed.push('schoolYear');
        }
        assertNotAborted(signal);
        const updated = ctx.updateFileMetadata(id, draft);
        return { updated: summarizeFile(updated), changed };
      }
      case 'bulk_update_files': {
        const rawIds = Array.isArray(args.ids) ? args.ids : [];
        const ids = rawIds.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).map(Math.trunc);
        if (ids.length === 0) throw new Error('argument "ids" must be a non-empty array');
        const values = {} as BulkApplyValues;
        if (has(args, 'subject')) values.subject = args.subject === null ? null : reqString(args, 'subject');
        if (has(args, 'chapter')) values.chapter = chapterLessonArg(args.chapter, 'chapter');
        if (has(args, 'lesson')) values.lesson = chapterLessonArg(args.lesson, 'lesson');
        if (has(args, 'kind')) {
          const kind = typeof args.kind === 'string' ? resolveKind(args.kind) : null;
          if (!kind) throw new Error(`kind must be one of: ${ALLOWED_KINDS.join('، ')}`);
          values.kind = kind;
        }
        if (has(args, 'schoolYear')) values.schoolYear = args.schoolYear === null ? null : reqString(args, 'schoolYear');
        assertNotAborted(signal);
        const count = ctx.bulkUpdate(ids, values);
        return { updatedIds: ids, count };
      }
      case 'trash_file': {
        const id = reqInt(args, 'id');
        mustFind(ctx, id);
        await guarded(() => ctx.trashFile(id, signal));
        return { trashed: id };
      }
      case 'restore_file': {
        const id = reqInt(args, 'id');
        mustFind(ctx, id);
        await guarded(() => ctx.restoreFile(id, signal));
        return { restored: id };
      }
      case 'erase_file': {
        const id = reqInt(args, 'id');
        const file = mustFind(ctx, id);
        await guarded(() => ctx.eraseFile(id, signal));
        return { erased: id, name: file.name };
      }
      case 'erase_trash': {
        const count = await guarded(() => ctx.eraseAllTrash(signal));
        return { erasedCount: count };
      }
      case 'open_file': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        await guarded(() => ctx.openFile(file, signal));
        return { opened: file.id, name: file.name };
      }
      case 'share_file': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        await guarded(() => ctx.shareFile(file, signal));
        return { shared: file.id, name: file.name };
      }
      case 'save_file_to_downloads': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        await guarded(() => ctx.saveToDownloads(file, signal));
        return { saved: file.id, name: file.name };
      }
      case 'set_detect_from_content': {
        const enabled = args.enabled === true;
        assertNotAborted(signal);
        ctx.setDetectFromContent(enabled);
        return { detectFromContent: enabled };
      }
      case 'set_theme': {
        const patch: { family?: ThemeFamily; dark?: boolean; followSystem?: boolean } = {};
        if (has(args, 'family')) {
          const family = args.family;
          if (family !== 'classic' && family !== 'green' && family !== 'pink' && family !== 'yellow') {
            throw new Error('family must be classic, green, pink or yellow');
          }
          patch.family = family;
        }
        if (has(args, 'dark')) patch.dark = args.dark === true;
        if (has(args, 'followSystem')) patch.followSystem = args.followSystem === true;
        assertNotAborted(signal);
        ctx.setTheme(patch);
        return { theme: patch };
      }
      case 'list_tasks': {
        const today = typeof args.dateKey === 'string' && isValidDateKey(args.dateKey) ? args.dateKey : ctx.todayKey();
        const scope = typeof args.scope === 'string' ? args.scope : 'all';
        if (scope !== 'all' && !(TASK_SCOPES as readonly string[]).includes(scope)) {
          throw new Error('scope must be overdue, today, tomorrow, upcoming, nodate, done or all');
        }
        const tasks = searchTasks(
          ctx.getTaskStore().tasks,
          typeof args.query === 'string' ? args.query : '',
        );
        const sections = groupTasks(tasks, today)
          .filter((s) => scope === 'all' || s.id === scope)
          .map((s) => ({
            id: s.id,
            title: s.title,
            tasks: s.tasks.map((t) => summarizeTask(t, today)),
          }));
        return {
          today,
          total: sections.reduce((sum, s) => sum + s.tasks.length, 0),
          sections,
        };
      }
      case 'get_task': {
        const task = mustFindTask(ctx, reqInt(args, 'id'));
        return summarizeTask(task, ctx.todayKey());
      }
      case 'create_task': {
        const values = taskValuesFromArgs(args, { title: '', note: '', dueDate: null, plannedAt: null });
        if (!values.title.trim()) throw new Error('argument "title" must be a non-empty string');
        assertNotAborted(signal);
        const task = ctx.createTaskRecord(values);
        return { task: summarizeTask(task, ctx.todayKey()) };
      }
      case 'update_task': {
        const id = reqInt(args, 'id');
        const existing = mustFindTask(ctx, id);
        const values = taskValuesFromArgs(args, taskValuesFromTask(existing));
        if (!values.title.trim()) throw new Error('title must stay non-empty');
        assertNotAborted(signal);
        const task = ctx.updateTaskRecord(id, values);
        return { task: summarizeTask(task, ctx.todayKey()) };
      }
      case 'set_task_done': {
        const id = reqInt(args, 'id');
        mustFindTask(ctx, id);
        if (!Object.prototype.hasOwnProperty.call(args, 'done') || typeof args.done !== 'boolean') {
          throw new Error('argument "done" must be a boolean');
        }
        assertNotAborted(signal);
        const task = ctx.setTaskDoneRecord(id, args.done);
        return { task: summarizeTask(task, ctx.todayKey()) };
      }
      case 'delete_task': {
        const id = reqInt(args, 'id');
        const task = mustFindTask(ctx, id);
        assertNotAborted(signal);
        ctx.deleteTaskRecord(id);
        return { deleted: id, title: task.title };
      }
      case 'export_backup': {
        return guarded(() => ctx.exportBackup(signal));
      }
      case 'prepare_backup_restore': {
        return guarded(() => ctx.prepareBackupRestore(signal));
      }
      case 'execute_backup_restore': {
        const backupId = reqString(args, 'backupId');
        return guarded(() => ctx.executeBackupRestore(backupId, signal));
      }
      case 'prepare_sync': {
        const address = typeof args.address === 'string' && args.address.trim() ? args.address : undefined;
        return guarded(() => ctx.prepareSync(address, signal));
      }
      case 'execute_sync': {
        const planId = reqString(args, 'planId');
        return guarded(() => ctx.executeSync(planId, signal));
      }
      case 'move_library': {
        const destination = reqString(args, 'destination');
        if (destination !== 'picked' && destination !== 'internal') {
          throw new Error('destination must be "picked" or "internal"');
        }
        return guarded(() => ctx.moveLibrary(destination, signal));
      }
      default:
        throw new Error(`unknown tool: ${call.name}`);
    }
  };
}

/**
 * Human-readable lines for a confirmation card (Persian UI text).
 * Returns null when the generic argument dump is the best we have.
 */
export function describeToolAction(ctx: AiToolContext, call: ToolCall): string[] | null {
  const args = call.args ?? {};
  const nameOf = (id: unknown): string => {
    if (typeof id !== 'number') return '';
    const file = ctx.findFile(Math.trunc(id));
    return file ? `«${file.name}»` : `فایل ${id}`;
  };
  const idArg = typeof args.id === 'number' ? args.id : null;
  switch (call.name) {
    case 'update_file': {
      const lines: string[] = [];
      if (idArg !== null) lines.push(nameOf(idArg));
      for (const key of ['name', 'subject', 'chapter', 'lesson', 'kind', 'schoolYear', 'note']) {
        if (has(args, key)) lines.push(`${key}: ${args[key] === null ? '—' : String(args[key])}`);
      }
      if (Array.isArray(args.tags)) lines.push(`tags: ${args.tags.join('، ')}`);
      return lines.length > 0 ? lines : null;
    }
    case 'bulk_update_files': {
      const ids = Array.isArray(args.ids) ? args.ids.filter((v): v is number => typeof v === 'number') : [];
      const lines = [`${ids.length} فایل`];
      for (const id of ids.slice(0, 5)) lines.push(nameOf(id));
      if (ids.length > 5) lines.push('…');
      for (const key of ['subject', 'chapter', 'lesson', 'kind', 'schoolYear']) {
        if (has(args, key)) lines.push(`${key}: ${args[key] === null ? '—' : String(args[key])}`);
      }
      return lines;
    }
    case 'trash_file':
    case 'restore_file':
    case 'erase_file':
    case 'open_file':
    case 'share_file':
    case 'save_file_to_downloads':
      return idArg !== null ? [nameOf(idArg)] : null;
    case 'erase_trash': {
      const trashed = ctx.getFiles().filter((f) => f.deletedAt);
      return [
        `${trashed.length} فایل در سطل زباله است`,
        ...trashed.slice(0, 5).map((f) => `«${f.name}»`),
      ];
    }
    case 'prepare_sync': {
      const address = typeof args.address === 'string' && args.address.trim() ? args.address.trim() : null;
      return [
        address ? `رایانه: ${address}` : 'نشانی ذخیره‌شدهٔ رایانه استفاده می‌شود.',
        'پین در پنجرهٔ برنامه توسط شما وارد می‌شود.',
      ];
    }
    case 'execute_sync':
      return typeof args.planId === 'string' ? ctx.describeSyncPlan(args.planId) : null;
    case 'execute_backup_restore':
      return typeof args.backupId === 'string' ? ctx.describeBackupRestore(args.backupId) : null;
    case 'move_library':
      return [args.destination === 'internal' ? 'بازگشت به فضای داخلی برنامه' : 'انتقال به پوشهٔ انتخابی (پنجرهٔ انتخاب باز می‌شود)'];
    case 'set_theme': {
      const lines: string[] = [];
      if (has(args, 'family')) lines.push(`family: ${String(args.family)}`);
      if (has(args, 'dark')) lines.push(args.dark === true ? 'حالت تیره' : 'حالت روشن');
      if (has(args, 'followSystem')) lines.push(args.followSystem === true ? 'پیروی از سیستم: روشن' : 'پیروی از سیستم: خاموش');
      return lines.length > 0 ? lines : null;
    }
    case 'set_detect_from_content':
      return [args.enabled === true ? 'تشخیص از متن فایل: روشن' : 'تشخیص از متن فایل: خاموش'];
    case 'create_task':
      return [typeof args.title === 'string' ? `«${args.title}»` : 'کار تازه'];
    case 'update_task':
    case 'set_task_done':
    case 'delete_task': {
      const taskId = args.id;
      if (typeof taskId !== 'number') return null;
      const task = ctx.getTaskStore().tasks.find((t) => t.id === Math.trunc(taskId));
      return task ? [`«${task.title}»`] : [`کار ${taskId}`];
    }
    default:
      return null;
  }
}
