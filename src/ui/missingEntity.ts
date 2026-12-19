/**
 * Missing-entity decision for detail/edit screens: when the record
 * behind the open screen no longer exists, the screen shows an
 * explicit missing state (with a working back action) instead of
 * falling through to an inactive list underneath.
 */

export type MissingEntityKind = 'file' | 'task';

export function missingEntityKind(
  screenName: string,
  hasEntity: boolean,
): MissingEntityKind | null {
  if (hasEntity) return null;
  if (screenName === 'detail' || screenName === 'edit') return 'file';
  if (screenName === 'taskEdit') return 'task';
  return null;
}
