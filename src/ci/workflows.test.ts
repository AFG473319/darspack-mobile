import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Text-level assertions over the workflow files, in the same
// style as the screenshot manifest test: the workflows are the
// product here, so their security- and cost-relevant properties
// (credential persistence, the single write-capable job, caching,
// triggers) are checked on every regular test run.

function cwd(): string {
  return (globalThis as { process?: { cwd(): string } }).process?.cwd() ?? '';
}

function loadWorkflow(name: string): string {
  return readFileSync(join(cwd(), '.github', 'workflows', name), 'utf8');
}

/** Lines that grant the permission (prose mentions in comments are not grants). */
function writePermissionLines(text: string): number {
  return text.split('\n').filter((line) => line.trim() === 'contents: write').length;
}

/** For each checkout step, whether persist-credentials: false
 * appears within the following lines of that step. */
function checkoutPersistence(text: string): boolean[] {
  const lines = text.split('\n');
  const results: boolean[] = [];
  lines.forEach((line, index) => {
    if (line.includes('actions/checkout@')) {
      const window = lines.slice(index + 1, index + 5).join('\n');
      results.push(window.includes('persist-credentials: false'));
    }
  });
  return results;
}

const ci = loadWorkflow('ci.yml');
const release = loadWorkflow('release.yml');
const screenshots = loadWorkflow('screenshots.yml');
const allWorkflows = [ci, release, screenshots];

describe('workflow credential handling', () => {
  it('never persists checkout credentials', () => {
    for (const text of allWorkflows) {
      const results = checkoutPersistence(text);
      expect(results.length).toBeGreaterThan(0);
      expect(results.every(Boolean)).toBe(true);
    }
  });

  it('confines contents: write to the release publish job', () => {
    expect(writePermissionLines(release)).toBe(1);
    expect(writePermissionLines(ci)).toBe(0);
    expect(writePermissionLines(screenshots)).toBe(0);
    const publishStart = release.indexOf('  publish-release:');
    expect(publishStart).toBeGreaterThan(0);
    expect(writePermissionLines(release.slice(0, publishStart))).toBe(0);
    const publishJob = release.slice(publishStart);
    expect(writePermissionLines(publishJob)).toBe(1);
    const downloadAt = publishJob.indexOf('actions/download-artifact@');
    const publishAt = publishJob.indexOf('softprops/action-gh-release@');
    expect(downloadAt).toBeGreaterThan(0);
    expect(publishAt).toBeGreaterThan(downloadAt);
    expect(publishJob.includes('actions/checkout@')).toBe(false);
  });

  it('installs from the committed lockfile only', () => {
    for (const text of allWorkflows) {
      expect(text.includes('npm install')).toBe(false);
      expect(text.includes('npm ci --no-audit --no-fund')).toBe(true);
    }
  });

  it('runs no unpinned expo-doctor', () => {
    expect(ci.includes('expo-doctor')).toBe(false);
  });
});

describe('workflow triggers, concurrency and caches', () => {
  it('restricts CI push runs to branches and cancels superseded runs', () => {
    expect(ci.includes("    branches:\n      - '**'")).toBe(true);
    expect(ci.includes('group: ci-${{ github.ref }}')).toBe(true);
    expect(ci.includes('cancel-in-progress: true')).toBe(true);
  });

  it('queues one release run per tag without cancelling', () => {
    expect(release.includes('group: release-${{ github.ref }}')).toBe(true);
    expect(release.includes('cancel-in-progress: false')).toBe(true);
  });

  it('caches npm by lockfile and Gradle in every build job', () => {
    for (const text of allWorkflows) {
      expect(text.includes("cache: 'npm'")).toBe(true);
      expect(text.includes('cache-dependency-path: package-lock.json')).toBe(true);
      expect(text.includes('actions/cache@')).toBe(true);
    }
  });

  it('mirrors the dependency audit into the release check', () => {
    expect(release.includes('npm audit --audit-level=high')).toBe(true);
  });

  it('scopes screenshot captures to rendered modules and build inputs', () => {
    expect(screenshots.includes("- 'src/**'")).toBe(false);
    for (const path of ['package.json', 'package-lock.json', 'index.ts', 'tsconfig.json']) {
      expect(screenshots.includes(`- '${path}'`), `missing screenshot trigger path: ${path}`).toBe(true);
    }
    for (const path of ['src/ui/**', 'src/shots/**', 'src/core/**', 'src/planner/**']) {
      expect(screenshots.includes(`- '${path}'`), `missing screenshot trigger path: ${path}`).toBe(true);
    }
  });
});

describe('release verification steps', () => {
  it('fails the release when the signer pin variable is unset', () => {
    expect(release.includes('RELEASE_CERT_SHA256 repository variable is not set')).toBe(true);
    expect(release.includes("if [ -z \"$EXPECTED_CERT\" ]")).toBe(true);
  });

  it('compares the full signer set against the pin', () => {
    expect(release.includes('sort -u')).toBe(true);
    expect(release.includes('signer set mismatch with RELEASE_CERT_SHA256')).toBe(true);
    expect(release.includes('signer set mismatch between APKs')).toBe(true);
  });

  it('removes the decoded release keystore after building', () => {
    expect(release.includes('Remove release keystore')).toBe(true);
    expect(release.includes('if: always()')).toBe(true);
  });

  it('checks versionCode against the previous release tag', () => {
    expect(release.includes('Check versionCode increased since previous release tag')).toBe(true);
    expect(release.includes('"git", "tag", "--merged", "HEAD"')).toBe(true);
  });

  it('asserts manifest and APK metadata in CI and release', () => {
    for (const text of [ci, release]) {
      expect(text.includes('Assert generated Android manifest')).toBe(true);
      expect(text.includes('android:usesCleartextTraffic="true"')).toBe(true);
      expect(text.includes('android:allowBackup="false"')).toBe(true);
      expect(text.includes('android:networkSecurityConfig')).toBe(true);
      expect(text.includes('Assert APK package, version, ABIs and debuggable flag')).toBe(true);
      expect(text.includes('aapt2')).toBe(true);
      expect(text.includes('dump badging')).toBe(true);
      expect(text.includes('application-debuggable')).toBe(true);
    }
  });
});

describe('toolchain pins', () => {
  it('declares the Node engine floor used by the workflows', () => {
    const pkg = JSON.parse(readFileSync(join(cwd(), 'package.json'), 'utf8')) as {
      engines?: { node?: string };
    };
    expect(pkg.engines?.node).toContain('22.13');
    const nvmrc = readFileSync(join(cwd(), '.nvmrc'), 'utf8').trim();
    expect(nvmrc).toBe('22');
  });

  it('keeps update checks for npm and GitHub Actions', () => {
    const dependabot = readFileSync(join(cwd(), '.github', 'dependabot.yml'), 'utf8');
    expect(dependabot.includes('package-ecosystem: "npm"')).toBe(true);
    expect(dependabot.includes('package-ecosystem: "github-actions"')).toBe(true);
  });
});
