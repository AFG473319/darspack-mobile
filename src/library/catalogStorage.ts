// Catalog persistence (AsyncStorage). Loads never throw: a missing
// store reads as an empty library, and a corrupt primary copy is
// quarantined verbatim (once) before falling back to the backup slot.
// Saves write the same serialized value to the primary and backup
// slots and reject on failure so callers can surface a failed save
// instead of believing the catalog was stored.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseCatalogDetailed, serializeCatalog, type Catalog } from './catalog';

export const CATALOG_KEY = 'darspack.catalog.v1';
export const CATALOG_BACKUP_KEY = 'darspack.catalog.v1.backup';
export const CATALOG_CORRUPT_KEY = 'darspack.catalog.v1.corrupt';

export interface LoadedCatalog {
  catalog: Catalog;
  corrupt: boolean;
  recoveredFromBackup: boolean;
  quarantined: boolean;
}

export async function loadCatalogDetailed(): Promise<LoadedCatalog> {
  let primaryText: string | null = null;
  let primaryReadFailed = false;
  try {
    primaryText = await AsyncStorage.getItem(CATALOG_KEY);
  } catch {
    primaryReadFailed = true;
  }
  const primary = parseCatalogDetailed(primaryText);
  if (!primary.corrupt && !primaryReadFailed) {
    return {
      catalog: primary.catalog,
      corrupt: false,
      recoveredFromBackup: false,
      quarantined: false,
    };
  }

  // Preserve the unreadable primary copy for inspection, without ever
  // overwriting a quarantine saved by an earlier load.
  let quarantined = false;
  if (primary.corrupt && primaryText !== null) {
    try {
      const existing = await AsyncStorage.getItem(CATALOG_CORRUPT_KEY);
      if (!existing) {
        await AsyncStorage.setItem(CATALOG_CORRUPT_KEY, primaryText);
        quarantined = true;
      }
    } catch {
      // Quarantine is best-effort; the backup fallback below still runs.
    }
  }

  try {
    const backupText = await AsyncStorage.getItem(CATALOG_BACKUP_KEY);
    if (backupText) {
      const backup = parseCatalogDetailed(backupText);
      if (!backup.corrupt) {
        return {
          catalog: backup.catalog,
          corrupt: primary.corrupt,
          recoveredFromBackup: true,
          quarantined,
        };
      }
    }
  } catch {
    // Fall through to the empty catalog below.
  }

  return {
    catalog: { files: [], nextId: 1 },
    corrupt: primary.corrupt,
    recoveredFromBackup: false,
    quarantined,
  };
}

export async function loadCatalog(): Promise<Catalog> {
  return (await loadCatalogDetailed()).catalog;
}

/**
 * Persist the catalog to both slots. Rejects when a write fails: if
 * the primary write fails, the backup slot is attempted on its own
 * and the primary error is then thrown.
 */
export async function saveCatalog(catalog: Catalog): Promise<void> {
  const text = serializeCatalog(catalog);
  try {
    await AsyncStorage.setItem(CATALOG_KEY, text);
  } catch (primaryError) {
    try {
      await AsyncStorage.setItem(CATALOG_BACKUP_KEY, text);
    } catch {
      // The primary error below is the one reported to the caller.
    }
    throw primaryError;
  }
  await AsyncStorage.setItem(CATALOG_BACKUP_KEY, text);
}
