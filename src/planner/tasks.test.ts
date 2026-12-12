import { describe, expect, it } from 'vitest';

import {
  applyTaskValues,
  describeTaskTiming,
  groupTasks,
  isTaskOverdue,
  isValidPlannedAt,
  normalizeTaskValues,
  openTaskCount,
  parsePlannedAt,
  parseTaskStore,
  searchTasks,
  serializeTaskStore,
  taskDay,
  taskValuesFromTask,
  urgentTaskCount,
  withTaskDone,
} from './tasks';
import type { PlannerTask } from './tasks';

const TODAY = '2026-10-01';

function makeTask(overrides: Partial<PlannerTask>): PlannerTask {
  return {
    id: 1,
    title: 'کار',
    dueDate: null,
    plannedAt: null,
    done: false,
    createdAt: '2026-09-20T08:00:00.000Z',
    ...overrides,
  };
}

describe('plannedAt validation', () => {
  it('accepts real local moments', () => {
    expect(isValidPlannedAt('2026-10-01T17:30')).toBe(true);
    expect(isValidPlannedAt('2024-02-29T00:00')).toBe(true);
  });

  it('rejects impossible or malformed moments', () => {
    expect(isValidPlannedAt('2026-02-29T10:00')).toBe(false);
    expect(isValidPlannedAt('2026-10-01T24:00')).toBe(false);
    expect(isValidPlannedAt('2026-10-01 17:30')).toBe(false);
    expect(isValidPlannedAt('2026-10-01T17:30:00')).toBe(false);
    expect(isValidPlannedAt(null)).toBe(false);
  });

  it('splits a planned moment into day and time', () => {
    expect(parsePlannedAt('2026-10-01T17:30')).toEqual({ dateKey: '2026-10-01', timeKey: '17:30' });
    expect(parsePlannedAt('junk')).toBeNull();
    expect(parsePlannedAt(null)).toBeNull();
  });
});

describe('taskDay and overdue', () => {
  it('prefers the planned day over the due date', () => {
    expect(taskDay(makeTask({ dueDate: '2026-10-05', plannedAt: '2026-10-02T09:00' }))).toBe('2026-10-02');
    expect(taskDay(makeTask({ dueDate: '2026-10-05' }))).toBe('2026-10-05');
    expect(taskDay(makeTask({}))).toBeNull();
  });

  it('flags open tasks past their day or deadline', () => {
    expect(isTaskOverdue(makeTask({ dueDate: '2026-09-30' }), TODAY)).toBe(true);
    expect(isTaskOverdue(makeTask({ plannedAt: '2026-09-30T10:00', dueDate: '2026-10-03' }), TODAY)).toBe(true);
    expect(isTaskOverdue(makeTask({ dueDate: TODAY }), TODAY)).toBe(false);
    expect(isTaskOverdue(makeTask({ dueDate: '2026-10-02' }), TODAY)).toBe(false);
    expect(isTaskOverdue(makeTask({}), TODAY)).toBe(false);
  });

  it('never flags done tasks', () => {
    expect(isTaskOverdue(makeTask({ dueDate: '2026-01-01', done: true }), TODAY)).toBe(false);
  });
});

describe('describeTaskTiming', () => {
  it('describes planned moments with relative days', () => {
    expect(describeTaskTiming(makeTask({ plannedAt: '2026-10-01T17:00' }), TODAY)).toBe('امروز · ساعت ۱۷:۰۰');
    expect(describeTaskTiming(makeTask({ plannedAt: '2026-10-02T09:30' }), TODAY)).toBe('فردا · ساعت ۰۹:۳۰');
    expect(describeTaskTiming(makeTask({ plannedAt: '2026-09-30T09:30' }), TODAY)).toBe('دیروز · ساعت ۰۹:۳۰');
  });

  it('describes due dates and combinations', () => {
    expect(describeTaskTiming(makeTask({ dueDate: '2026-10-01' }), TODAY)).toBe('سررسید: امروز');
    const both = describeTaskTiming(
      makeTask({ dueDate: '2026-10-03', plannedAt: '2026-10-01T17:00' }),
      TODAY,
    );
    expect(both.startsWith('امروز · ساعت ۱۷:۰۰ · سررسید: ')).toBe(true);
    const sameDay = describeTaskTiming(
      makeTask({ dueDate: '2026-10-01', plannedAt: '2026-10-01T17:00' }),
      TODAY,
    );
    expect(sameDay).toBe('امروز · ساعت ۱۷:۰۰');
  });

  it('is empty without any date', () => {
    expect(describeTaskTiming(makeTask({}), TODAY)).toBe('');
  });
});

describe('groupTasks', () => {
  const tasks: PlannerTask[] = [
    makeTask({ id: 1, title: 'nodate', createdAt: '2026-09-01T08:00:00.000Z' }),
    makeTask({ id: 2, title: 'upcoming', dueDate: '2026-10-10' }),
    makeTask({ id: 3, title: 'today due', dueDate: TODAY }),
    makeTask({ id: 4, title: 'today planned', plannedAt: '2026-10-01T08:00' }),
    makeTask({ id: 5, title: 'tomorrow', dueDate: '2026-10-02' }),
    makeTask({ id: 6, title: 'overdue', dueDate: '2026-09-29' }),
    makeTask({ id: 7, title: 'overdue planned', plannedAt: '2026-09-30T10:00' }),
    makeTask({
      id: 8,
      title: 'done',
      dueDate: '2026-09-20',
      done: true,
      completedAt: '2026-09-30T12:00:00.000Z',
    }),
    makeTask({
      id: 9,
      title: 'done newer',
      done: true,
      completedAt: '2026-10-01T09:00:00.000Z',
    }),
  ];

  it('buckets tasks in display order and omits empty sections', () => {
    const sections = groupTasks(tasks, TODAY);
    expect(sections.map((s) => s.id)).toEqual(['overdue', 'today', 'tomorrow', 'upcoming', 'nodate', 'done']);
    expect(sections.map((s) => s.title)).toEqual([
      'عقب\u200Cافتاده',
      'امروز',
      'فردا',
      'آینده',
      'بدون تاریخ',
      'انجام\u200Cشده',
    ]);
  });

  it('sorts overdue by day and done by completion time', () => {
    const sections = groupTasks(tasks, TODAY);
    const byId = new Map(sections.map((s) => [s.id, s.tasks.map((t) => t.id)]));
    expect(byId.get('overdue')).toEqual([6, 7]);
    expect(byId.get('today')).toEqual([4, 3]); // planned 08:00 before time-less
    expect(byId.get('done')).toEqual([9, 8]);
  });

  it('counts open and urgent tasks', () => {
    expect(openTaskCount(tasks)).toBe(7);
    // 2 overdue + 2 today.
    expect(urgentTaskCount(tasks, TODAY)).toBe(4);
  });

  it('returns no sections for an empty list', () => {
    expect(groupTasks([], TODAY)).toEqual([]);
  });
});

describe('searchTasks', () => {
  const tasks = [
    makeTask({ id: 1, title: 'مرور فصل ۲ ریاضی', note: 'تمرین آخر فصل' }),
    makeTask({ id: 2, title: 'حل نمونه\u200Cسوال علوم', note: '' }),
    makeTask({ id: 3, title: 'خرید دفتر', note: 'ریاضی و فیزیک' }),
  ];

  it('matches title and note through Persian match keys', () => {
    expect(searchTasks(tasks, 'رياضي').map((t) => t.id)).toEqual([1, 3]);
    expect(searchTasks(tasks, 'فصل ۲').map((t) => t.id)).toEqual([1]);
    expect(searchTasks(tasks, 'نبود')).toEqual([]);
  });

  it('requires every query word to match', () => {
    expect(searchTasks(tasks, 'ریاضی دفتر').map((t) => t.id)).toEqual([3]);
  });

  it('returns everything for an empty query', () => {
    expect(searchTasks(tasks, '  ').map((t) => t.id)).toEqual([1, 2, 3]);
  });
});

describe('value helpers', () => {
  it('normalizes values for storage', () => {
    expect(
      normalizeTaskValues({ title: '  کار  ', note: '  یادداشت ', dueDate: 'junk', plannedAt: '2026-10-01T08:00' }),
    ).toEqual({ title: 'کار', note: 'یادداشت', dueDate: null, plannedAt: '2026-10-01T08:00' });
  });

  it('round-trips a task through form values', () => {
    const task = makeTask({ title: 'کار', note: 'یادداشت', dueDate: '2026-10-03', plannedAt: '2026-10-02T09:00' });
    const values = taskValuesFromTask(task);
    expect(values).toEqual({ title: 'کار', note: 'یادداشت', dueDate: '2026-10-03', plannedAt: '2026-10-02T09:00' });
    expect(applyTaskValues(task, values)).toEqual(task);
  });

  it('clears an emptied note and keeps the old title when blanked', () => {
    const task = makeTask({ title: 'کار', note: 'یادداشت' });
    const next = applyTaskValues(task, { title: '   ', note: '  ', dueDate: null, plannedAt: null });
    expect(next.title).toBe('کار');
    expect(next.note).toBeUndefined();
  });

  it('stamps and clears completion', () => {
    const task = makeTask({ title: 'کار' });
    const done = withTaskDone(task, true, '2026-10-01T10:00:00.000Z');
    expect(done.done).toBe(true);
    expect(done.completedAt).toBe('2026-10-01T10:00:00.000Z');
    const reopened = withTaskDone(done, false, '2026-10-01T11:00:00.000Z');
    expect(reopened.done).toBe(false);
    expect(reopened.completedAt).toBeUndefined();
  });
});

describe('store parsing', () => {
  it('round-trips through serialization', () => {
    const store = {
      tasks: [makeTask({ id: 3, title: 'کار', dueDate: '2026-10-02', plannedAt: '2026-10-02T09:00', done: true, completedAt: '2026-10-01T00:00:00.000Z' })],
      nextId: 4,
    };
    expect(parseTaskStore(serializeTaskStore(store))).toEqual(store);
  });

  it('skips malformed entries and degrades bad dates to null', () => {
    const text = JSON.stringify({
      tasks: [
        { id: 1, title: 'سالم', dueDate: '2026-10-02', plannedAt: 'junk', done: true, createdAt: 'x' },
        { id: 2, title: '   ' },
        { id: 'x', title: 'شناسهٔ خراب' },
        { id: 1, title: 'تکراری' },
        'garbage',
        { id: 5, title: 'تاریخ خراب', dueDate: '2026-02-30', plannedAt: '2026-10-01T25:00' },
      ],
      nextId: 3,
    });
    const store = parseTaskStore(text);
    expect(store.tasks.map((t) => t.id)).toEqual([1, 5]);
    expect(store.tasks[0]?.plannedAt).toBeNull();
    expect(store.tasks[1]?.dueDate).toBeNull();
    expect(store.tasks[1]?.plannedAt).toBeNull();
    expect(store.nextId).toBe(6);
  });

  it('reads missing or unreadable stores as empty', () => {
    expect(parseTaskStore(null)).toEqual({ tasks: [], nextId: 1 });
    expect(parseTaskStore('')).toEqual({ tasks: [], nextId: 1 });
    expect(parseTaskStore('{bad json')).toEqual({ tasks: [], nextId: 1 });
    expect(parseTaskStore('{"tasks":{}}')).toEqual({ tasks: [], nextId: 1 });
  });
});
