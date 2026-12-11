// Done when C2: twenty `wst dispatchAgent` calls at once, as separate processes, for items that
// clash, leave exactly one holder of each slot and each hot file.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { list, listItems, prop } from './items.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';

const WST = path.join(import.meta.dirname, 'wst.ts');

function wst(argv: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, ...argv], { env: process.env, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code: code ?? 1, out }));
  });
}

describe('twenty dispatches at once', () => {
  it('leave exactly one holder of each slot and each hot file', async () => {
    const w = makeWorld();
    // Twenty items, ten changing each of two hot files, for two slots: whichever start, one holds
    // each slot and one each hot file.
    const names: string[] = [];
    for (let n = 1; n <= 20; n++) {
      const hot = n % 2 ? ['main.cpp'] : ['web_app.cpp'];
      const name = `Item ${String(n).padStart(2, '0')}`;
      writeItemNote(w, name, { hot_files: hot });
      names.push(name);
    }
    const results = await Promise.all(names.map((n) => wst(['dispatchAgent', n])));
    const started = results.filter((r) => r.code === 0);
    expect(started.length, results.map((r) => r.out.trim()).join('\n')).toBe(2);
    for (const r of results.filter((x) => x.code !== 0)) expect(r.out).toMatch(/No free slot|holds the hot file/);

    const items = listItems();
    const holders = (claim: string): string[] => items.filter((i) => list(i, 'holds').includes(claim)).map((i) => i.name);
    expect(holders('slot:a')).toHaveLength(1);
    expect(holders('slot:b')).toHaveLength(1);
    expect(holders('hot:app:main.cpp')).toHaveLength(1);
    expect(holders('hot:app:web_app.cpp')).toHaveLength(1);
    expect(items.filter((i) => prop(i, 'status') === 'active').map((i) => prop(i, 'slot')).sort()).toEqual(['a', 'b']);
    // Every note is still readable YAML: no half-written file.
    expect(items).toHaveLength(20);
  }, 120_000);
});
