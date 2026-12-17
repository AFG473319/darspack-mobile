import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The plugin is plain CommonJS loaded during native project
// generation, outside the TypeScript bundle. Its manifest
// transform is exported from the same module, so the test loads
// it with a Node require and exercises the transform directly
// on manifest objects.

interface ApplicationElement {
  $: Record<string, string>;
}

interface ManifestShape {
  manifest?: {
    application?: ApplicationElement[];
  };
}

type CleartextPlugin = ((config: unknown) => unknown) & {
  applyCleartextTraffic(modResults: ManifestShape): ApplicationElement;
};

function loadPlugin(): CleartextPlugin {
  const cwd = (globalThis as { process?: { cwd(): string } }).process?.cwd() ?? '';
  const requireCjs = createRequire(join(cwd, 'package.json'));
  return requireCjs(join(cwd, 'plugins', 'withCleartextTraffic.js')) as CleartextPlugin;
}

const plugin = loadPlugin();

function manifestWith(attrs: Record<string, string>): { modResults: ManifestShape; application: ApplicationElement } {
  const application: ApplicationElement = { $: { ...attrs } };
  return { modResults: { manifest: { application: [application] } }, application };
}

describe('withCleartextTraffic manifest transform', () => {
  it('exports a plugin function with the transform attached', () => {
    expect(typeof plugin).toBe('function');
    expect(typeof plugin.applyCleartextTraffic).toBe('function');
  });

  it('enables cleartext traffic on the application element', () => {
    const { modResults, application } = manifestWith({});
    plugin.applyCleartextTraffic(modResults);
    expect(application.$['android:usesCleartextTraffic']).toBe('true');
  });

  it('overrides a disabled cleartext setting', () => {
    const { modResults, application } = manifestWith({ 'android:usesCleartextTraffic': 'false' });
    plugin.applyCleartextTraffic(modResults);
    expect(application.$['android:usesCleartextTraffic']).toBe('true');
  });

  it('removes any network security config override', () => {
    const { modResults, application } = manifestWith({
      'android:networkSecurityConfig': '@xml/network_security_config',
    });
    plugin.applyCleartextTraffic(modResults);
    expect(application.$['android:networkSecurityConfig']).toBeUndefined();
    expect(application.$['android:usesCleartextTraffic']).toBe('true');
  });

  it('leaves unrelated application attributes untouched and adds no config attribute', () => {
    const { modResults, application } = manifestWith({ 'android:allowBackup': 'false' });
    plugin.applyCleartextTraffic(modResults);
    expect(application.$['android:allowBackup']).toBe('false');
    expect(Object.keys(application.$).sort()).toEqual(['android:allowBackup', 'android:usesCleartextTraffic']);
  });

  it('fails when the manifest has no application element', () => {
    expect(() => plugin.applyCleartextTraffic({ manifest: {} })).toThrow(
      'Android manifest has no application element for cleartext traffic',
    );
    expect(() => plugin.applyCleartextTraffic({})).toThrow(
      'Android manifest has no application element for cleartext traffic',
    );
  });
});
