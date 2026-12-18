import { describe, expect, it } from 'vitest';
import { missingEntityKind } from './missingEntity';

describe('missingEntityKind', () => {
  it('reports a missing file behind detail/edit screens', () => {
    expect(missingEntityKind('detail', false)).toBe('file');
    expect(missingEntityKind('edit', false)).toBe('file');
  });

  it('reports a missing task behind the task edit screen', () => {
    expect(missingEntityKind('taskEdit', false)).toBe('task');
  });

  it('reports nothing while the entity exists', () => {
    expect(missingEntityKind('detail', true)).toBeNull();
    expect(missingEntityKind('edit', true)).toBeNull();
    expect(missingEntityKind('taskEdit', true)).toBeNull();
  });

  it('reports nothing for screens without a single entity', () => {
    expect(missingEntityKind('home', false)).toBeNull();
    expect(missingEntityKind('import', false)).toBeNull();
  });
});
