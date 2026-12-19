/**
 * FIFO prompt queue shared by the folder confirmation: every caller
 * gets its own entry, answering settles only the head entry, and
 * dropping a chat settles just that chat's entries so no caller is
 * left waiting on a sheet that now belongs to someone else.
 */

export interface QueuedPrompt<T> {
  chatId: string | null;
  resolve: (value: T) => void;
}

export function enqueuePrompt<T>(queue: QueuedPrompt<T>[], entry: QueuedPrompt<T>): void {
  queue.push(entry);
}

/** Settle the head entry with `value`. Returns false when the queue was empty. */
export function answerHeadPrompt<T>(queue: QueuedPrompt<T>[], value: T): boolean {
  const head = queue.shift();
  if (!head) return false;
  head.resolve(value);
  return true;
}

/**
 * Settle every queued entry belonging to `chatId` with `value` and
 * remove it from the queue. Returns how many entries were settled.
 */
export function dropPromptsForChat<T>(
  queue: QueuedPrompt<T>[],
  chatId: string,
  value: T,
): number {
  const dropped = queue.filter((entry) => entry.chatId === chatId);
  if (dropped.length === 0) return 0;
  const kept = queue.filter((entry) => entry.chatId !== chatId);
  queue.splice(0, queue.length, ...kept);
  for (const entry of dropped) entry.resolve(value);
  return dropped.length;
}
