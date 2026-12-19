/**
 * Trash selection bookkeeping: a held selection or pending
 * confirmation is only valid for a file that is still in the trash.
 * A file restored (or erased) elsewhere must drop out of both, so a
 * bulk action can never act on an active library file.
 */

export interface TrashFileLike {
  id: number;
  deletedAt?: string | null;
}

export interface PrunedTrashSelection {
  selectedIds: number[];
  confirmId: number | null;
}

/** Keep only ids that belong to a currently trashed file, in input order. */
export function trashedFileIds(
  files: readonly TrashFileLike[],
  ids: readonly number[],
): number[] {
  const trashed = new Set<number>();
  for (const file of files) {
    if (file.deletedAt) trashed.add(file.id);
  }
  const kept: number[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (!trashed.has(id) || seen.has(id)) continue;
    seen.add(id);
    kept.push(id);
  }
  return kept;
}

/** Prune a held selection and single-file confirmation against the current files. */
export function pruneTrashSelection(
  files: readonly TrashFileLike[],
  selectedIds: readonly number[],
  confirmId: number | null,
): PrunedTrashSelection {
  const prunedSelected = trashedFileIds(files, selectedIds);
  const confirmKept =
    confirmId !== null &&
    files.some((file) => file.id === confirmId && file.deletedAt);
  return {
    selectedIds: prunedSelected,
    confirmId: confirmKept ? confirmId : null,
  };
}
