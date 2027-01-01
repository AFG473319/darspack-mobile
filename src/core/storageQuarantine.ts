import AsyncStorage from '@react-native-async-storage/async-storage';

/** Maximum archived quarantine copies kept per slot key. */
export const MAX_QUARANTINE_ARCHIVES = 8;

let quarantineArchiveCounter = 0;
let snapshotCounter = 0;

/**
 * Archive the copy currently held at `corruptKey` before it is
 * replaced, keeping a bounded list of archive keys. Throws when the
 * archive copy cannot be written, so the caller leaves `corruptKey`
 * untouched instead of destroying the only preserved copy.
 */
async function archiveExistingQuarantine(existing: string, corruptKey: string): Promise<void> {
  quarantineArchiveCounter += 1;
  const archiveKey = `${corruptKey}.archive.${Date.now().toString(36)}.${quarantineArchiveCounter.toString(36)}`;
  await AsyncStorage.setItem(archiveKey, existing);

  const indexKey = `${corruptKey}.archiveIndex`;
  let keys: string[] = [];
  try {
    const raw = await AsyncStorage.getItem(indexKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      keys = parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    keys = [];
  }
  const nextKeys = [...keys.filter((key) => key !== archiveKey), archiveKey];
  const overflow = nextKeys.slice(0, Math.max(0, nextKeys.length - MAX_QUARANTINE_ARCHIVES));
  const keptKeys = nextKeys.slice(Math.max(0, nextKeys.length - MAX_QUARANTINE_ARCHIVES));
  try {
    await AsyncStorage.setItem(indexKey, JSON.stringify(keptKeys));
    for (const staleKey of overflow) {
      try {
        await AsyncStorage.removeItem(staleKey);
      } catch {
        // Pruning stale archives is best-effort.
      }
    }
  } catch {
    // The archive key itself is written; index failure must not drop it.
  }
}

/**
 * Preserve a raw stored text in its quarantine key without ever
 * losing an earlier preserved copy:
 * - Returns 'already' when the identical text is already stored.
 * - When a different copy already occupies `corruptKey`, that
 *   previous copy is archived under a timestamped key first. If the
 *   archive write fails, `corruptKey` is left untouched and 'failed'
 *   is returned.
 * - Then the new text is written to `corruptKey`.
 */
export async function quarantineText(
  text: string,
  corruptKey: string,
): Promise<'written' | 'already' | 'failed'> {
  try {
    const existing = await AsyncStorage.getItem(corruptKey);
    if (existing === text) return 'already';
    if (existing !== null && existing !== '') {
      try {
        await archiveExistingQuarantine(existing, corruptKey);
      } catch {
        return 'failed';
      }
    }
    await AsyncStorage.setItem(corruptKey, text);
    return 'written';
  } catch {
    return 'failed';
  }
}

/**
 * Copy raw values into brand-new, never-overwritten keys before an
 * explicit reset replaces live slots. Returns false (and writes no
 * live key) when reading any source value or storing any snapshot
 * fails, so the caller can abort the reset safely.
 */
export async function snapshotRawValues(
  values: readonly (string | null)[],
  keyPrefix: string,
): Promise<boolean> {
  const present = values.filter((value): value is string => value !== null);
  if (present.length === 0) return true;
  const stamp = `${Date.now().toString(36)}-${(++snapshotCounter).toString(36)}`;
  try {
    for (let i = 0; i < present.length; i += 1) {
      await AsyncStorage.setItem(`${keyPrefix}.${stamp}.${i}`, present[i] as string);
    }
    return true;
  } catch {
    return false;
  }
}
