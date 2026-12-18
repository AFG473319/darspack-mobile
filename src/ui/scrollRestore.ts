/**
 * Scroll-restore arithmetic shared by the list screens: a saved
 * offset is clamped to the content that actually rendered, and a
 * windowed list ratchets toward the target as its content grows
 * instead of jumping to an offset that does not exist yet.
 */

/**
 * Whether a saved offset exists at all. A saved offset of exactly 0
 * (the top of the content) is a real position and must restore to
 * the top; only a missing/null offset means "no saved position".
 */
export function hasSavedScrollOffset(offset: number | null | undefined): boolean {
  return offset !== null && offset !== undefined;
}

/** Largest reachable offset for the given content and viewport sizes. */
export function maxScrollOffset(contentHeight: number, viewportHeight: number): number {
  return Math.max(0, contentHeight - Math.max(0, viewportHeight));
}

/** Clamp a saved offset into the reachable range of rendered content. */
export function clampedScrollOffset(
  offset: number,
  contentHeight: number,
  viewportHeight: number,
): number {
  const target = Math.max(0, offset);
  return Math.min(target, maxScrollOffset(contentHeight, viewportHeight));
}

export interface RestoreStep {
  /** Offset to scroll to now. */
  offset: number;
  /** True when the restore has reached its clamped target and stops. */
  done: boolean;
}

/**
 * One ratchet step for a windowed list: finish at the clamped target
 * once it is reachable (or the content fits the viewport), otherwise
 * scroll as far as the rendered content currently allows and retry
 * on the next content-size report, up to `maxAttempts`.
 */
export function nextRestoreStep(args: {
  target: number;
  contentHeight: number;
  viewportHeight: number;
  attempt: number;
  maxAttempts?: number;
}): RestoreStep {
  const { target, contentHeight, viewportHeight, attempt } = args;
  const maxAttempts = args.maxAttempts ?? 8;
  if (contentHeight <= 0) {
    return { offset: 0, done: attempt >= maxAttempts };
  }
  if (viewportHeight > 0 && contentHeight <= viewportHeight) {
    return { offset: 0, done: true };
  }
  const clamped = clampedScrollOffset(target, contentHeight, viewportHeight);
  if (clamped >= Math.max(0, target) || attempt >= maxAttempts) {
    return { offset: clamped, done: true };
  }
  return { offset: maxScrollOffset(contentHeight, viewportHeight), done: false };
}
