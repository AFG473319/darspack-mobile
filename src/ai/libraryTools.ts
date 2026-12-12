/**
 * Library tool executor (اجرای ابزارها) — maps each canonical tool to
 * the app's real operations through a context implemented in App.tsx
 * (catalog access, import, backup, sync, theme). Nothing here touches
 * navigation: the chat stays on screen while tools run, so mutations
 * go through the context's navigation-free variants.
 *
 * External-folder tools only ever address the one SAF tree the user
 * granted in this chat (see files.ts); paths are sanitized
 * root-relative segments. The sync PIN never passes through here as a
 * tool argument — prepare_sync obtains it from the user via the
 * context's PIN prompt and keeps it in app memory until execute_sync.
 */
import { resolveKind, ALLOWED_KINDS, type LibraryFile } from '../core/types';
import { searchFiles } from '../core/search';
import { countBySubject, unclassifiedCount } from '../core/search';
import type { BulkApplyValues, ClassifyValues } from '../library/classify';
import { draftFromFile, parseChapterLesson, parseTags } from '../library/classify';
import { Directory } from 'expo-file-system';
import {
  extractTextDeep,
  externalFileAt,
  externalRootName,
  listExternalDir,
  pickFiles,
  recordExists,
  searchExternalFiles,
  storedFileFor,
  type PickedSource,
} from '../library/files';
import type { ThemeFamily } from '../ui/theme';
import type { ToolCall } from './types';

export interface AiToolContext {
  getFiles: () => readonly LibraryFile[];
  findFile: (id: number) => LibraryFile | undefined;
  /** Apply a full classify draft (canonicalizes subject, teaches hints). */
  updateFileMetadata: (id: number, draft: ClassifyValues) => LibraryFile;
  bulkUpdate: (ids: readonly number[], values: BulkApplyValues) => number;
  trashFile: (id: number) => void;
  restoreFile: (id: number) => void;
  eraseFile: (id: number) => void;
  eraseAllTrash: () => number;
  /** Copy picked/external sources into the library (unclassified). */
  importSources: (sources: readonly PickedSource[]) => Promise<LibraryFile[]>;
  openFile: (file: LibraryFile) => Promise<void>;
  shareFile: (file: LibraryFile) => Promise<void>;
  saveToDownloads: (file: LibraryFile) => Promise<void>;
  setDetectFromContent: (enabled: boolean) => void;
  setTheme: (patch: { family?: ThemeFamily; dark?: boolean; followSystem?: boolean }) => void;
  exportBackup: () => Promise<{ fileName: string; included: number; missing: number }>;
  prepareBackupRestore: () => Promise<Record<string, unknown>>;
  executeBackupRestore: (backupId: string) => Promise<Record<string, unknown>>;
  describeBackupRestore: (backupId: string) => string[] | null;
  prepareSync: (address?: string) => Promise<Record<string, unknown>>;
  executeSync: (planId: string) => Promise<Record<string, unknown>>;
  describeSyncPlan: (planId: string) => string[] | null;
  moveLibrary: (destination: 'picked' | 'internal') => Promise<{ location: string }>;
  getExternalDirUri: () => string | null;
  setExternalDirUri: (uri: string | null) => void;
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

function externalUri(ctx: AiToolContext): string {
  const uri = ctx.getExternalDirUri();
  if (!uri) {
    throw new Error('no folder has been granted in this chat yet; call request_folder_access first');
  }
  return uri;
}

function grantLost(e: unknown): Error {
  const message = e instanceof Error ? e.message : String(e);
  return new Error(
    `the granted folder is no longer readable (${message.slice(0, 160)}); call request_folder_access so the user can grant it again`,
  );
}

export function createLibraryToolExecutor(
  ctx: AiToolContext,
): (call: ToolCall) => Promise<unknown> {
  return async (call) => {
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
        const extracted = await extractTextDeep(storedFileFor(file), file.name, optInt(args, 'maxChars'));
        return { id: file.id, name: file.name, text: extracted.text, truncated: extracted.truncated };
      }
      case 'request_folder_access': {
        const dir = await Directory.pickDirectoryAsync();
        if (!dir) return { granted: false, cancelled: true };
        const uri = dir.uri;
        let entries;
        try {
          entries = listExternalDir(uri, '');
        } catch (e) {
          throw grantLost(e);
        }
        ctx.setExternalDirUri(uri);
        return {
          granted: true,
          root: externalRootName(uri),
          entries: entries.slice(0, 200),
          truncated: entries.length > 200,
        };
      }
      case 'list_external_folder': {
        const uri = externalUri(ctx);
        try {
          const entries = listExternalDir(uri, typeof args.path === 'string' ? args.path : '');
          return { entries: entries.slice(0, 200), truncated: entries.length > 200 };
        } catch (e) {
          throw grantLost(e);
        }
      }
      case 'search_external_files': {
        const uri = externalUri(ctx);
        const found = searchExternalFiles(uri, reqString(args, 'query'), optInt(args, 'maxResults') ?? 100);
        return { count: found.entries.length, capped: found.capped, entries: found.entries };
      }
      case 'read_external_file': {
        const uri = externalUri(ctx);
        const path = reqString(args, 'path');
        const file = externalFileAt(uri, path);
        if (!file) throw new Error(`invalid path inside the granted folder: ${path}`);
        if (!file.exists) throw new Error(`no file at ${path} inside the granted folder`);
        const extracted = await extractTextDeep(file, file.name || path, optInt(args, 'maxChars'));
        return { path, name: file.name, text: extracted.text, truncated: extracted.truncated };
      }
      case 'import_external_files': {
        const uri = externalUri(ctx);
        const paths = Array.isArray(args.paths) ? args.paths.filter((p): p is string => typeof p === 'string') : [];
        if (paths.length === 0) throw new Error('argument "paths" must be a non-empty array');
        const sources: PickedSource[] = [];
        const failed: string[] = [];
        for (const path of paths) {
          const file = externalFileAt(uri, path);
          if (!file || !file.exists) {
            failed.push(path);
            continue;
          }
          sources.push({ uri: file.uri, name: file.name || path.split('/').pop() || path });
        }
        const imported = sources.length > 0 ? await ctx.importSources(sources) : [];
        return { imported: imported.map(summarizeFile), failed };
      }
      case 'import_picked_files': {
        const picked = await pickFiles();
        if (!picked || picked.length === 0) return { imported: [], cancelled: true };
        const imported = await ctx.importSources(picked);
        return { imported: imported.map(summarizeFile) };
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
        const count = ctx.bulkUpdate(ids, values);
        return { updatedIds: ids, count };
      }
      case 'trash_file': {
        const id = reqInt(args, 'id');
        mustFind(ctx, id);
        ctx.trashFile(id);
        return { trashed: id };
      }
      case 'restore_file': {
        const id = reqInt(args, 'id');
        mustFind(ctx, id);
        ctx.restoreFile(id);
        return { restored: id };
      }
      case 'erase_file': {
        const id = reqInt(args, 'id');
        const file = mustFind(ctx, id);
        ctx.eraseFile(id);
        return { erased: id, name: file.name };
      }
      case 'erase_trash': {
        const count = ctx.eraseAllTrash();
        return { erasedCount: count };
      }
      case 'open_file': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        await ctx.openFile(file);
        return { opened: file.id, name: file.name };
      }
      case 'share_file': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        await ctx.shareFile(file);
        return { shared: file.id, name: file.name };
      }
      case 'save_file_to_downloads': {
        const file = mustFind(ctx, reqInt(args, 'id'));
        await ctx.saveToDownloads(file);
        return { saved: file.id, name: file.name };
      }
      case 'set_detect_from_content': {
        const enabled = args.enabled === true;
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
        ctx.setTheme(patch);
        return { theme: patch };
      }
      case 'export_backup': {
        return ctx.exportBackup();
      }
      case 'prepare_backup_restore': {
        return ctx.prepareBackupRestore();
      }
      case 'execute_backup_restore': {
        return ctx.executeBackupRestore(reqString(args, 'backupId'));
      }
      case 'prepare_sync': {
        return ctx.prepareSync(typeof args.address === 'string' && args.address.trim() ? args.address : undefined);
      }
      case 'execute_sync': {
        return ctx.executeSync(reqString(args, 'planId'));
      }
      case 'move_library': {
        const destination = reqString(args, 'destination');
        if (destination !== 'picked' && destination !== 'internal') {
          throw new Error('destination must be "picked" or "internal"');
        }
        return ctx.moveLibrary(destination);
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
    case 'import_external_files': {
      const paths = Array.isArray(args.paths) ? args.paths.filter((p): p is string => typeof p === 'string') : [];
      return paths.length > 0 ? paths : null;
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
    default:
      return null;
  }
}
