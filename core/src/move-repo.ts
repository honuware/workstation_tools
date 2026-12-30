// `wst moveRepo`: a repo's address changed everywhere it's written, at once (Workflow.md § Moving a repo to another
// address). That is the repo note and its copy in vault\template: nothing else keeps it. The owner runs it, or a session
// he's in; no stage does.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.ts';
import { FINISHED, getRepo, listItems, prop } from './items.ts';
import type { Item } from './items.ts';
import { flag, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { toolsDir, workVault } from './paths.ts';
import { normalRemote, repoNoteProblems } from './reponotes.ts';
import { linkTarget, readText, setProperties, withLock, writeText } from './vault.ts';

export interface Address { remote: string; host: string; ci: string; starts: string }

/** The hosts a repo note may name (state.md § Repo note), and the address each one's repos have. */
const HOSTS: Record<string, string> = { GitHub: 'https://github.com/', GitLab: 'https://gitlab.com/' };

const STARTS_ROW = /^(\| \*\*What a push to `[^`]+` starts\*\* \| ).*( \|)$/;

/** The note with the address: its `remote`, `host` and `ci`, and what a push starts in its `## Git`. The rest stays as it is. */
export function movedNote(text: string, to: Address, name: string): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = setProperties(text, { remote: to.remote, host: to.host, ci: to.ci }).split(/\r?\n/);
  const start = lines.findIndex((l) => /^## Git\s*$/.test(l));
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  const row = start < 0 ? -1 : lines.findIndex((l, i) => i > start && (end < 0 || i < end) && STARTS_ROW.test(l));
  if (row < 0) throw new Refusal(`${name}: no "What a push to … starts" row in its ## Git section, so nothing was changed.`);
  const cell = to.starts.replace(/(?<!\\)\|/g, '\\|');
  lines[row] = lines[row].replace(STARTS_ROW, (_, before: string, after: string) => `${before}${cell}${after}`);
  return lines.join(nl);
}

/** The copy of a repo's note this repo keeps, in its owner's folder (owners\\<owner>\\Repos). */
function templateOf(name: string): string {
  const owners = path.join(toolsDir(), 'owners');
  const kept = fs.readdirSync(owners).map((o) => path.join(owners, o, 'Repos', `${name}.md`));
  return kept.find((f) => fs.existsSync(f)) ?? path.join(owners, '(none)', 'Repos', `${name}.md`);
}

/** What a note still says about the old host, by line: words only a person can put right. */
function leftovers(file: string, text: string, host: string): string[] {
  return text.split(/\r?\n/).flatMap((l, i) => (new RegExp(host, 'i').test(l) ? [`${file}:${i + 1} still names ${host}: read it, and put it right if it's no longer so.`] : []));
}

/**
 * Whether an item's merge or CI is under way, or stopped partway: put back to `active`, a stopped one goes on from there.
 * One that's back with the owner before its merge (`for-you`) has pushed nothing, and merges at the new address.
 */
function underWay(item: Item): boolean {
  const [status, stage] = [prop(item, 'status'), prop(item, 'stage')];
  return !FINISHED.has(status) && (stage === 'ci' || (stage === 'merge' && status !== 'for-you'));
}

const stageOf = (item: Item): string => [prop(item, 'stage'), prop(item, 'status')].filter((s) => s !== 'active').join(', ');

/**
 * wst moveRepo <repo> --remote <url> --host GitHub|GitLab --ci "<where CI runs>" --starts-file <file> [--dry-run].
 * Everything is checked before the first note is written.
 */
export function moveRepo(args: Args, template: (name: string) => string = templateOf): string[] {
  if (process.env.WST_ITEM || process.env.WST_STAGE || process.env.WST_RUN) throw new Refusal("wst moveRepo is the owner's to run: a stage never changes a repo note.");
  const [remote, host, ci, startsFile] = ['remote', 'host', 'ci', 'starts-file'].map((f) => flag(args, f).trim());
  if (args._.length !== 1 || !remote || !host || !ci || !startsFile) {
    throw new Refusal('moveRepo takes the repo, --remote <address>, --host GitHub or GitLab, --ci "<where CI runs>" and --starts-file <a file saying what a push starts>.', 2);
  }
  if (!Object.hasOwn(HOSTS, host)) throw new Refusal(`--host is ${Object.keys(HOSTS).join(' or ')}, not '${host}'.`, 2);
  if (!normalRemote(remote).startsWith(HOSTS[host])) throw new Refusal(`${remote} isn't an address on ${host}.`, 2);
  if (!fs.existsSync(startsFile)) throw new Refusal(`There's no file ${startsFile}.`, 2);
  // One table cell, so one line.
  const starts = readText(startsFile).trim().replace(/\s*\r?\n\s*/g, ' ');
  if (!starts) throw new Refusal(`${startsFile} is empty: it says what a push to the main branch starts.`, 2);

  return withLock(() => {
    const repo = getRepo(args._[0]);
    // The checkout first: a note that names another address than its checkout is a repo problem, and stops all work there.
    const origin = git(repo.folder, 'config', '--get', 'remote.origin.url').stdout.trim();
    if (normalRemote(origin) !== normalRemote(remote)) throw new Refusal(`${repo.folder} still has ${origin || 'no address'} as its origin. Change that first (git remote), then run this again.`);
    // A merge pushes to the new address, and a ci stage looks for its run there: one under way belongs to the old.
    const under = listItems().filter((i) => linkTarget(i.props.repo) === repo.name && underWay(i));
    if (under.length) throw new Refusal(`${under.map((i) => `${i.name} (${stageOf(i)})`).join(', ')} in ${repo.name} is still at the old address: wait until none is merging or waiting for CI. A stopped one counts: it has to finish, or be dropped, first.`);

    const to: Address = { remote, host, ci, starts };
    const live = path.join(workVault(), 'Repos', `${repo.name}.md`);
    const copy = template(repo.name);
    const hasCopy = fs.existsSync(copy);
    const changes = [live, ...(hasCopy ? [copy] : [])].map((file) => {
      const before = readText(file);
      return { file, before, after: movedNote(before, to, file) };
    });
    const out: string[] = [];
    const dry = !!args['dry-run'];
    for (const c of changes) {
      if (c.after === c.before) out.push(`${c.file}: already so.`);
      else {
        if (!dry) writeText(c.file, c.after, c.before);
        out.push(`${c.file}: ${dry ? 'would change' : 'changed'} remote, host, ci and what a push starts.`);
      }
    }
    if (!hasCopy) out.push(`${copy} isn't there, so there was no copy to change.`);
    else if (!dry && changes[1].after !== changes[1].before) out.push('Commit the copy in workstation_tools.');
    const other = Object.keys(HOSTS).find((h) => h !== host)!;
    for (const c of changes) out.push(...leftovers(c.file, c.after, other));
    out.push("The slots share the checkout's address, and the build hosts keep none (this PC does every push and CI check): nothing to change there.");
    if (!dry) {
      const problems = repoNoteProblems().filter((p) => p.startsWith(`${repo.name}:`));
      out.push(...(problems.length ? problems.map((p) => `Problem: ${p}`) : [`${repo.name}'s note has no problems.`]));
    }
    return out;
  });
}
