// `wst recordDocEdit`: an edit to a plan doc by the owner, or by his own Claude session, outside the phases of the
// items whose stages are running on it, is theirs and not those items' (12/21: the section 6b.6 sign-in note,
// written while VAMP 13's merge stage ran, stopped its push). Each such stage's starting copy of the doc takes
// the edit; its own phase keeps the start's text, so the stage is still held to that phase (D5).
import fs from 'node:fs';
import path from 'node:path';
import { listItems, prop } from './items.ts';
import { appendJsonl, flag, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { localStamp } from './paths.ts';
import { docProblems, phasesBuiltMeanwhile } from './validator.ts';
import { phaseSection, readText, withLock } from './vault.ts';

const given = (args: Args, key: string): string => {
  const v = flag(args, key).trim();
  return v === 'true' ? '' : v;
};

/**
 * `wst recordDocEdit --doc "<plan doc>" --before "<a copy taken before the edit>" --reason "<what changed>"`.
 * The copy shows what each stage had done before the edit: a stage that had already changed the doc outside its
 * phase keeps its starting copy as it was, so its closer still finds that.
 */
export function recordDocEdit(args: Args): string[] {
  // Every session the kernel starts has a run (the checkup and the dispatcher have no item).
  if (process.env.WST_ITEM || process.env.WST_STAGE || process.env.WST_RUN) throw new Refusal("A session can't record a plan-doc edit as someone else's: only the owner, or his own Claude session, can.");
  const doc = given(args, 'doc');
  const before = given(args, 'before');
  const reason = given(args, 'reason');
  if (!doc || !before || !reason) throw new Refusal('recordDocEdit needs --doc "<the plan doc>" --before "<a copy of it taken before the edit>" --reason "<what you changed>".', 2);
  for (const f of [doc, before]) if (!fs.existsSync(f)) throw new Refusal(`No file at ${f}.`);
  const target = path.resolve(doc).toLowerCase();
  const was = readText(before);
  const now = readText(doc);
  const eol = now.includes('\r\n') ? '\r\n' : '\n';
  const lines = now.split(/\r?\n/);

  return withLock(() => {
    const out: string[] = [];
    for (const item of listItems()) {
      const phase = prop(item, 'phase');
      const run = prop(item, 'run');
      if (prop(item, 'stage_state') !== 'running' || !phase || !prop(item, 'doc') || path.resolve(prop(item, 'doc')).toLowerCase() !== target) continue;
      const startFile = run ? path.join(run, 'start-doc.md') : '';
      if (!startFile || !fs.existsSync(startFile)) continue;
      const start = readText(startFile);
      if (docProblems(start, was, phase, phasesBuiltMeanwhile(item, run)).length) {
        out.push(`${item.name}: had already changed the doc outside phase ${phase} before your edit, so its starting copy is left as it was and its closer judges that.`);
        continue;
      }
      const startLines = start.split(/\r?\n/);
      let own;
      let kept;
      try {
        own = phaseSection(lines, phase);
        kept = phaseSection(startLines, phase);
      } catch {
        out.push(`${item.name}: phase ${phase} has no heading in the doc or its starting copy, so its starting copy is left as it was.`);
        continue;
      }
      fs.writeFileSync(startFile, [...lines.slice(0, own.start), ...startLines.slice(kept.start, kept.end), ...lines.slice(own.end)].join(eol));
      appendJsonl(path.join(run, 'doc-edits.jsonl'), { at: localStamp(), doc, reason });
      out.push(`${item.name} (phase ${phase}, ${prop(item, 'stage')}): your edit is recorded as not its.`);
    }
    return out.length ? out : [`No running stage works on ${path.basename(doc)}: nothing to record.`];
  });
}
