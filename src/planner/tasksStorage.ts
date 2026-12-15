// Task-store persistence (AsyncStorage), mirroring the catalog
// storage: failures must never crash startup — reads fall back to
// an empty store and saves report failure by returning false instead
// of throwing, so fire-and-forget callers stay safe while callers
// that care can check the result.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseTaskStore, serializeTaskStore, type TaskStore } from './tasks';

const TASKS_KEY = 'darspack.tasks.v1';

export async function loadTaskStore(): Promise<TaskStore> {
  try {
    const text = await AsyncStorage.getItem(TASKS_KEY);
    return parseTaskStore(text);
  } catch {
    return { tasks: [], nextId: 1 };
  }
}

export async function saveTaskStore(store: TaskStore): Promise<boolean> {
  try {
    await AsyncStorage.setItem(TASKS_KEY, serializeTaskStore(store));
    return true;
  } catch {
    return false;
  }
}
