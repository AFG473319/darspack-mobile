/**
 * Draft restore after a failed send: the captured draft and staged
 * attachments are restored only into a composer that is still empty.
 * Text or attachments added while the send was in flight stay put.
 */

export interface FailedSendRestore<T> {
  /** Draft to restore, or null when the composer already holds text. */
  draft: string | null;
  /** Staged attachments to restore, or null when some are already staged. */
  staged: readonly T[] | null;
}

export function failedSendRestore<T>(args: {
  currentDraft: string;
  currentStagedCount: number;
  sentDraft: string;
  sentStaged: readonly T[];
}): FailedSendRestore<T> {
  return {
    draft: args.currentDraft === '' ? args.sentDraft : null,
    staged: args.currentStagedCount === 0 ? args.sentStaged : null,
  };
}
