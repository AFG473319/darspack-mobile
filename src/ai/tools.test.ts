import { describe, expect, it } from 'vitest';
import { needsConfirmation, toGeminiDeclarations, toOpenAiTools, TOOL_DEFS, TOOL_MAP } from './tools';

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

  it('auto only floors destructive and outward', () => {
    expect(needsConfirmation('auto', 'write')).toBe(false);
    expect(needsConfirmation('auto', 'access')).toBe(false);
    expect(needsConfirmation('auto', 'destructive')).toBe(true);
    expect(needsConfirmation('auto', 'outward')).toBe(true);
  });

  it('full never asks', () => {
    for (const cat of ['write', 'destructive', 'outward', 'access'] as const) {
      expect(needsConfirmation('full', cat)).toBe(false);
    }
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
