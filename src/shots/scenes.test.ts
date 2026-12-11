import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { PALETTES } from '../ui/theme';
import { SHOT_SCENE_IDS } from './sceneIds';

interface ManifestEntry {
  id: string;
  palette: string;
}

function loadManifest(): ManifestEntry[] {
  const cwd = (globalThis as { process?: { cwd(): string } }).process?.cwd() ?? '';
  const text = readFileSync(join(cwd, 'shots', 'manifest.json'), 'utf8');
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) {
    throw new Error('shots/manifest.json must contain an array of entries');
  }
  return parsed as ManifestEntry[];
}

describe('screenshot capture manifest', () => {
  const manifest = loadManifest();

  it('is not empty', () => {
    expect(manifest.length).toBeGreaterThan(0);
  });

  it('only references known scenes', () => {
    const known = new Set<string>(SHOT_SCENE_IDS);
    for (const entry of manifest) {
      expect(known.has(entry.id), `unknown scene id: ${entry.id}`).toBe(true);
    }
  });

  it('captures every scene at least once', () => {
    const captured = new Set(manifest.map((entry) => entry.id));
    for (const id of SHOT_SCENE_IDS) {
      expect(captured.has(id), `scene not in manifest: ${id}`).toBe(true);
    }
  });

  it('only uses known palettes', () => {
    for (const entry of manifest) {
      expect(entry.palette in PALETTES, `unknown palette: ${entry.palette}`).toBe(true);
    }
  });

  it('has no duplicate scene/palette pairs', () => {
    const keys = manifest.map((entry) => `${entry.id}__${entry.palette}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
