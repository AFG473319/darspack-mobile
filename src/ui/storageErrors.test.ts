import { describe, expect, it } from 'vitest';
import { appendStorageError, removeStorageError } from './storageErrors';

describe('appendStorageError', () => {
  it('starts the banner with the first report', () => {
    expect(appendStorageError(null, 'خطا الف')).toBe('خطا الف');
  });

  it('keeps earlier reports when a later one arrives', () => {
    expect(appendStorageError('خطا الف', 'خطا ب')).toBe('خطا الف\nخطا ب');
  });

  it('does not repeat an identical report', () => {
    expect(appendStorageError('خطا الف', 'خطا الف')).toBe('خطا الف');
    expect(appendStorageError('خطا الف\nخطا ب', 'خطا الف')).toBe('خطا الف\nخطا ب');
  });
});

describe('removeStorageError', () => {
  it('removes only the matching line and keeps the rest', () => {
    expect(removeStorageError('خطا الف\nخطا ب', 'خطا الف')).toBe('خطا ب');
  });

  it('clears the banner when the last report is removed', () => {
    expect(removeStorageError('خطا الف', 'خطا الف')).toBeNull();
  });

  it('leaves the banner unchanged for an absent report', () => {
    expect(removeStorageError('خطا الف', 'خطا ب')).toBe('خطا الف');
    expect(removeStorageError(null, 'خطا الف')).toBeNull();
  });
});
