// Minimal Node typings for tests that read repository files or
// load plain scripts (vitest runs in Node; the app bundle never
// includes tests).
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: string): string;
}

declare module 'node:module' {
  export function createRequire(path: string): (id: string) => unknown;
}

declare module 'node:path' {
  export function join(...paths: string[]): string;
}
