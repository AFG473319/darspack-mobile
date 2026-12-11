// Minimal Node typings for the manifest consistency test (vitest runs
// in Node; the app bundle never includes that test).
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: string): string;
}

declare module 'node:path' {
  export function join(...paths: string[]): string;
}
