// Catalog persistence (AsyncStorage). Storage failures must never crash
// startup: a missing/unreadable store reads as an empty library, and a
// failed save is dropped so the in-memory catalog stays authoritative
// for the session.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseCatalog, serializeCatalog, type Catalog } from './catalog';

const CATALOG_KEY = 'darspack.catalog.v1';

export async function loadCatalog(): Promise<Catalog> {
  try {
    const text = await AsyncStorage.getItem(CATALOG_KEY);
    return parseCatalog(text);
  } catch {
    return { files: [], nextId: 1 };
  }
}

export async function saveCatalog(catalog: Catalog): Promise<void> {
  try {
    await AsyncStorage.setItem(CATALOG_KEY, serializeCatalog(catalog));
  } catch {
    // Best-effort: see module docstring.
  }
}
