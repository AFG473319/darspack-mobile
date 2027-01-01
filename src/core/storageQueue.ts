/**
 * Per-key promise chains for AsyncStorage writes. Two rapid saves
 * targeting the same key run in call order, so an older write that
 * is slow to reach disk cannot overwrite a newer one.
 */
const chains = new Map<string, Promise<unknown>>();

export function serializeStorageWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.then(work, work);
  chains.set(
    key,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}
