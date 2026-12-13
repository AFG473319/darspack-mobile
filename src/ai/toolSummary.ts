/**
 * Human tool-result summaries (خلاصهٔ خوانای نتیجهٔ ابزار) — turns a
 * stored tool result (JSON text) into a Persian headline plus a few
 * readable lines for the chat activity timeline. Raw JSON is never
 * shown in the UI; values that are file names or ids stay Latin and
 * the screen isolates them (see ui/bidi.ts).
 */
import { persianDigits } from '../core/normalize';

export interface ToolResultSummary {
  headline: string;
  lines: string[];
  isError: boolean;
}

function fa(n: number): string {
  return persianDigits(String(n));
}

function clip(text: string, max = 120): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

const FIELD_LABELS: Record<string, string> = {
  subject: 'درس',
  chapter: 'فصل',
  lesson: 'درس کتاب',
  kind: 'نوع',
  schoolYear: 'سال تحصیلی',
  tags: 'برچسب‌ها',
  note: 'یادداشت',
  name: 'نام',
};

function errorHeadline(error: string): string {
  if (error.startsWith('no library file with id')) return 'این فایل در کتابخانه پیدا نشد';
  if (error.startsWith('denied by the user')) return 'انجام نشد؛ شما رد کردید';
  if (error.startsWith('cancelled')) return 'لغو شد';
  if (error.startsWith('unknown tool')) return 'ابزار ناشناخته بود';
  return clip(error, 160);
}

function fileNamesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).name === 'string') {
      names.push((entry as Record<string, unknown>).name as string);
    }
  }
  return names;
}

/** Generic readable lines from a result object (bounded, flat values only). */
function genericLines(result: Record<string, unknown>): string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(result)) {
    if (lines.length >= 5) break;
    if (value === null || value === undefined) continue;
    if (typeof value === 'object') continue;
    const label = FIELD_LABELS[key] ?? key;
    lines.push(`${label}: ${clip(String(value))}`);
  }
  return lines;
}

export function summarizeToolResult(name: string, content: string | undefined): ToolResultSummary {
  if (!content) return { headline: '', lines: [], isError: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { headline: clip(content), lines: [], isError: false };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { headline: clip(String(parsed)), lines: [], isError: false };
  }
  const result = parsed as Record<string, unknown>;
  if ('error' in result) {
    const err = result.error;
    return { headline: errorHeadline(typeof err === 'string' ? err : String(err)), lines: [], isError: true };
  }

  switch (name) {
    case 'search_files': {
      const count = typeof result.count === 'number' ? result.count : 0;
      const names = fileNamesOf(result.files);
      return {
        headline: count === 0 ? 'فایلی پیدا نشد' : `${fa(count)} فایل پیدا شد`,
        lines: names.slice(0, 5),
        isError: false,
      };
    }
    case 'get_file': {
      const lines: string[] = [];
      if (typeof result.subject === 'string') lines.push(`درس: ${result.subject}`);
      if (typeof result.kind === 'string') lines.push(`نوع: ${result.kind}`);
      if (typeof result.chapter === 'number') lines.push(`فصل: ${fa(result.chapter)}`);
      return { headline: typeof result.name === 'string' ? result.name : 'مشخصات فایل', lines, isError: false };
    }
    case 'list_subjects': {
      const lines: string[] = [];
      const subjects = Array.isArray(result.subjects) ? result.subjects : [];
      for (const entry of subjects.slice(0, 5)) {
        if (entry && typeof entry === 'object') {
          const s = entry as Record<string, unknown>;
          if (typeof s.name === 'string') lines.push(`${s.name} — ${fa(typeof s.count === 'number' ? s.count : 0)} فایل`);
        }
      }
      if (typeof result.unclassified === 'number' && result.unclassified > 0) {
        lines.push(`${fa(result.unclassified)} فایل بدون درس`);
      }
      return { headline: 'درس‌های کتابخانه', lines, isError: false };
    }
    case 'get_library_stats': {
      return {
        headline: `${fa(typeof result.activeFiles === 'number' ? result.activeFiles : 0)} فایل در کتابخانه`,
        lines: [
          `بدون درس: ${fa(typeof result.unclassified === 'number' ? result.unclassified : 0)}`,
          `در سطل زباله: ${fa(typeof result.trashedFiles === 'number' ? result.trashedFiles : 0)}`,
        ],
        isError: false,
      };
    }
    case 'read_file_text': {
      const text = typeof result.text === 'string' ? result.text : '';
      return {
        headline: text
          ? `${fa(Array.from(text).length)} نویسه خوانده شد${result.truncated === true ? ' (ادامه دارد)' : ''}`
          : 'این فایل متن خوانا ندارد',
        lines: [],
        isError: false,
      };
    }
    case 'read_file_content':
      return {
        headline: typeof result.name === 'string' ? `«${result.name}» برای مدل ارسال شد` : 'فایل برای مدل ارسال شد',
        lines: [],
        isError: false,
      };
    case 'update_file': {
      const updated = result.updated as Record<string, unknown> | undefined;
      const changed = Array.isArray(result.changed) ? result.changed.filter((c): c is string => typeof c === 'string') : [];
      const lines = changed.map((field) => FIELD_LABELS[field] ?? field);
      return {
        headline: typeof updated?.name === 'string' ? `«${updated.name}» به‌روزرسانی شد` : 'به‌روزرسانی شد',
        lines: lines.length > 0 ? [`تغییر: ${lines.join('، ')}`] : [],
        isError: false,
      };
    }
    case 'bulk_update_files':
      return {
        headline: `${fa(typeof result.count === 'number' ? result.count : 0)} فایل به‌روزرسانی شد`,
        lines: [],
        isError: false,
      };
    case 'trash_file':
      return { headline: 'به سطل زباله رفت', lines: [], isError: false };
    case 'restore_file':
      return { headline: 'به کتابخانه برگشت', lines: [], isError: false };
    case 'erase_file':
      return {
        headline: typeof result.name === 'string' ? `«${result.name}» برای همیشه پاک شد` : 'برای همیشه پاک شد',
        lines: [],
        isError: false,
      };
    case 'erase_trash':
      return { headline: `${fa(typeof result.erasedCount === 'number' ? result.erasedCount : 0)} فایل برای همیشه پاک شد`, lines: [], isError: false };
    case 'open_file':
      return { headline: 'در برنامهٔ نمایش باز شد', lines: [], isError: false };
    case 'share_file':
      return { headline: 'پنجرهٔ اشتراک‌گذاری باز شد', lines: [], isError: false };
    case 'save_file_to_downloads':
      return { headline: 'در دانلودها/DarsPack ذخیره شد', lines: [], isError: false };
    case 'set_detect_from_content':
      return { headline: result.detectFromContent === true ? 'تشخیص از متن روشن شد' : 'تشخیص از متن خاموش شد', lines: [], isError: false };
    case 'set_theme':
      return { headline: 'تم تغییر کرد', lines: [], isError: false };
    case 'list_tasks': {
      const sections = Array.isArray(result.sections) ? result.sections : [];
      const lines: string[] = [];
      for (const section of sections) {
        if (!section || typeof section !== 'object') continue;
        const s = section as Record<string, unknown>;
        const tasks = Array.isArray(s.tasks) ? s.tasks : [];
        const titles = tasks
          .map((t) => (t && typeof t === 'object' ? (t as Record<string, unknown>).title : null))
          .filter((t): t is string => typeof t === 'string');
        if (typeof s.title === 'string') lines.push(`${s.title}: ${fa(titles.length)}`);
        for (const t of titles.slice(0, 3)) lines.push(t);
      }
      return {
        headline: `${fa(typeof result.total === 'number' ? result.total : 0)} کار`,
        lines: lines.slice(0, 6),
        isError: false,
      };
    }
    case 'get_task':
      return {
        headline: typeof result.title === 'string' ? result.title : 'مشخصات کار',
        lines: [
          ...(typeof result.timing === 'string' && result.timing ? [result.timing] : []),
          ...(typeof result.note === 'string' && result.note ? [result.note] : []),
        ],
        isError: false,
      };
    case 'create_task':
      return {
        headline: typeof (result.task as Record<string, unknown> | undefined)?.title === 'string'
          ? `کار تازه: «${(result.task as Record<string, unknown>).title}»`
          : 'کار تازه ساخته شد',
        lines: [],
        isError: false,
      };
    case 'update_task':
      return {
        headline: typeof (result.task as Record<string, unknown> | undefined)?.title === 'string'
          ? `«${(result.task as Record<string, unknown>).title}» به‌روزرسانی شد`
          : 'کار به‌روزرسانی شد',
        lines: [],
        isError: false,
      };
    case 'set_task_done': {
      const task = result.task as Record<string, unknown> | undefined;
      return {
        headline:
          task?.done === true
            ? typeof task.title === 'string'
              ? `«${task.title}» انجام شد`
              : 'کار انجام شد'
            : typeof task?.title === 'string'
              ? `«${task.title}» دوباره باز شد`
              : 'کار دوباره باز شد',
        lines: [],
        isError: false,
      };
    }
    case 'delete_task':
      return {
        headline: typeof result.title === 'string' ? `«${result.title}» حذف شد` : 'کار حذف شد',
        lines: [],
        isError: false,
      };
    case 'export_backup':
      return {
        headline: typeof result.fileName === 'string' ? `پشتیبان ساخته شد: ${result.fileName}` : 'پشتیبان ساخته شد',
        lines: [
          `${fa(typeof result.included === 'number' ? result.included : 0)} فایل در پشتیبان`,
          ...(typeof result.missing === 'number' && result.missing > 0
            ? [`${fa(result.missing)} فایل روی گوشی نبود`]
            : []),
        ],
        isError: false,
      };
    case 'prepare_backup_restore':
      return {
        headline: `${fa(typeof result.files === 'number' ? result.files : 0)} رکورد در پشتیبان`,
        lines: (Array.isArray(result.sampleNames) ? result.sampleNames : [])
          .filter((n): n is string => typeof n === 'string')
          .slice(0, 5),
        isError: false,
      };
    case 'execute_backup_restore':
      return {
        headline: `${fa(typeof result.restored === 'number' ? result.restored : 0)} فایل بازیابی شد`,
        lines: typeof result.failed === 'number' && result.failed > 0 ? [`${fa(result.failed)} فایل ناقص بود`] : [],
        isError: false,
      };
    case 'prepare_sync': {
      const downloads = Array.isArray(result.downloads) ? result.downloads.filter((n): n is string => typeof n === 'string') : [];
      const uploads = Array.isArray(result.uploads) ? result.uploads.filter((n): n is string => typeof n === 'string') : [];
      return {
        headline: `${fa(downloads.length)} دانلود · ${fa(uploads.length)} ارسال آماده است`,
        lines: [...downloads.slice(0, 3), ...uploads.slice(0, 3)],
        isError: false,
      };
    }
    case 'execute_sync':
      return {
        headline: `${fa(typeof result.downloaded === 'number' ? result.downloaded : 0)} دانلود · ${fa(typeof result.uploaded === 'number' ? result.uploaded : 0)} ارسال انجام شد`,
        lines: [],
        isError: false,
      };
    case 'move_library':
      return { headline: result.location === 'internal' ? 'کتابخانه به فضای داخلی برنامه برگشت' : 'کتابخانه منتقل شد', lines: [], isError: false };
    default:
      return { headline: '', lines: genericLines(result), isError: false };
  }
}
