import { describe, expect, it } from 'vitest';
import { failedSendRestore } from './composerRestore';

describe('failedSendRestore', () => {
  it('restores draft and staged files into a still-empty composer', () => {
    expect(
      failedSendRestore({
        currentDraft: '',
        currentStagedCount: 0,
        sentDraft: 'سلام',
        sentStaged: [{ uri: 'a' }],
      }),
    ).toEqual({ draft: 'سلام', staged: [{ uri: 'a' }] });
  });

  it('never overwrites text typed while the send was in flight', () => {
    expect(
      failedSendRestore({
        currentDraft: 'متن تازه',
        currentStagedCount: 0,
        sentDraft: 'سلام',
        sentStaged: [],
      }).draft,
    ).toBeNull();
  });

  it('never overwrites attachments staged meanwhile', () => {
    expect(
      failedSendRestore({
        currentDraft: '',
        currentStagedCount: 1,
        sentDraft: 'سلام',
        sentStaged: [{ uri: 'a' }],
      }),
    ).toEqual({ draft: 'سلام', staged: null });
  });
});
