/**
 * Duplicate / version-conflict flagging (تشخیص تکراری و تضاد).
 *
 * Flag only — nothing here deletes or overwrites; the UI shows the flags
 * and the user decides. Two rules, mirroring the desktop dedup module:
 *
 *   R1 exact duplicate   : same SHA-256 (محتوای یکسان)
 *   R2 version conflict  : same normalized name, different SHA-256
 *                          (نسخه‌های متفاوت با نام یکسان)
 *
 * Files without a hash cannot take part in either rule: equal size alone
 * is never treated as proof of equal (or different) content.
 */
import { matchKey } from './normalize';
import type { LibraryFile } from './types';

export type FileIssueKind = 'duplicate' | 'conflict';

export interface FileIssue {
  kind: FileIssueKind;
  /** Ids of the other files this one is grouped with. */
  otherIds: number[];
  /** Display names of those other files, same order as otherIds. */
  otherNames: string[];
}

function othersOf(group: LibraryFile[], self: LibraryFile): { ids: number[]; names: string[] } {
  const others = group.filter((f) => f.id !== self.id);
  return {
    ids: others.map((f) => f.id),
    names: others.map((f) => f.name),
  };
}

/**
 * Flag duplicates and version conflicts among `files` (callers pass the
 * active, non-trashed files). Returns one issue per flagged file id; a
 * file that is both an exact duplicate and a name conflict is reported
 * as a duplicate.
 */
export function flagFileIssues(files: readonly LibraryFile[]): Map<number, FileIssue> {
  const issues = new Map<number, FileIssue>();

  // R1 — same content hash.
  const byHash = new Map<string, LibraryFile[]>();
  for (const file of files) {
    const hash = file.hash;
    if (!hash) continue;
    const group = byHash.get(hash);
    if (group) group.push(file);
    else byHash.set(hash, [file]);
  }
  for (const group of byHash.values()) {
    if (group.length < 2) continue;
    for (const file of group) {
      const { ids, names } = othersOf(group, file);
      issues.set(file.id, { kind: 'duplicate', otherIds: ids, otherNames: names });
    }
  }

  // R2 — same normalized original name, more than one distinct hash.
  // (The immutable imported name keys this, like desktop name_norm, so
  // renaming the display name never changes the grouping.)
  const byName = new Map<string, LibraryFile[]>();
  for (const file of files) {
    const key = matchKey(file.originalName ?? file.name);
    if (!key) continue;
    const group = byName.get(key);
    if (group) group.push(file);
    else byName.set(key, [file]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const distinctHashes = new Set(
      group.map((f) => f.hash).filter((h): h is string => Boolean(h)),
    );
    if (distinctHashes.size < 2) continue;
    for (const file of group) {
      if (!file.hash) continue; // unhashed twin: content unproven either way
      if (issues.has(file.id)) continue; // R1 label wins
      const { ids, names } = othersOf(group, file);
      issues.set(file.id, { kind: 'conflict', otherIds: ids, otherNames: names });
    }
  }

  return issues;
}
