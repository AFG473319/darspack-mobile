import { describe, expect, it } from 'vitest';
import { bulkEditDirty, classifyDraftsDirty, classifyValuesDirty, taskValuesDirty } from './formDirty';
import type { ClassifyValues } from '../library/classify';
import type { TaskValues } from '../planner/tasks';

const task: TaskValues = { title: 'مرور', note: '', dueDate: '2026-01-01', plannedAt: null };

describe('taskValuesDirty', () => {
  it('is clean for the opened values', () => {
    expect(taskValuesDirty(task, { ...task })).toBe(false);
  });

  it('detects an edit in any field', () => {
    expect(taskValuesDirty({ ...task, title: 'تازه' }, task)).toBe(true);
    expect(taskValuesDirty({ ...task, note: 'یادداشت' }, task)).toBe(true);
    expect(taskValuesDirty({ ...task, dueDate: null }, task)).toBe(true);
    expect(taskValuesDirty({ ...task, plannedAt: '2026-01-01T08:00' }, task)).toBe(true);
  });
});

function classify(overrides: Partial<ClassifyValues>): ClassifyValues {
  return {
    subject: null,
    chapter: null,
    lesson: null,
    kind: 'سایر',
    tags: [],
    note: '',
    schoolYear: null,
    name: 'file.pdf',
    ...overrides,
  };
}

describe('classifyValuesDirty', () => {
  it('is clean for equal values including tags', () => {
    expect(classifyValuesDirty(classify({ tags: ['a', 'b'] }), classify({ tags: ['a', 'b'] }))).toBe(false);
  });

  it('detects a changed scalar field', () => {
    expect(classifyValuesDirty(classify({ subject: 'ریاضی' }), classify({}))).toBe(true);
    expect(classifyValuesDirty(classify({ chapter: 2 }), classify({}))).toBe(true);
    expect(classifyValuesDirty(classify({ name: 'other.pdf' }), classify({}))).toBe(true);
  });

  it('detects a changed tag list', () => {
    expect(classifyValuesDirty(classify({ tags: ['a'] }), classify({}))).toBe(true);
    expect(classifyValuesDirty(classify({ tags: ['b', 'a'] }), classify({ tags: ['a', 'b'] }))).toBe(true);
  });
});

describe('classifyDraftsDirty', () => {
  it('is clean when every draft matches the opened draft', () => {
    const opened = new Map([[1, classify({})]]);
    expect(classifyDraftsDirty(opened, new Map([[1, classify({})]]))).toBe(false);
  });

  it('detects one edited draft and a size change', () => {
    const opened = new Map([[1, classify({})]]);
    expect(classifyDraftsDirty(opened, new Map([[1, classify({ subject: 'فیزیک' })]]))).toBe(true);
    expect(classifyDraftsDirty(opened, new Map())).toBe(true);
  });
});

const cleanBulk = {
  subjectMode: 'keep',
  subjectText: '',
  kind: undefined,
  chapterMode: 'keep',
  chapterText: '',
  lessonMode: 'keep',
  lessonText: '',
  yearClear: false,
  yearText: '',
  touchedCount: 0,
};

describe('bulkEditDirty', () => {
  it('is clean in the untouched keep-everything state', () => {
    expect(bulkEditDirty(cleanBulk)).toBe(false);
  });

  it('detects a same-for-all choice or text', () => {
    expect(bulkEditDirty({ ...cleanBulk, subjectMode: 'clear' })).toBe(true);
    expect(bulkEditDirty({ ...cleanBulk, subjectText: 'ریاضی' })).toBe(true);
    expect(bulkEditDirty({ ...cleanBulk, kind: 'جزوه' })).toBe(true);
    expect(bulkEditDirty({ ...cleanBulk, chapterText: '3' })).toBe(true);
    expect(bulkEditDirty({ ...cleanBulk, yearClear: true })).toBe(true);
  });

  it('detects a touched per-file draft', () => {
    expect(bulkEditDirty({ ...cleanBulk, touchedCount: 2 })).toBe(true);
  });
});
