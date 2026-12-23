import { beforeEach, describe, expect, it, vi } from 'vitest';

const filesMock = vi.hoisted(() => ({
  extractTextDeep: vi.fn(),
  recordExists: vi.fn(),
  storedFileFor: vi.fn(),
  clampReadChars: vi.fn((maxChars: number | undefined) => {
    if (typeof maxChars !== 'number' || !Number.isFinite(maxChars)) return 16000;
    return Math.max(1000, Math.min(32000, Math.trunc(maxChars)));
  }),
}));

vi.mock('../library/files', () => ({
  extractTextDeep: filesMock.extractTextDeep,
  recordExists: filesMock.recordExists,
  storedFileFor: filesMock.storedFileFor,
  clampReadChars: filesMock.clampReadChars,
  IMPORT_CANCELLED: 'darspack.importcancelled',
}));

import type { LibraryFile } from '../core/types';
import type { BulkApplyValues, ClassifyValues } from '../library/classify';
import type { CancelToken, PickedSource } from '../library/files';
import type { PlannerTask, TaskValues } from '../planner/tasks';
import { bytesToBase64 } from './base64';
import {
  assertNotAborted,
  createLibraryToolExecutor,
  createToolAbortError,
  decodeBase64Head,
  decodedBase64ByteLength,
  describeToolAction,
  validateDirectFilePart,
} from './libraryTools';
import type { ToolCall } from './types';

const sampleFile: LibraryFile = {
  id: 1,
  name: 'a.pdf',
  originalName: 'a.pdf',
  storedName: '1-a.pdf',
  subject: 'ریاضی',
  chapter: 2,
  lesson: 1,
  kind: 'جزوه',
  size: 10,
  available: true,
  tags: ['تابع'],
};

const sampleTask: PlannerTask = {
  id: 1,
  title: 'کار',
  note: '',
  dueDate: null,
  plannedAt: null,
  done: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const fakeStored = { uri: 'file:///library/1-a.pdf' };

function makeCtx() {
  return {
    getFiles: vi.fn(() => [sampleFile]),
    findFile: vi.fn((id: number) => (id === 1 ? sampleFile : undefined)),
    updateFileMetadata: vi.fn((_id: number, _draft: ClassifyValues) => sampleFile),
    bulkUpdate: vi.fn((_ids: readonly number[], _values: BulkApplyValues) => 1),
    trashFile: vi.fn<(id: number, signal?: AbortSignal) => Promise<void>>(async () => undefined),
    restoreFile: vi.fn(async (_id: number, _signal?: AbortSignal) => undefined),
    eraseFile: vi.fn(async (_id: number, _signal?: AbortSignal) => undefined),
    eraseAllTrash: vi.fn(async (_signal?: AbortSignal) => 0),
    importSources: vi.fn(
      async (_sources: readonly PickedSource[], _signal?: AbortSignal) =>
        [] as LibraryFile[],
    ),
    openFile: vi.fn(async (_file: LibraryFile, _signal?: AbortSignal) => undefined),
    shareFile: vi.fn(async (_file: LibraryFile, _signal?: AbortSignal) => undefined),
    saveToDownloads: vi.fn(async (_file: LibraryFile, _signal?: AbortSignal) => undefined),
    setDetectFromContent: vi.fn((_enabled: boolean) => undefined),
    setTheme: vi.fn(
      (_patch: { family?: string; dark?: boolean; followSystem?: boolean }) => undefined,
    ),
    exportBackup: vi.fn(async (_signal?: AbortSignal) => ({
      fileName: 'backup.zip',
      included: 1,
      missing: 0,
    })),
    prepareBackupRestore: vi.fn(async (_signal?: AbortSignal) => ({ backupId: 'b1' })),
    executeBackupRestore: vi.fn(async (_backupId: string, _signal?: AbortSignal) => ({
      restored: 1,
    })),
    describeBackupRestore: vi.fn((_backupId: string) => null),
    prepareSync: vi.fn(async (_address?: string, _signal?: AbortSignal) => ({ planId: 'p1' })),
    executeSync: vi.fn(async (_planId: string, _signal?: AbortSignal) => ({ downloaded: 0 })),
    describeSyncPlan: vi.fn((_planId: string) => null),
    moveLibrary: vi.fn(async (_destination: 'picked' | 'internal', _signal?: AbortSignal) => ({
      location: 'internal',
    })),
    readStoredFilePart: vi.fn(async (_file: LibraryFile, _signal?: AbortSignal) => ({
      name: 'a.pdf',
      mimeType: 'application/pdf',
      dataBase64: 'QUJD',
    })),
    getTaskStore: vi.fn(() => ({ tasks: [sampleTask], nextId: 2 })),
    todayKey: vi.fn(() => '2026-01-01'),
    createTaskRecord: vi.fn(
      (values: TaskValues): PlannerTask => ({ ...sampleTask, ...values, id: 9 }),
    ),
    updateTaskRecord: vi.fn(
      (id: number, values: TaskValues): PlannerTask => ({ ...sampleTask, ...values, id }),
    ),
    setTaskDoneRecord: vi.fn(
      (id: number, done: boolean): PlannerTask => ({ ...sampleTask, id, done }),
    ),
    deleteTaskRecord: vi.fn((_id: number) => undefined),
  };
}

function call(name: string, args: Record<string, unknown> = {}): ToolCall {
  return { id: 'c1', name, args };
}

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    return e as Error;
  }
  throw new Error('expected the promise to reject');
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  filesMock.extractTextDeep.mockReset();
  filesMock.recordExists.mockReset();
  filesMock.storedFileFor.mockReset();
  filesMock.recordExists.mockReturnValue(true);
  filesMock.storedFileFor.mockReturnValue(fakeStored);
  filesMock.extractTextDeep.mockResolvedValue({ text: 'متن فایل', truncated: false });
});

describe('abort helpers', () => {
  it('createToolAbortError is AbortError-shaped for the agent loop', () => {
    const error = createToolAbortError();
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AbortError');
  });

  it('assertNotAborted only throws once the signal fired', () => {
    const controller = new AbortController();
    expect(() => assertNotAborted()).not.toThrow();
    expect(() => assertNotAborted(controller.signal)).not.toThrow();
    controller.abort();
    expect(() => assertNotAborted(controller.signal)).toThrow('cancelled by user');
    try {
      assertNotAborted(controller.signal);
    } catch (e) {
      expect((e as Error).name).toBe('AbortError');
    }
  });
});

describe('createLibraryToolExecutor cancellation', () => {
  it('refuses to start any tool after abort, without touching the context', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    const controller = new AbortController();
    controller.abort();

    const error = await rejectionOf(execute(call('trash_file', { id: 1 }), controller.signal));
    expect(error.name).toBe('AbortError');
    expect(ctx.trashFile).not.toHaveBeenCalled();

    const themeError = await rejectionOf(
      execute(call('set_theme', { dark: true }), controller.signal),
    );
    expect(themeError.name).toBe('AbortError');
    expect(ctx.setTheme).not.toHaveBeenCalled();
  });

  it('abort takes precedence over unknown-tool errors', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    const controller = new AbortController();
    controller.abort();
    const error = await rejectionOf(execute(call('nope'), controller.signal));
    expect(error.name).toBe('AbortError');
  });

  it('forwards the run signal to async context methods', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    const controller = new AbortController();

    await execute(call('trash_file', { id: 1 }), controller.signal);
    expect(ctx.trashFile).toHaveBeenCalledWith(1, controller.signal);

    await execute(call('execute_sync', { planId: 'p1' }), controller.signal);
    expect(ctx.executeSync).toHaveBeenCalledWith('p1', controller.signal);

    await execute(call('erase_trash'), controller.signal);
    expect(ctx.eraseAllTrash).toHaveBeenCalledWith(controller.signal);
  });

  it('still works when no signal is passed', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    const result = await execute(call('trash_file', { id: 1 }));
    expect(result).toEqual({ trashed: 1 });
    expect(ctx.trashFile).toHaveBeenCalledWith(1, undefined);
  });

  it('rejects with AbortError while a signal-honoring tool is running', async () => {
    const ctx = makeCtx();
    const controller = new AbortController();
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    ctx.trashFile.mockImplementationOnce(
      (_id: number, signal?: AbortSignal) =>
        new Promise<void>((_resolve, reject) => {
          markStarted();
          signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );
    const execute = createLibraryToolExecutor(ctx);
    const pending = execute(call('trash_file', { id: 1 }), controller.signal);
    await started;
    controller.abort();
    const error = await rejectionOf(pending);
    expect(error.name).toBe('AbortError');
    expect(ctx.trashFile).toHaveBeenCalledTimes(1);
  });

  it('waits for a signal-ignoring tool to settle before reporting the cancellation', async () => {
    const ctx = makeCtx();
    const controller = new AbortController();
    const gate = deferred<void>();
    ctx.trashFile.mockImplementationOnce(() => gate.promise);
    const execute = createLibraryToolExecutor(ctx);
    const pending = execute(call('trash_file', { id: 1 }), controller.signal);
    controller.abort();
    // The executor (and the run lock with it) stays with the operation
    // until it settles; only then is the cancellation reported.
    const raced = await Promise.race([
      pending.then(
        () => 'settled',
        () => 'settled',
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 0)),
    ]);
    expect(raced).toBe('pending');
    gate.resolve(undefined);
    const error = await rejectionOf(pending);
    expect(error.name).toBe('AbortError');
  });

  it('does not report success when the context finishes after abort', async () => {
    const ctx = makeCtx();
    const controller = new AbortController();
    ctx.trashFile.mockImplementationOnce(async () => {
      controller.abort();
    });
    const execute = createLibraryToolExecutor(ctx);
    const error = await rejectionOf(execute(call('trash_file', { id: 1 }), controller.signal));
    expect(error.name).toBe('AbortError');
  });

  it('read_file_content forwards the signal and returns the transient part', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    const controller = new AbortController();
    const result = (await execute(call('read_file_content', { id: 1 }), controller.signal)) as {
      filePart: { fileId: number; dataBase64: string };
      sentToModel: boolean;
    };
    expect(ctx.readStoredFilePart).toHaveBeenCalledWith(sampleFile, controller.signal);
    expect(result.filePart).toEqual({
      fileId: 1,
      name: 'a.pdf',
      mimeType: 'application/pdf',
      dataBase64: 'QUJD',
    });
    expect(result.sentToModel).toBe(true);
  });

  it('read_file_text links the extraction token to the signal', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    const result = await execute(call('read_file_text', { id: 1 }));
    expect(result).toEqual({ id: 1, name: 'a.pdf', text: 'متن فایل', truncated: false });
    expect(filesMock.storedFileFor).toHaveBeenCalledWith(sampleFile);
    expect(filesMock.extractTextDeep.mock.calls[0]?.[0]).toBe(fakeStored);
    expect(filesMock.extractTextDeep.mock.calls[0]?.[1]).toBe('a.pdf');
  });

  it('aborting during text extraction cancels the token and rejects once the read settles', async () => {
    const ctx = makeCtx();
    let seenToken: CancelToken | undefined;
    filesMock.extractTextDeep.mockImplementationOnce(
      (_file: unknown, _name: unknown, _maxChars: unknown, token?: CancelToken) =>
        new Promise((_resolve, reject) => {
          seenToken = token;
          const timer = setInterval(() => {
            if (token?.cancelled) {
              clearInterval(timer);
              reject(new Error('darspack.importcancelled'));
            }
          }, 1);
        }),
    );
    const execute = createLibraryToolExecutor(ctx);
    const controller = new AbortController();
    const pending = execute(call('read_file_text', { id: 1 }), controller.signal);
    controller.abort();
    const error = await rejectionOf(pending);
    expect(error.name).toBe('AbortError');
    expect(seenToken?.cancelled).toBe(true);
  });

  it('clamps the read_file_text budget and slices an over-long extraction', async () => {
    const ctx = makeCtx();
    filesMock.extractTextDeep.mockResolvedValueOnce({
      text: 'x'.repeat(5000),
      truncated: false,
    });
    const execute = createLibraryToolExecutor(ctx);
    const result = (await execute(call('read_file_text', { id: 1, maxChars: 1_000_000_000 }))) as {
      text: string;
      truncated: boolean;
    };
    expect(filesMock.extractTextDeep.mock.calls[0]?.[2]).toBe(32000);
    expect(result.text).toHaveLength(5000);
    expect(result.truncated).toBe(false);
  });

  it('slices extraction text past the requested budget locally', async () => {
    const ctx = makeCtx();
    filesMock.extractTextDeep.mockResolvedValueOnce({
      text: 'y'.repeat(5000),
      truncated: false,
    });
    const execute = createLibraryToolExecutor(ctx);
    const result = (await execute(call('read_file_text', { id: 1, maxChars: 2000 }))) as {
      text: string;
      truncated: boolean;
    };
    expect(filesMock.extractTextDeep.mock.calls[0]?.[2]).toBe(2000);
    expect(result.text).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });

  it('search still answers without a signal', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    const result = (await execute(call('search_files', { query: 'a' }))) as {
      count: number;
      files: Array<{ id: number }>;
    };
    expect(result.count).toBe(1);
    expect(result.files[0]?.id).toBe(1);
  });
});

describe('direct file parts', () => {
  it('measures decoded size and head bytes from the data itself', () => {
    expect(decodedBase64ByteLength('QUJD')).toBe(3);
    expect(decodedBase64ByteLength('QUI=')).toBe(2);
    expect(decodedBase64ByteLength('QQ==')).toBe(1);
    expect(decodedBase64ByteLength('A')).toBeNull();
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const head = decodeBase64Head(bytesToBase64(svgBytes), 1024);
    expect(head).not.toBeNull();
    expect(new TextDecoder().decode(head ?? new Uint8Array())).toBe('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  });

  it('refuses SVG by mime, by name, and by sniffed head bytes', () => {
    const svgData = bytesToBase64(new TextEncoder().encode('<svg viewBox="0 0 1 1"></svg>'));
    expect(() =>
      validateDirectFilePart({ name: 'x.svg', mimeType: 'image/svg+xml', dataBase64: svgData }),
    ).toThrow(/SVG/);
    expect(() =>
      validateDirectFilePart({ name: 'x.png', mimeType: 'image/png', dataBase64: svgData }),
    ).toThrow(/SVG/);
    expect(() =>
      validateDirectFilePart({ name: 'x.png', mimeType: 'image/png', dataBase64: 'QUJD' }),
    ).not.toThrow();
  });

  it('refuses unsupported types and malformed base64', () => {
    expect(() =>
      validateDirectFilePart({ name: 'x.txt', mimeType: 'text/plain', dataBase64: 'QUJD' }),
    ).toThrow(/cannot be sent directly/);
    expect(() =>
      validateDirectFilePart({ name: 'x.pdf', mimeType: 'application/pdf', dataBase64: 'A' }),
    ).toThrow(/could not be read/);
  });

  it('read_file_content refuses an SVG part from the context', async () => {
    const ctx = makeCtx();
    ctx.readStoredFilePart.mockResolvedValueOnce({
      name: 'x.png',
      mimeType: 'image/png',
      dataBase64: bytesToBase64(new TextEncoder().encode('<svg></svg>')),
    });
    const execute = createLibraryToolExecutor(ctx);
    const error = await rejectionOf(execute(call('read_file_content', { id: 1 })));
    expect(error.message).toContain('SVG');
  });
});

describe('model-written fields', () => {
  it('caps and cleans update_file fields before they reach the catalog', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    await execute(
      call('update_file', {
        id: 1,
        name: `${'a'.repeat(250)}\u202E`,
        subject: 'ریاضی\u202E\u200F',
        tags: Array.from({ length: 60 }, (_v, i) => `برچسب${i}`),
      }),
    );
    const draft = ctx.updateFileMetadata.mock.calls[0]?.[1] as ClassifyValues;
    expect(Array.from(draft.name).length).toBeLessThanOrEqual(200);
    expect(draft.name).not.toContain('\u202E');
    expect(draft.subject).toBe('ریاضی');
    expect(draft.tags.length).toBeLessThanOrEqual(50);
  });

  it('cleans task titles and notes while keeping note line breaks', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    await execute(
      call('create_task', {
        title: `${'ک'.repeat(250)}\u2066`,
        note: 'خط اول\u202E\nخط دوم',
      }),
    );
    const values = ctx.createTaskRecord.mock.calls[0]?.[0] as TaskValues;
    expect(Array.from(values.title).length).toBeLessThanOrEqual(200);
    expect(values.title).not.toContain('\u2066');
    expect(values.note).toContain('\n');
    expect(values.note).not.toContain('\u202E');
  });

  it('accepts an empty note string to clear a task or file note', async () => {
    const ctx = makeCtx();
    const execute = createLibraryToolExecutor(ctx);
    await expect(execute(call('update_task', { id: 1, note: '' }))).resolves.toMatchObject({ ok: true });
    expect((ctx.updateTaskRecord.mock.calls[0]?.[1] as TaskValues).note).toBe('');
    await expect(execute(call('update_file', { id: 1, note: '' }))).resolves.toMatchObject({ ok: true });
    expect((ctx.updateFileMetadata.mock.calls[0]?.[1] as ClassifyValues).note).toBe('');
  });
});

describe('confirmation lines', () => {
  it('samples up to ten names with a remainder for bulk updates', () => {
    const ctx = makeCtx();
    const files: LibraryFile[] = Array.from({ length: 12 }, (_v, i) => ({
      ...sampleFile,
      id: i + 1,
      name: `file-${i + 1}.pdf`,
    }));
    ctx.findFile.mockImplementation((id: number) => files.find((f) => f.id === id));
    const lines = describeToolAction(ctx, {
      id: 'c1',
      name: 'bulk_update_files',
      args: { ids: files.map((f) => f.id), subject: 'علوم' },
    });
    expect(lines).not.toBeNull();
    expect(lines!.join('\n')).toContain('file-10.pdf');
    expect(lines!.join('\n')).not.toContain('file-11.pdf');
    expect(lines!.join('\n')).toContain('و 2 فایل دیگر');
  });

  it('describes egress reads as sends to the model', () => {
    const ctx = makeCtx();
    const search = describeToolAction(ctx, {
      id: 'c1',
      name: 'search_files',
      args: { query: 'ریاضی' },
    });
    expect(search!.join('\n')).toContain('برای مدل ارسال می‌شود');
    const content = describeToolAction(ctx, {
      id: 'c2',
      name: 'read_file_content',
      args: { id: 1 },
    });
    expect(content!.join('\n')).toContain('خود فایل برای مدل ارسال می‌شود');
    expect(content!.join('\n')).toContain('10 بایت');
  });
});
