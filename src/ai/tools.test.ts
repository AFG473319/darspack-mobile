import { describe, expect, it } from 'vitest';
import {
  egressKindForTool,
  isContentEgressTool,
  needsConfirmation,
  needsConfirmationForCall,
  toGeminiDeclarations,
  toOpenAiTools,
  TOOL_DEFS,
  TOOL_MAP,
} from './tools';

describe('needsConfirmation', () => {
  it('never asks for reads, in any tier', () => {
    for (const tier of ['strict', 'auto', 'full'] as const) {
      expect(needsConfirmation(tier, 'read')).toBe(false);
    }
  });

  it('strict asks for everything else', () => {
    for (const cat of ['write', 'destructive', 'outward', 'access'] as const) {
      expect(needsConfirmation('strict', cat)).toBe(true);
    }
  });

  it('auto floors destructive, outward and access', () => {
    expect(needsConfirmation('auto', 'write')).toBe(false);
    expect(needsConfirmation('auto', 'access')).toBe(true);
    expect(needsConfirmation('auto', 'destructive')).toBe(true);
    expect(needsConfirmation('auto', 'outward')).toBe(true);
  });

  it('full never asks', () => {
    for (const cat of ['write', 'destructive', 'outward', 'access'] as const) {
      expect(needsConfirmation('full', cat)).toBe(false);
    }
  });
});

describe('isContentEgressTool', () => {
  it('marks the two file-content reads only', () => {
    expect(isContentEgressTool('read_file_text')).toBe(true);
    expect(isContentEgressTool('read_file_content')).toBe(true);
    expect(isContentEgressTool('search_files')).toBe(false);
    expect(isContentEgressTool('get_file')).toBe(false);
    expect(isContentEgressTool('')).toBe(false);
  });
});

describe('needsConfirmationForCall', () => {
  it('full never asks, including bulk writes and first reads', () => {
    const calls = [
      { name: 'erase_file', args: { id: 1 } },
      { name: 'share_file', args: { id: 1 } },
      { name: 'prepare_sync', args: {} },
      { name: 'bulk_update_files', args: { ids: [1, 2] } },
      { name: 'trash_file', args: { id: 1 } },
      { name: 'update_file', args: { id: 1, subject: null } },
      { name: 'read_file_text', args: { id: 1 } },
    ];
    for (const call of calls) {
      expect(needsConfirmationForCall('full', call, false)).toBe(false);
    }
  });

  it('strict asks by category, for every egress read, and not for unknown tools', () => {
    expect(needsConfirmationForCall('strict', { name: 'update_file', args: { id: 1, subject: 'ریاضی' } }, false)).toBe(true);
    const unlocked = { metadata: true, task: true, content: true };
    for (const name of ['search_files', 'get_file', 'list_subjects', 'get_library_stats', 'list_tasks', 'get_task', 'read_file_text', 'read_file_content']) {
      expect(needsConfirmationForCall('strict', { name, args: {} }, unlocked)).toBe(true);
    }
    expect(needsConfirmationForCall('strict', { name: 'no_such_tool', args: {} }, false)).toBe(false);
  });

  it('auto asks for hard-floor categories', () => {
    expect(needsConfirmationForCall('auto', { name: 'erase_file', args: { id: 1 } }, true)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'share_file', args: { id: 1 } }, true)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'prepare_backup_restore', args: {} }, true)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'prepare_sync', args: {} }, true)).toBe(true);
  });

  it('auto asks for bulk and trash writes with any ids', () => {
    expect(needsConfirmationForCall('auto', { name: 'bulk_update_files', args: { ids: [1, 2] } }, true)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'bulk_update_files', args: { ids: [] } }, true)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'bulk_update_files' }, true)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'trash_file', args: { id: 1 } }, true)).toBe(true);
  });

  it('auto asks when update_file clears a field or empties tags', () => {
    for (const field of ['subject', 'chapter', 'lesson', 'note', 'schoolYear'] as const) {
      expect(needsConfirmationForCall('auto', { name: 'update_file', args: { id: 1, [field]: null } }, true)).toBe(true);
    }
    expect(needsConfirmationForCall('auto', { name: 'update_file', args: { id: 1, tags: [] } }, true)).toBe(true);
  });

  it('auto does not ask for pure single-field or metadata-less writes', () => {
    expect(needsConfirmationForCall('auto', { name: 'update_file', args: { id: 1, subject: 'ریاضی' } }, true)).toBe(false);
    expect(needsConfirmationForCall('auto', { name: 'update_file', args: { id: 1, tags: ['مهم'] } }, true)).toBe(false);
    expect(needsConfirmationForCall('auto', { name: 'update_file', args: { id: 1 } }, true)).toBe(false);
    expect(needsConfirmationForCall('auto', { name: 'update_file' }, true)).toBe(false);
    expect(needsConfirmationForCall('auto', { name: 'restore_file', args: { id: 1 } }, true)).toBe(false);
    expect(needsConfirmationForCall('auto', { name: 'create_task', args: { title: 'کار' } }, true)).toBe(false);
  });

  it('auto asks only for the first content egress', () => {
    expect(needsConfirmationForCall('auto', { name: 'read_file_text', args: { id: 1 } }, false)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'read_file_text', args: { id: 1 } }, true)).toBe(false);
    expect(needsConfirmationForCall('auto', { name: 'read_file_content', args: { id: 1 } }, false)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'read_file_content', args: { id: 1 } }, true)).toBe(false);
  });

  it('auto asks for the first egress read of each kind only', () => {
    expect(needsConfirmationForCall('auto', { name: 'no_such_tool', args: {} }, false)).toBe(false);
    const none = { metadata: false, task: false, content: false };
    expect(needsConfirmationForCall('auto', { name: 'search_files', args: {} }, none)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'get_file', args: { id: 1 } }, none)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'list_tasks', args: {} }, none)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'get_task', args: { id: 1 } }, none)).toBe(true);
    const metadataDone = { metadata: true, task: false, content: false };
    expect(needsConfirmationForCall('auto', { name: 'search_files', args: {} }, metadataDone)).toBe(false);
    expect(needsConfirmationForCall('auto', { name: 'list_tasks', args: {} }, metadataDone)).toBe(true);
    expect(needsConfirmationForCall('auto', { name: 'read_file_text', args: { id: 1 } }, metadataDone)).toBe(true);
    // The legacy boolean form unlocks content only.
    expect(needsConfirmationForCall('auto', { name: 'search_files', args: {} }, true)).toBe(true);
  });

  it('maps egress tools to their kinds', () => {
    expect(egressKindForTool('read_file_text')).toBe('content');
    expect(egressKindForTool('read_file_content')).toBe('content');
    expect(egressKindForTool('list_tasks')).toBe('task');
    expect(egressKindForTool('get_task')).toBe('task');
    expect(egressKindForTool('search_files')).toBe('metadata');
    expect(egressKindForTool('get_library_stats')).toBe('metadata');
    expect(egressKindForTool('update_file')).toBeNull();
    expect(egressKindForTool('no_such_tool')).toBeNull();
  });
});

describe('tool definitions', () => {
  it('covers the library surface with unique names', () => {
    const names = TOOL_DEFS.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    for (const expected of [
      'search_files',
      'read_file_text',
      'update_file',
      'bulk_update_files',
      'trash_file',
      'erase_file',
      'read_file_text',
      'save_file_to_downloads',
      'list_tasks',
      'create_task',
      'update_task',
      'set_task_done',
      'delete_task',
      'prepare_sync',
      'execute_sync',
      'export_backup',
      'move_library',
    ]) {
      expect(TOOL_MAP.has(expected)).toBe(true);
    }
  });

  it('every def has a Persian label and a category', () => {
    for (const def of TOOL_DEFS) {
      expect(def.labelFa.length).toBeGreaterThan(0);
      expect(['read', 'write', 'destructive', 'outward', 'access']).toContain(def.category);
    }
  });
});

describe('provider wire shapes', () => {
  it('OpenAI shape nests under function with parameters intact', () => {
    const tools = toOpenAiTools(TOOL_DEFS.slice(0, 1)) as Array<Record<string, any>>;
    expect(tools[0].type).toBe('function');
    expect(tools[0].function.name).toBe('search_files');
    expect(tools[0].function.parameters.type).toBe('object');
  });

  it('Gemini shape drops additionalProperties and unwraps nullable types', () => {
    const gemini = toGeminiDeclarations(TOOL_DEFS) as Array<Record<string, any>>;
    const update = gemini.find((d) => d.name === 'update_file') as Record<string, any>;
    expect(update).toBeTruthy();
    expect(JSON.stringify(update)).not.toContain('additionalProperties');
    expect(JSON.stringify(update)).not.toContain('"null"');
    expect(update.parameters.properties.subject.type).toBe('string');
    expect(update.parameters.properties.chapter.type).toBe('integer');
  });
});
