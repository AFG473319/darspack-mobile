import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getNormalizationStats, matchKey } from './core/normalize';
import { flagFileIssues } from './core/dedupe';
import { searchFiles } from './core/search';
import type { FileKind, LibraryFile } from './core/types';
import { subjectChoices } from './library/classify';
import { normalizeCatalog, type Catalog } from './library/catalog';
import { createCatalogStore } from './library/catalogMutations';
import { getCatalogCoercionStats } from './library/catalog';
import { loadCatalogDetailed, saveCatalogDetailed } from './library/catalogStorage';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }),
    removeItem: vi.fn(async () => undefined),
    getAllKeys: vi.fn(async () => []),
    multiGet: vi.fn(async () => []),
    multiSet: vi.fn(async () => undefined),
    multiRemove: vi.fn(async () => undefined),
  },
}));

const SUBJECTS = ['ریاضی', 'فیزیک', 'شیمی', 'ادبیات', 'تاریخ', 'انگلیسی'];
const KINDS: FileKind[] = ['جزوه', 'نمونه\u200Cسوال', 'کاربرگ', 'تکلیف', 'سایر'];
const QUERIES = [
  'فصل ۳',
  'درس ۵',
  'ریاضی',
  'نمونه سوال',
  'فیزیک',
  'تکلیف',
  'جزوه',
  'شیمی',
  'ادبیات',
  'فصل ۱۲',
  'ریاضی فصل ۲',
  'تاریخ',
  'انگلیسی',
  'کاربرگ',
  'درس ۸',
];

function buildFiles(count: number): LibraryFile[] {
  const files: LibraryFile[] = [];
  for (let i = 0; i < count; i += 1) {
    const subject = SUBJECTS[i % SUBJECTS.length] ?? 'ریاضی';
    const kind = KINDS[i % KINDS.length] ?? 'سایر';
    const name = `جزوه ${subject} فصل ${(i % 20) + 1} درس ${(i % 12) + 1} - ${i}.pdf`;
    files.push({
      id: i + 1,
      name,
      originalName: name,
      storedName: `${i + 1}-file.pdf`,
      subject,
      chapter: (i % 20) + 1,
      lesson: (i % 12) + 1,
      kind,
      size: 100_000 + i * 97,
      hash: `h${(i % (count / 2)).toString(16).padStart(8, '0')}`,
      available: true,
      note: `یادداشت شماره ${i}`,
      tags: [`تگ-${i % 7}`, 'مرور'],
      importedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    });
  }
  return files;
}

function countStyleObjects(): number {
  const cwd = (globalThis as { process?: { cwd(): string } }).process?.cwd() ?? '';
  const root = join(cwd, 'src');
  let total = 0;
  const paths = [join(root, 'App.tsx'), ...readdirSync(join(root, 'ui')).filter((f) => f.endsWith('.tsx')).map((f) => join(root, 'ui', f))];
  for (const path of paths) {
    const source = readFileSync(path, 'utf8');
    const idx = source.indexOf('function createStyles(theme: ThemeTokens)');
    if (idx < 0) continue;
    const rest = source.slice(idx);
    const createStart = rest.indexOf('StyleSheet.create({');
    if (createStart < 0) continue;
    const body = rest.slice(createStart + 'StyleSheet.create('.length);
    const open = body.indexOf('{');
    let depth = 0;
    let end = open;
    for (; end < body.length; end += 1) {
      if (body[end] === '{') depth += 1;
      else if (body[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    total += (body.slice(open, end + 1).match(/^    [A-Za-z_][A-Za-z0-9_]*:/gm) ?? []).length;
  }
  return total;
}

describe('runtime cost workloads', () => {
  const files = buildFiles(400);
  const catalog: Catalog = normalizeCatalog({ files: [...files], nextId: files.length + 1 });

  it('measures catalog commit, search, duplicate-detection, and save work', async () => {
    const norm0 = getNormalizationStats().passes;
    const coerce0 = getCatalogCoercionStats().passes;

    const store = createCatalogStore({
      initialCatalog: { files: [], nextId: 1 },
      save: async () => undefined,
    });
    store.replace(catalog, { persist: false });
    const coerce1 = getCatalogCoercionStats().passes;
    const norm1 = getNormalizationStats().passes;

    const t0 = performance.now();
    for (let round = 0; round < 20; round += 1) {
      store.updateFile(1, (file) => ({ ...file, note: `note-${round}` }));
    }
    const catalogMs = performance.now() - t0;
    const coerce2 = getCatalogCoercionStats().passes;
    const norm2 = getNormalizationStats().passes;

    const t1 = performance.now();
    let searchMatches = 0;
    for (let round = 0; round < 20; round += 1) {
      for (const query of QUERIES) {
        searchMatches += searchFiles(store.getSnapshot().files, query).length;
      }
    }
    const searchMs = performance.now() - t1;
    const norm3 = getNormalizationStats().passes;

    const t2 = performance.now();
    for (let round = 0; round < 10; round += 1) {
      expect(flagFileIssues(store.getSnapshot().files).size).toBeGreaterThan(0);
      expect(subjectChoices(store.getSnapshot().files).length).toBeGreaterThan(0);
    }
    const dedupeMs = performance.now() - t2;
    const norm4 = getNormalizationStats().passes;

    const tSave = performance.now();
    await loadCatalogDetailed();
    for (let round = 0; round < 10; round += 1) {
      const result = await saveCatalogDetailed(store.getSnapshot());
      expect(result.ok).toBe(true);
    }
    const saveMs = performance.now() - tSave;

    const styleObjects = countStyleObjects();
    console.log(
      `[perf] catalogMs=${catalogMs.toFixed(1)} catalogCoerce=${coerce2 - coerce1} ` +
        `catalogNorm=${norm2 - norm1} searchMs=${searchMs.toFixed(1)} searchNorm=${norm3 - norm2} ` +
        `dedupeMs=${dedupeMs.toFixed(1)} dedupeNorm=${norm4 - norm3} saveMs=${saveMs.toFixed(1)} ` +
        `bootCoerce=${coerce1 - coerce0} bootNorm=${norm1 - norm0} styleObjects=${styleObjects}`,
    );
    expect(searchMatches).toBeGreaterThan(0);
    expect(matchKey('ریاضی')).toBe(matchKey('رياضي'));
  });
});
