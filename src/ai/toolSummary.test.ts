import { describe, expect, it } from 'vitest';
import { summarizeToolResult } from './toolSummary';

describe('summarizeToolResult', () => {
  it('search results become a count headline plus file names, no JSON', () => {
    const summary = summarizeToolResult(
      'search_files',
      JSON.stringify({
        count: 2,
        files: [
          { id: 22, name: '_OceanofPDF.com_The_Colony.pdf', subject: null },
          { id: 23, name: 'جزوه ریاضی.pdf', subject: 'ریاضی' },
        ],
      }),
    );
    expect(summary.isError).toBe(false);
    expect(summary.headline).toContain('۲');
    expect(summary.lines[0]).toBe('_OceanofPDF.com_The_Colony.pdf');
    expect(summary.lines.join(' ')).not.toContain('"id"');
  });

  it('errors map to Persian headlines', () => {
    expect(summarizeToolResult('get_file', JSON.stringify({ error: 'no library file with id 99' })).headline).toBe(
      'این فایل در کتابخانه پیدا نشد',
    );
    expect(summarizeToolResult('erase_file', JSON.stringify({ error: 'denied by the user' })).isError).toBe(true);
  });

  it('read_file_text reports unreadable files plainly', () => {
    const summary = summarizeToolResult('read_file_text', JSON.stringify({ text: '' }));
    expect(summary.headline).toBe('این فایل متن خوانا ندارد');
  });

  it('task results summarize counts and titles', () => {
    const listed = summarizeToolResult(
      'list_tasks',
      JSON.stringify({
        total: 2,
        sections: [{ id: 'today', title: 'امروز', tasks: [{ title: 'مطالعه ریاضی' }, { title: 'خرید کتاب' }] }],
      }),
    );
    expect(listed.headline).toContain('۲');
    expect(listed.lines[0]).toContain('امروز');
    expect(listed.lines).toContain('مطالعه ریاضی');

    const done = summarizeToolResult('set_task_done', JSON.stringify({ task: { title: 'مطالعه ریاضی', done: true } }));
    expect(done.headline).toContain('انجام شد');
  });

  it('cleans and clips display names with bidi or control characters', () => {
    const name = `bad\u202Ename${'x'.repeat(200)}.pdf`;
    const summary = summarizeToolResult(
      'search_files',
      JSON.stringify({ count: 1, files: [{ id: 1, name }] }),
    );
    expect(summary.lines[0]).not.toContain('\u202E');
    expect(Array.from(summary.lines[0] ?? '').length).toBeLessThanOrEqual(121);
    const task = summarizeToolResult(
      'get_task',
      JSON.stringify({ title: 'کار\u200F', note: 'یادداشت\u202E مهم' }),
    );
    expect(task.headline).toBe('کار');
    expect(task.lines.join(' ')).not.toContain('\u202E');
  });

  it('generic results never dump nested objects', () => {
    const summary = summarizeToolResult('something_new', JSON.stringify({ a: 1, nested: { deep: true } }));
    expect(summary.lines.join(' ')).not.toContain('deep');
  });
});
