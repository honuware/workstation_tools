// Night check "mutation" (plan N10, 6b.5): Stryker on the UI files a merged item changed.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--files ui/src/app/a.ts,...] [--range 10-60] [--since <ref>] [--limit 2]
// Without --files it takes the files changed since --since (default HEAD~1) that have a spec.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { finishNight } from '../shared/night.mts';
import { option } from '../shared/slot.mts';
import { describeMutation, pickTargets, readMutationReport, specFor, strykerConfig } from './stryker.mts';
import type { MutationResult } from './stryker.mts';
import { requirePack } from '../../core/src/packs.ts';

const here = dirname(fileURLToPath(import.meta.url));
requirePack('studio-checks', 'checks\\mutation');
const args = process.argv.slice(2);
const slot = option(args, 'slot');
const ui = join(slot, 'ui');
const limit = Number(option(args, 'limit', '2'));
const range = option(args, 'range', '');

function changedSince(ref: string): string[] {
  return execFileSync('git', ['-C', slot, 'diff', '--name-only', '--diff-filter=ACMR', ref, 'HEAD'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
}

const requested = option(args, 'files', process.env.NIGHT_MUTATION_FILES ?? '');
const existing = (file: string) => existsSync(join(slot, file));
const all = requested ? requested.split(',') : changedSince(option(args, 'since', 'HEAD~1'));
const targets = requested ? all : pickTargets(all, new Set(all.map(specFor).filter(existing)), limit);
if (!targets.length) {
  finishNight('passed', 'no UI file with a spec changed since the last merge, nothing to mutate');
} else {
  const work = mkdtempSync(join(tmpdir(), 'stryker-'));
  const results: MutationResult[] = [];
  try {
    for (const file of targets) {
      const reportFile = join(work, `${file.replace(/[\\/]/g, '_')}.json`);
      const config = join(work, 'stryker.conf.json');
      writeFileSync(config, JSON.stringify(strykerConfig({ file, spec: specFor(file), range: range || undefined, reportFile })));
      console.log(`Mutating ${file}${range ? ` lines ${range}` : ''} ...`);
      const run = spawnSync(process.execPath, [join(here, 'tool', 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js'), 'run', config], { cwd: ui, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 3 * 60 * 60 * 1000 });
      console.log((run.stdout ?? '').split('\n').slice(-40).join('\n'));
      if (!existsSync(reportFile)) throw new Error(`Stryker wrote no report for ${file}: ${((run.stderr ?? '') + (run.stdout ?? '')).split('\n').filter(Boolean).slice(-3).join(' | ')}`);
      results.push(...readMutationReport(readFileSync(reportFile, 'utf8')));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(join(ui, '.stryker-tmp'), { recursive: true, force: true });
  }
  for (const result of results) for (const survivor of result.survivors.slice(0, 15)) console.log(`SURVIVED ${survivor}`);
  const summary = describeMutation(results);
  finishNight(summary.failed ? 'failed' : 'passed', summary.text);
}
