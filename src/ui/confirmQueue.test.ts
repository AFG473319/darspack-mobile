import { describe, expect, it } from 'vitest';
import { answerHeadPrompt, dropPromptsForChat, enqueuePrompt } from './confirmQueue';
import type { QueuedPrompt } from './confirmQueue';

function entry(chatId: string | null, sink: (value: boolean) => void): QueuedPrompt<boolean> {
  return { chatId, resolve: sink };
}

describe('confirm queue', () => {
  it('settles only the head, promoting the next caller', () => {
    const queue: QueuedPrompt<boolean>[] = [];
    const settled: string[] = [];
    enqueuePrompt(queue, entry('chat-1', (v) => settled.push(`first:${v}`)));
    enqueuePrompt(queue, entry('chat-2', (v) => settled.push(`second:${v}`)));
    expect(answerHeadPrompt(queue, true)).toBe(true);
    expect(settled).toEqual(['first:true']);
    expect(queue).toHaveLength(1);
    expect(answerHeadPrompt(queue, false)).toBe(true);
    expect(settled).toEqual(['first:true', 'second:false']);
    expect(answerHeadPrompt(queue, true)).toBe(false);
  });

  it('dropping a chat settles only its entries, including a queued head', () => {
    const queue: QueuedPrompt<boolean>[] = [];
    const settled: string[] = [];
    enqueuePrompt(queue, entry('chat-1', (v) => settled.push(`a:${v}`)));
    enqueuePrompt(queue, entry('chat-2', (v) => settled.push(`b:${v}`)));
    enqueuePrompt(queue, entry('chat-1', (v) => settled.push(`c:${v}`)));
    expect(dropPromptsForChat(queue, 'chat-1', false)).toBe(2);
    expect(settled).toEqual(['a:false', 'c:false']);
    expect(queue).toHaveLength(1);
    expect(queue[0]?.chatId).toBe('chat-2');
  });

  it('dropping an unknown chat settles nothing', () => {
    const queue: QueuedPrompt<boolean>[] = [entry(null, () => undefined)];
    expect(dropPromptsForChat(queue, 'missing', false)).toBe(0);
    expect(queue).toHaveLength(1);
  });
});
