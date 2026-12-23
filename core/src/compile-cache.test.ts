// The compile cache's shell side (queue/linux/compile_cache.sh, with_cache.sh), with a stand-in for ccache.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useGitBash } from './testing/cloud-host.ts';

const LINUX = path.join(import.meta.dirname, '..', '..', 'queue', 'linux').replace(/\\/g, '/');
let root: string;
// On Windows `bash` alone can be WSL's, which has no /bin/bash in Docker's own distribution (the nightly run, 12/23).
beforeAll(() => useGitBash());
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-')).replace(/\\/g, '/'); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const bash = (script: string, env: Record<string, string> = {}, ...args: string[]): { code: number | null; out: string } => {
  const r = spawnSync('bash', ['-c', script, 'test', ...args], { encoding: 'utf8', env: { ...process.env, CCACHE_ROOT: `${root}/volume`, BUILD_DIR: `${root}/build`, ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const PROGRAM = (): string => `${root}/volume/bin/ccache-${/^CCACHE_VERSION=(\S+)/m.exec(fs.readFileSync(`${LINUX}/compile_cache.sh`, 'utf8'))![1]}`;
function standIn(body = 'exit 0'): void {
  fs.mkdirSync(`${root}/volume/bin`, { recursive: true });
  fs.writeFileSync(PROGRAM(), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}
const USE = `. '${LINUX}/compile_cache.sh'; use_compile_cache; echo "launcher=$CMAKE_CXX_COMPILER_LAUNCHER"`;

describe('the compile cache', () => {
  it('is off without its volume, when a run asks for that, or when ccache does not run, and the build goes on', () => {
    expect(bash(USE).out).toBe('COMPILE CACHE off\nlauncher=\n');
    standIn();
    expect(bash(USE, { GATE_COMPILE_CACHE: '0' }).out).toBe('COMPILE CACHE off\nlauncher=\n');
    standIn('exit 1');
    expect(bash(USE).out).toMatch(/COMPILE CACHE off: ccache doesn't run here\nlauncher=\n/);
  });

  it('gives CMake the launcher, and writes it once into a build tree made before it', () => {
    standIn();
    fs.mkdirSync(`${root}/build`);
    fs.writeFileSync(`${root}/build/CMakeCache.txt`, 'CMAKE_BUILD_TYPE:STRING=Release\nCMAKE_CXX_COMPILER_LAUNCHER:STRING=/old\n');
    expect(bash(USE).out).toBe(`COMPILE CACHE on\nlauncher=${root}/build/.compile_launcher\n`);
    bash(USE);
    expect(fs.readFileSync(`${root}/build/CMakeCache.txt`, 'utf8')).toBe(
      `CMAKE_BUILD_TYPE:STRING=Release\nCMAKE_CXX_COMPILER_LAUNCHER:STRING=${root}/build/.compile_launcher\nCMAKE_C_COMPILER_LAUNCHER:STRING=${root}/build/.compile_launcher\n`);
  });

  it('keeps each entry under the comment CMake wrote over it, and takes out a comment left with none, which CMake refuses (12/22)', () => {
    standIn();
    fs.mkdirSync(`${root}/build`);
    const file = `${root}/build/CMakeCache.txt`;
    const tree = (c: string): string => `# This is the CMakeCache file.\n\n//Build type\nCMAKE_BUILD_TYPE:STRING=Release\n\n//No help, variable specified on the command line.\n${c}//Two lines\n// of help\nLAST:BOOL=ON\n`;
    const written = `CMAKE_C_COMPILER_LAUNCHER:STRING=${root}/build/.compile_launcher\nCMAKE_CXX_COMPILER_LAUNCHER:STRING=${root}/build/.compile_launcher\n\n`;
    fs.writeFileSync(file, tree(written));
    bash(USE);
    expect(fs.readFileSync(file, 'utf8')).toBe(tree(written));
    fs.writeFileSync(file, tree('\n'));
    bash(USE);
    expect(fs.readFileSync(file, 'utf8')).not.toMatch(/^\/\/.*\n\n/m);
    expect(fs.readFileSync(file, 'utf8')).toContain('//Two lines\n// of help\nLAST:BOOL=ON\n');
  });

  it('leaves a tree that still builds in a container without the cache', () => {
    standIn('[ "$1" = --version ] || echo "cached: $*"');
    bash(USE);
    const compile = `'${root}/build/.compile_launcher' echo compiled`;
    expect(bash(compile, { CCACHE_DIR: `${root}/volume/cache` }).out).toBe('cached: echo compiled\n');
    expect(bash(compile, { CCACHE_DIR: '' }).out).toBe('compiled\n');
    fs.rmSync(`${root}/volume`, { recursive: true });
    expect(bash(compile, { CCACHE_DIR: `${root}/volume/cache` }).out).toBe('compiled\n');
  });

  it("with_cache.sh passes on the script's arguments and its exit code", () => {
    standIn();
    fs.writeFileSync(`${root}/build.sh`, 'echo "got $1 with $CMAKE_C_COMPILER_LAUNCHER"; exit 3\n');
    const r = bash(`bash '${LINUX}/with_cache.sh' "$1" "$2"`, {}, `${root}/build.sh`, '--gtest_filter=A.*');
    expect(r.code).toBe(3);
    expect(r.out).toContain(`got --gtest_filter=A.* with ${root}/build/.compile_launcher`);
  });
});
