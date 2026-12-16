/**
 * Unsaved-change checks for the form screens: pure field comparisons
 * against the values the form opened with, so a clean form never
 * prompts and a touched form does not lose its edits silently.
 */
import type { ClassifyValues } from '../library/classify';
import type { TaskValues } from '../planner/tasks';

export function taskValuesDirty(current: TaskValues, initial: TaskValues): boolean {
  return (
    current.title !== initial.title ||
    current.note !== initial.note ||
    current.dueDate !== initial.dueDate ||
    current.plannedAt !== initial.plannedAt
  );
}

export function classifyValuesDirty(current: ClassifyValues, initial: ClassifyValues): boolean {
  return (
    current.name !== initial.name ||
    current.subject !== initial.subject ||
    current.chapter !== initial.chapter ||
    current.lesson !== initial.lesson ||
    current.kind !== initial.kind ||
    current.note !== initial.note ||
    current.schoolYear !== initial.schoolYear ||
    current.tags.length !== initial.tags.length ||
    current.tags.some((tag, index) => tag !== initial.tags[index])
  );
}

/** True when any per-file draft differs from the draft the review opened with. */
export function classifyDraftsDirty(
  initial: ReadonlyMap<number, ClassifyValues>,
  current: ReadonlyMap<number, ClassifyValues>,
): boolean {
  if (current.size !== initial.size) return true;
  let dirty = false;
  current.forEach((draft, id) => {
    const opened = initial.get(id);
    if (!opened || classifyValuesDirty(draft, opened)) dirty = true;
  });
  return dirty;
}

/** Bulk-edit form state, in the shape the screen holds it. */
export interface BulkEditFormState {
  subjectMode: string;
  subjectText: string;
  kind: string | undefined;
  chapterMode: string;
  chapterText: string;
  lessonMode: string;
  lessonText: string;
  yearClear: boolean;
  yearText: string;
  touchedCount: number;
}

/**
 * True when the bulk form would apply (or has recorded) any change:
 * a same-for-all field moved off its keep default, or at least one
 * per-file draft was touched.
 */
export function bulkEditDirty(state: BulkEditFormState): boolean {
  return (
    state.touchedCount > 0 ||
    state.subjectMode !== 'keep' ||
    state.subjectText.trim() !== '' ||
    state.kind !== undefined ||
    state.chapterMode !== 'keep' ||
    state.chapterText.trim() !== '' ||
    state.lessonMode !== 'keep' ||
    state.lessonText.trim() !== '' ||
    state.yearClear ||
    state.yearText.trim() !== ''
  );
}
