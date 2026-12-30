// The hidden names that Windows refuses and GCC doesn't mention (12/26: creator_studio's Linux gate passed a `second`
// that hid the `second` in its file's unnamed namespace, and the nightly Windows build stopped at it): the queue
// runs a repo's own C++ gate through queue/linux/hidden_names.sh (gatedefs.ts hiddenNames), which looks for them.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fillScript, gateForCloud, hiddenNames, loadGates, streamSettings } from './gatedefs.ts';
import { readGateLog, formatGateResult } from './gatelog.ts';
import { useGitBash } from './testing/cloud-host.ts';
import { makeWorld } from './testing/world.ts';

const LINUX = path.join(import.meta.dirname, '..', '..', 'queue', 'linux').replace(/\\/g, '/');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos');

describe('the queue looks for hidden names', () => {
  const APP = 'docker run --rm --name {container} --network none -v "{repo_folder_docker}:/src:ro" -v {volume_creator_app}:/build image:latest bash /src/docker/app_gate.sh{filter_arg}';

  it("in a repo's own C++ gate, whose arguments it keeps, with this repo's scripts mounted once", () => {
    expect(hiddenNames(['@echo off', APP])).toEqual([
      '@echo off',
      'docker run --rm --name {container} --network none -v "{repo_folder_docker}:/src:ro" -v {volume_creator_app}:/build -v "{tools_folder_docker}/queue/linux:/tools:ro" image:latest bash /tools/hidden_names.sh /src/docker/app_gate.sh{filter_arg}',
    ]);
    const mounted = 'docker run --rm -v {volume}:/build -v "{tools_folder_docker}/queue/linux:/tools:ro" image bash /repo/docker/server_gate.sh{filter_arg}';
    expect(hiddenNames([mounted])).toEqual([mounted.replace('bash /repo', 'bash /tools/hidden_names.sh /repo')]);
  });

  it("and leaves the rest as written: a gate with no build, one that runs this repo's scripts, and a container left running", () => {
    const others = [
      'docker run --rm -v "{repo_folder_docker}:/repo:ro" node:22-bookworm bash /repo/docker/ui_gate.sh',
      'docker run --rm -v {volume}:/build -v "{tools_folder_docker}/queue/linux:/tools:ro" image bash /tools/app_gate.sh{filter_arg}',
      APP.replace('docker run --rm', 'docker run -d --rm'),
      'exit /b %CODE%',
    ];
    expect(hiddenNames(others)).toEqual(others);
  });

  it("in the creator app's gate as its repo note has it, here and on a cloud host", () => {
    const w = makeWorld();
    for (const file of fs.readdirSync(TEMPLATE).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(TEMPLATE, file), path.join(w.vault, 'Repos', file));
    const c = loadGates();
    const gate = c.gates.get('cs-app-linux')!;
    const cloud = gateForCloud({ ...gate, sh: gate.sh ?? gate.script.split('\n').filter((l) => l.startsWith('docker run')).join('\n') }, 'cloud-1');
    for (const [form, tools] of [[gate, 'C:\\tools'], [cloud, '/root/tools']] as const) {
      const run = fillScript(c, form, streamSettings(null), { filter: 'A.*', tools }).split('\n').find((l) => l.startsWith('docker run'))!;
      expect(run).toContain(` -v "${tools.replace(/\\/g, '/')}/queue/linux:/tools:ro" `);
      expect(run).toMatch(/ bash \/tools\/hidden_names\.sh \/src\/docker\/app_gate\.sh --gtest_filter=A\.\*$/);
    }
  });
});

describe('hidden_names.sh', () => {
  let root: string;
  beforeAll(() => useGitBash());
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'hidden-')).replace(/\\/g, '/'); });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const FLAGS = '-std=c++20 -Wall -Wextra -Wshadow -Werror';
  const HIDES = 'namespace {\nconstexpr long second = 1;\n}\nlong later() {\n  const long second = 2;\n  return second;\n}\nlong now() { return second; }\n';
  const HIDES_NOTHING = HIDES.replace('const long second = 2;\n  return second;', 'const long other = 2;\n  return other;');
  /** The gate's own script: says what it was given, and ends with `code`. */
  const gate = (code = 0): string => { fs.writeFileSync(`${root}/gate.sh`, `echo "gate got $*"; exit ${code}\n`); return `${root}/gate.sh`; };
  const write = (file: string, text: string): void => { fs.mkdirSync(path.dirname(`${root}/${file}`), { recursive: true }); fs.writeFileSync(`${root}/${file}`, text); };
  /** A build tree as CMake and Ninja leave it: its list of commands, and an object for each file. */
  function tree(files: string[], flags = FLAGS, folder = 'build'): void {
    const entries = files.map((file) => {
      const output = `${path.basename(file)}.o`;
      write(`${folder}/${output}`, '');
      return { directory: `${root}/${folder}`, command: `/usr/bin/c++ -DNAME=\\"it\\" -I${root}/src/include ${flags} -o ${output} -c ${root}/${file}`, file: `${root}/${file}`, output };
    });
    write(`${folder}/compile_commands.json`, JSON.stringify(entries, null, 2));
  }
  /** Compiled again: its object is newer. */
  const compileAgain = (file: string): void => { const later = new Date(Date.now() + 60_000); fs.utimesSync(`${root}/build/${path.basename(file)}.o`, later, later); };
  function run(script = gate(), ...args: string[]): { code: number | null; out: string } { return runCheck(`${LINUX}/hidden_names.sh`, script, ...args); }
  function runCheck(check: string, script: string, ...args: string[]): { code: number | null; out: string } {
    const r = spawnSync('bash', [check, script, ...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C.UTF-8', BUILD_DIR: `${root}/build` }, windowsHide: true });
    return { code: r.status, out: `${r.stdout}${r.stderr}`.replace(/\r/g, '') };
  }

  it("passes the script its arguments, and adds nothing to a gate with no tree, or one that doesn't ask for -Wshadow", () => {
    expect(run(gate(3), '--gtest_filter=A.*')).toEqual({ code: 3, out: 'gate got --gtest_filter=A.*\n' });
    write('src/a.cpp', HIDES);
    tree(['src/a.cpp'], '-Wall');
    expect(run()).toEqual({ code: 0, out: 'gate got \n' });
  });

  // Windows has no g++, and the gate's container has one: these run in every item's gate.
  describe.skipIf(process.platform === 'win32')('with a compiler', () => {
    it("is needed: the compiler's own -Wshadow passes a name that hides one in an unnamed namespace", () => {
      write('src/a.cpp', HIDES);
      const r = spawnSync('c++', [...FLAGS.split(' '), '-fsyntax-only', `${root}/src/a.cpp`], { encoding: 'utf8' });
      expect({ code: r.status, said: r.stderr }).toEqual({ code: 0, said: '' });
    });

    it('fails the gate at that name, with its file and line, and the result line says so', () => {
      write('src/a.cpp', HIDES);
      write('src/type.cpp', 'namespace app {\n  namespace {\nusing Done = int;\n}\nint f(Done given) { using Done = int; Done d = given; return d; }\n}\n');
      tree(['src/a.cpp', 'src/type.cpp']);
      const r = run();
      expect(r.code).toBe(1);
      expect(r.out).toContain(`${root}/src/a.cpp:5:14: error: declaration of 'second' shadows a global declaration [-Wshadow]`);
      expect(r.out).toContain(`${root}/src/a.cpp:2:16: note: shadowed declaration is here`);
      expect(r.out).toMatch(/src\/type\.cpp:5:\d+: error: declaration of 'using .*Done = int' shadows/);
      expect(r.out).toContain('Windows refuses that (C4456 to C4459)');
      const log = `[==========] 2 tests from 1 test suite ran.\n[  PASSED  ] 2 tests.\nSTEP tests exit=0\n${r.out}`;
      expect(formatGateResult('creator_app Linux', readGateLog(log), 1)).toBe('creator_app Linux: FAILED: 2 passed; hidden-names failed');
      // It fails again until it's fixed, though nothing was compiled since.
      expect(run().code).toBe(1);
    });

    it('passes names that hide nothing, reading the file as its build does, and says nothing of other warnings', () => {
      write('src/include/shared.h', '#pragma once\nconstexpr int shared = 1;\n');
      write('src/deep/near.h', '#pragma once\nconstexpr int beside = 1;\n');
      write('src/deep/a.cpp', `#include "shared.h"\n#include "near.h"\n${HIDES_NOTHING}namespace {\nint unused() { return shared + beside; }\nconst char* name() { return NAME; }\n}\n`);
      tree(['src/deep/a.cpp']);
      expect(run()).toEqual({ code: 0, out: 'gate got \nLooking for hidden names in 1 files with an unnamed namespace.\nSTEP hidden-names exit=0\n' });
    });

    it("keeps the gate's own exit code when that failed, and leaves out a file that wasn't compiled", () => {
      write('src/a.cpp', HIDES);
      tree(['src/a.cpp']);
      expect(run(gate(7))).toMatchObject({ code: 7, out: expect.stringContaining('STEP hidden-names exit=1\n') });
      fs.rmSync(`${root}/build/a.cpp.o`);
      expect(run(gate(7))).toMatchObject({ code: 7, out: expect.stringContaining('STEP hidden-names exit=0\n') });
    });

    it('looks at a file again only once it has been compiled again', () => {
      write('src/a.cpp', HIDES_NOTHING);
      tree(['src/a.cpp']);
      expect(run().code).toBe(0);
      write('src/a.cpp', HIDES);
      expect(run().code).toBe(0);
      compileAgain('src/a.cpp');
      expect(run().code).toBe(1);
    });

    it('looks at every file again once the check itself has changed', () => {
      write('src/a.cpp', HIDES_NOTHING);
      tree(['src/a.cpp']);
      const text = fs.readFileSync(`${LINUX}/hidden_names.sh`, 'utf8').replace(/\r\n/g, '\n');
      write('check.sh', text);
      expect(runCheck(`${root}/check.sh`, gate()).code).toBe(0);
      write('src/a.cpp', HIDES);
      expect(runCheck(`${root}/check.sh`, gate()).code).toBe(0);
      write('check.sh', `${text}# changed\n`);
      expect(runCheck(`${root}/check.sh`, gate()).code).toBe(1);
    });

    it("leaves out what the build made itself, and a file with no unnamed namespace", () => {
      write('src/plain.cpp', 'long now() { return 1; }\n');
      write('build/made.cpp', HIDES);
      tree(['src/plain.cpp', 'build/made.cpp']);
      expect(run()).toEqual({ code: 0, out: 'gate got \n' });
      write('src/a.cpp', HIDES_NOTHING);
      tree(['src/plain.cpp', 'build/made.cpp', 'src/a.cpp']);
      expect(run()).toMatchObject({ code: 0, out: expect.stringContaining(' in 1 files ') });
    });

    it("writes nothing the build reads: not the object, nor the list of headers Ninja keeps for it", () => {
      write('src/a.cpp', HIDES_NOTHING);
      tree(['src/a.cpp'], `${FLAGS} -MD -MT a.cpp.o -MF a.cpp.o.d`);
      const before = fs.readdirSync(`${root}/build`);
      expect(run()).toEqual({ code: 0, out: 'gate got \nLooking for hidden names in 1 files with an unnamed namespace.\nSTEP hidden-names exit=0\n' });
      expect(fs.readdirSync(`${root}/build`).sort()).toEqual([...before, '.hidden_names'].sort());
      expect(fs.readFileSync(`${root}/build/a.cpp.o`, 'utf8')).toBe('');
    });

    it('looks in a second tree only at the files that ask what differs there', () => {
      write('src/same.cpp', HIDES_NOTHING);
      // Hidden only where the preview is left out, as in the app's second build.
      write('src/preview.cpp', `#ifdef HAS_PREVIEW\nint shown() { return 1; }\n#else\n${HIDES}#endif\nnamespace {\n}\n`);
      tree(['src/same.cpp', 'src/preview.cpp'], `-DHAS_PREVIEW ${FLAGS}`);
      expect(run()).toMatchObject({ code: 0, out: expect.stringContaining(' in 2 files ') });
      tree(['src/same.cpp', 'src/preview.cpp'], FLAGS, 'build/plain');
      const r = run();
      expect(r.out).toContain(' in 3 files ');
      expect(r.out).toMatch(/preview\.cpp:8:14: error: declaration of 'second' shadows/);
      expect(r.code).toBe(1);
    });

    it('finds one hidden by a function in a named namespace, though the compiler looks only in the one the function is in', () => {
      write('src/beside.cpp', 'namespace {\nconstexpr long second = 1;\n}\nnamespace app {\nlong later() {\n  const long second = 2;\n  return second;\n}\nlong now() { return ::second; }\n}\n');
      write('src/inside.cpp', 'namespace app {\nnamespace {\nint third = 1;\n}\nnamespace a::b { int f() { int third = 2; return third; } }\nint g() { return third; }\n}\n');
      write('src/within.cpp', 'namespace {\nint fourth = 1;\nnamespace detail {\nint f() { int fourth = 2; return fourth; }\n}\nint g() { return fourth + detail::f(); }\n}\nint h() { return g(); }\n');
      write('src/branch.cpp', '#define LIMIT 3\nnamespace {\nint fifth = LIMIT;\n}\n#ifdef NOT_HERE\nnamespace other {\n#else\nnamespace app {\n#endif\nint f() { int fifth = 2; return fifth; }\nint g() { return ::fifth; }\n}\n');
      tree(['src/beside.cpp', 'src/inside.cpp', 'src/within.cpp', 'src/branch.cpp']);
      const r = run();
      expect(r.code).toBe(1);
      expect(r.out).toContain(`${root}/src/beside.cpp:6:14: error: declaration of 'second' shadows a global declaration`);
      expect(r.out).toContain(`${root}/src/beside.cpp:2:16: note: shadowed declaration is here`);
      expect(r.out).toMatch(/inside\.cpp:5:\d+: error: declaration of 'third' shadows/);
      expect(r.out).toMatch(/within\.cpp:4:\d+: error: declaration of 'fourth' shadows/);
      expect(r.out).toMatch(/branch\.cpp:10:\d+: error: declaration of 'fifth' shadows/);
      expect(r.out).not.toMatch(/NOT ALL LOOKED AT|<hidden names>/);
    });

    it('passes a named namespace that hides nothing, whatever else the unnamed one declares', () => {
      write('src/a.cpp', `#include <string>
#define LIMIT 3
namespace app { struct Kind { int a = 0; }; int own(); }
namespace {
using Text = std::string;
struct Local { int a = LIMIT; };
enum class Color { red, green };
template <typename T> T twice(T given) { return given + given; }
int help(int given) { return given; }
Local made{1};
const int many[] = {1, 2}, LIMITS = 2;
int own = 1;
}
namespace app {
int own() { return ::own; }
int help(int given) { return ::help(given) + twice(LIMITS); }
Text f(Kind kind) { Local local = made; return Text(kind.a + local.a + many[0], 'a'); }
Color g() { return Color::red; }
}
namespace app { int h() { return own(); } }
`);
      tree(['src/a.cpp']);
      expect(run()).toEqual({ code: 0, out: 'gate got \nLooking for hidden names in 1 files with an unnamed namespace.\nSTEP hidden-names exit=0\n' });
    });

    it('finds an unnamed namespace however it is written', () => {
      const rest = HIDES.slice('namespace {\n'.length);
      const ways = ['namespace\n{\n', 'namespace // here\n{\n', 'namespace /* here */ {\n', 'namespace [[maybe_unused]]\n{\n', 'inline namespace {\n', 'int before(); namespace {\n', 'namespace\r\n{\r\n'];
      ways.forEach((way, i) => write(`src/way${i}.cpp`, `${way}${rest}`));
      tree(ways.map((_, i) => `src/way${i}.cpp`));
      const r = run();
      expect(r.out).toContain(` in ${ways.length} files `);
      expect(r.out).not.toContain('NOT ALL LOOKED AT');
      ways.forEach((way, i) => expect(r.out).toContain(`src/way${i}.cpp:${way.split('\n').length + 3}:14: error: declaration of 'second' shadows`));
      // What only looks like one isn't.
      write('src/plain.cpp', '// namespace {\nconst char* text = "namespace {";\nnamespace app {\nint second = 1;\n}  // namespace\n');
      tree(['src/plain.cpp']);
      expect(run()).toEqual({ code: 0, out: 'gate got \n' });
    });

    it("names a file it can't read whole, which doesn't fail the gate, and still counts what it found in it", () => {
      // Only the namespace kept these two apart.
      const twice = 'struct Kind { int a; };\nnamespace app {\nint kind = 1;\n}\nusing namespace app;\nnamespace {\nint kind = 2;\n}\nint f() { return ::kind; }\n';
      write('src/a.cpp', `${twice}int kind();\n`);
      tree(['src/a.cpp']);
      const r = run();
      expect(r.out).toContain(`NOT ALL LOOKED AT ${root}/src/a.cpp: ${root}/src/a.cpp:10:`);
      expect(r).toMatchObject({ code: 0, out: expect.stringContaining('STEP hidden-names exit=0\n') });
      write('src/a.cpp', `${twice}int kind();\nlong g() { int kind = 3; return kind; }\n`);
      expect(run()).toMatchObject({ code: 1, out: expect.stringContaining("declaration of 'kind' shadows a global declaration") });
    });
  });
});
