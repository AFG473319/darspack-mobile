/**
 * Planner tasks (برنامه‌ریزی) — pure model, grouping and store parsing.
 *
 * A task is a one-off to-do: a title, an optional note, an optional
 * due date and an optional planned moment. Dates are Gregorian
 * `YYYY-MM-DD` keys and planned moments are local wall-clock
 * `YYYY-MM-DDTHH:MM` strings (see core/jalali); both are plain
 * calendar values, so no timezone conversion ever shifts them. The
 * Jalali calendar is a display/input concern only.
 *
 * The store is one JSON document ({ tasks, nextId }) parsed
 * tolerantly like the file catalog: malformed entries are skipped,
 * invalid dates degrade to "no date", and `nextId` is pushed past
 * every existing id.
 */
import { matchKey } from '../core/normalize';
import {
  addDaysToDateKey,
  formatJalaliShort,
  formatTimeFa,
  isValidDateKey,
  isValidTimeKey,
} from '../core/jalali';

export interface PlannerTask {
  id: number;
  /** Display title (required, non-empty once trimmed). */
  title: string;
  note?: string;
  /** Deadline day as a Gregorian `YYYY-MM-DD` key, or null. */
  dueDate: string | null;
  /** Planned local moment `YYYY-MM-DDTHH:MM`, or null. */
  plannedAt: string | null;
  done: boolean;
  /** ISO timestamp when the task was created. */
  createdAt: string;
  /** ISO timestamp when the task was checked off; absent while open. */
  completedAt?: string | null;
}

export interface TaskStore {
  tasks: PlannerTask[];
  nextId: number;
}

export const EMPTY_TASK_STORE: TaskStore = { tasks: [], nextId: 1 };

/** Editable form values for one task (title/note as typed). */
export interface TaskValues {
  title: string;
  note: string;
  dueDate: string | null;
  plannedAt: string | null;
}

// --- validation ---------------------------------------------------------------

const PLANNED_AT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;

/** Whether a value is a valid local planned moment `YYYY-MM-DDTHH:MM`. */
export function isValidPlannedAt(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = PLANNED_AT_RE.exec(value);
  if (!match) return false;
  return isValidDateKey(match[1]) && isValidTimeKey(match[2]);
}

/** Split a planned moment into its day key and time key, or null. */
export function parsePlannedAt(value: string | null): { dateKey: string; timeKey: string } | null {
  if (!value || !isValidPlannedAt(value)) return null;
  return { dateKey: value.slice(0, 10), timeKey: value.slice(11, 16) };
}

/** Clean form values for storage: trimmed text, invalid dates dropped. */
export function normalizeTaskValues(values: TaskValues): TaskValues {
  return {
    title: values.title.trim(),
    note: values.note.trim(),
    dueDate: isValidDateKey(values.dueDate) ? values.dueDate : null,
    plannedAt: isValidPlannedAt(values.plannedAt) ? values.plannedAt : null,
  };
}

/** Form values seeded from a stored task (for the edit screen). */
export function taskValuesFromTask(task: PlannerTask): TaskValues {
  return {
    title: task.title,
    note: task.note ?? '',
    dueDate: task.dueDate,
    plannedAt: task.plannedAt,
  };
}

/** Apply edited values to a task, preserving id and completion state. */
export function applyTaskValues(task: PlannerTask, values: TaskValues): PlannerTask {
  const clean = normalizeTaskValues(values);
  const next: PlannerTask = {
    ...task,
    title: clean.title ? clean.title : task.title,
    dueDate: clean.dueDate,
    plannedAt: clean.plannedAt,
  };
  if (clean.note) next.note = clean.note;
  else delete next.note;
  return next;
}

/** A copy of the task with its done state (and completion stamp) set. */
export function withTaskDone(task: PlannerTask, done: boolean, nowIso: string): PlannerTask {
  if (done) return { ...task, done: true, completedAt: nowIso };
  const next: PlannerTask = { ...task, done: false };
  delete next.completedAt;
  return next;
}

// --- timing helpers -----------------------------------------------------------

/** The day a task is scheduled on: its planned day, else its due date. */
export function taskDay(task: PlannerTask): string | null {
  const planned = parsePlannedAt(task.plannedAt);
  if (planned) return planned.dateKey;
  return isValidDateKey(task.dueDate) ? task.dueDate : null;
}

/** Whether an open task's day (or deadline) is before today. */
export function isTaskOverdue(task: PlannerTask, todayKey: string): boolean {
  if (task.done) return false;
  if (isValidDateKey(task.dueDate) && task.dueDate < todayKey) return true;
  const day = taskDay(task);
  return day !== null && day < todayKey;
}

function dayLabel(dateKey: string, todayKey: string): string {
  if (dateKey === todayKey) return 'امروز';
  if (dateKey === addDaysToDateKey(todayKey, 1)) return 'فردا';
  if (dateKey === addDaysToDateKey(todayKey, -1)) return 'دیروز';
  return formatJalaliShort(dateKey);
}

/**
 * One-line timing summary for a task row, e.g. «امروز ساعت ۱۷:۰۰» or
 * «مهلت: ۱۲ دی ۱۴۰۳». Empty when the task has no date at all.
 */
export function describeTaskTiming(task: PlannerTask, todayKey: string): string {
  const planned = parsePlannedAt(task.plannedAt);
  const due = isValidDateKey(task.dueDate) ? task.dueDate : null;
  const parts: string[] = [];
  if (planned) {
    const label = dayLabel(planned.dateKey, todayKey);
    const time = formatTimeFa(planned.timeKey);
    parts.push(time ? `${label} · ساعت ${time}` : label);
  }
  if (due && (!planned || planned.dateKey !== due)) {
    parts.push(`مهلت: ${dayLabel(due, todayKey)}`);
  }
  return parts.join(' · ');
}

// --- grouping -----------------------------------------------------------------

export type TaskSectionId = 'overdue' | 'today' | 'tomorrow' | 'upcoming' | 'nodate' | 'done';

export interface TaskSection {
  id: TaskSectionId;
  title: string;
  tasks: PlannerTask[];
}

const SECTION_TITLES: Record<TaskSectionId, string> = {
  overdue: 'عقب‌افتاده',
  today: 'امروز',
  tomorrow: 'فردا',
  upcoming: 'آینده',
  nodate: 'بدون تاریخ',
  done: 'انجام‌شده',
};

function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Open-task order: day, then planned moment, then creation order. */
function compareOpenTasks(a: PlannerTask, b: PlannerTask): number {
  const dayA = taskDay(a);
  const dayB = taskDay(b);
  if (dayA === null && dayB !== null) return 1;
  if (dayA !== null && dayB === null) return -1;
  if (dayA !== null && dayB !== null && dayA !== dayB) return compareStrings(dayA, dayB);
  const plannedA = a.plannedAt ?? '';
  const plannedB = b.plannedAt ?? '';
  if (plannedA !== plannedB) {
    if (!plannedA) return 1;
    if (!plannedB) return -1;
    return compareStrings(plannedA, plannedB);
  }
  const byCreated = compareStrings(a.createdAt, b.createdAt);
  if (byCreated !== 0) return byCreated;
  return a.id - b.id;
}

/** Done-task order: most recently completed first. */
function compareDoneTasks(a: PlannerTask, b: PlannerTask): number {
  const doneA = a.completedAt ?? '';
  const doneB = b.completedAt ?? '';
  if (doneA !== doneB) {
    if (!doneA) return 1;
    if (!doneB) return -1;
    return compareStrings(doneB, doneA);
  }
  const byCreated = compareStrings(b.createdAt, a.createdAt);
  if (byCreated !== 0) return byCreated;
  return b.id - a.id;
}

/**
 * Split tasks into display sections for the given today key:
 * overdue, today, tomorrow, upcoming, no-date, then done. Empty
 * sections are omitted. The input array is not mutated.
 */
export function groupTasks(tasks: readonly PlannerTask[], todayKey: string): TaskSection[] {
  const tomorrowKey = addDaysToDateKey(todayKey, 1);
  const buckets: Record<TaskSectionId, PlannerTask[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    upcoming: [],
    nodate: [],
    done: [],
  };
  for (const task of tasks) {
    if (task.done) {
      buckets.done.push(task);
    } else if (isTaskOverdue(task, todayKey)) {
      buckets.overdue.push(task);
    } else {
      const day = taskDay(task);
      if (day === null) buckets.nodate.push(task);
      else if (day === todayKey) buckets.today.push(task);
      else if (day === tomorrowKey) buckets.tomorrow.push(task);
      else buckets.upcoming.push(task);
    }
  }
  buckets.done.sort(compareDoneTasks);
  (['overdue', 'today', 'tomorrow', 'upcoming', 'nodate'] as TaskSectionId[]).forEach((id) => {
    buckets[id].sort(compareOpenTasks);
  });
  const order: TaskSectionId[] = ['overdue', 'today', 'tomorrow', 'upcoming', 'nodate', 'done'];
  return order
    .filter((id) => buckets[id].length > 0)
    .map((id) => ({ id, title: SECTION_TITLES[id], tasks: buckets[id] }));
}

/** Number of tasks still open. */
export function openTaskCount(tasks: readonly PlannerTask[]): number {
  return tasks.reduce((count, task) => (task.done ? count : count + 1), 0);
}

/** Open tasks that are overdue or due today (the section-switch badge). */
export function urgentTaskCount(tasks: readonly PlannerTask[], todayKey: string): number {
  return tasks.reduce((count, task) => {
    if (task.done) return count;
    if (isTaskOverdue(task, todayKey)) return count + 1;
    return taskDay(task) === todayKey ? count + 1 : count;
  }, 0);
}

// --- search -------------------------------------------------------------------

/**
 * Filter tasks by a free-text query over title and note, through the
 * same Persian match keys as file search. Every query word must
 * match somewhere. An empty query returns everything. Order is the
 * caller's (grouping sorts afterwards).
 */
export function searchTasks(tasks: readonly PlannerTask[], query: string): PlannerTask[] {
  const tokens = matchKey(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...tasks];
  return tasks.filter((task) => {
    const haystack = matchKey(`${task.title} ${task.note ?? ''}`);
    return tokens.every((token) => haystack.includes(token));
  });
}

// --- store parsing --------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIntOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function coerceTask(raw: unknown): PlannerTask | null {
  if (!isRecord(raw)) return null;
  const id = toIntOrNull(raw.id);
  const title = toStringOrNull(raw.title);
  if (id === null || id < 1 || title === null || !title.trim()) return null;
  const task: PlannerTask = {
    id,
    title,
    dueDate: isValidDateKey(raw.dueDate) ? raw.dueDate : null,
    plannedAt: isValidPlannedAt(raw.plannedAt) ? raw.plannedAt : null,
    done: raw.done === true,
    createdAt: toStringOrNull(raw.createdAt) ?? '',
  };
  const note = toStringOrNull(raw.note);
  if (note) task.note = note;
  const completedAt = toStringOrNull(raw.completedAt);
  if (completedAt) task.completedAt = completedAt;
  return task;
}

export function serializeTaskStore(store: TaskStore): string {
  return JSON.stringify(store);
}

export interface ParseTaskStoreResult {
  store: TaskStore;
  /** True when the value is not a JSON object with a tasks array. */
  corrupt: boolean;
  /** True when malformed or duplicate-id task entries were skipped. */
  repaired: boolean;
}

/** Parse a task store and report whether malformed entries were dropped. */
export function parseTaskStoreResult(text: string | null | undefined): ParseTaskStoreResult {
  const empty = (): TaskStore => ({ tasks: [], nextId: 1 });
  if (!text) return { store: empty(), corrupt: false, repaired: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { store: empty(), corrupt: true, repaired: false };
  }
  if (!isRecord(raw) || !Array.isArray(raw.tasks)) {
    return { store: empty(), corrupt: true, repaired: false };
  }

  const seen = new Set<number>();
  const tasks: PlannerTask[] = [];
  let maxId = 0;
  let repaired = false;
  for (const entry of raw.tasks) {
    const task = coerceTask(entry);
    if (!task || seen.has(task.id)) {
      repaired = true;
      continue;
    }
    seen.add(task.id);
    tasks.push(task);
    if (task.id > maxId) maxId = task.id;
  }
  const storedNext = toIntOrNull(raw.nextId) ?? 1;
  return {
    store: { tasks, nextId: Math.max(storedNext, maxId + 1, 1) },
    corrupt: false,
    repaired,
  };
}

export function parseTaskStore(text: string | null | undefined): TaskStore {
  return parseTaskStoreResult(text).store;
}
