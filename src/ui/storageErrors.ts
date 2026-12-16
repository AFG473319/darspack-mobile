/**
 * Storage-error banner text: reports accumulate one per line instead
 * of the newest report replacing the ones still unread, and an
 * identical report is not repeated.
 */

/** Append `message` to the banner text unless it is already there. */
export function appendStorageError(current: string | null, message: string): string {
  if (!current) return message;
  const lines = current.split('\n');
  if (lines.includes(message)) return current;
  return `${current}\n${message}`;
}

/**
 * Drop every line equal to `message` (a save just succeeded, so its
 * report no longer applies); other reports stay on the banner.
 */
export function removeStorageError(current: string | null, message: string): string | null {
  if (!current) return null;
  const lines = current.split('\n').filter((line) => line !== message);
  return lines.length > 0 ? lines.join('\n') : null;
}
