// The repo notes, checked against the repos and each other (D16; `wst check repos`, the
// check-repo-notes skill). Nothing starts in a repo whose note has a problem: the tick writes these
// lines into Status.md's `repo_problems`, and dispatchAgent refuses a repo named in one.
import fs from 'node:fs';
import path from 'node:path';
import { loadGates, testDatabaseMissing } from './gatedefs.ts';
import { git } from './git.ts';
import { listRepos, slotPlace } from './items.ts';
import type { Repo } from './items.ts';
import { coDevLibraries } from './libraries.ts';
import { loadOwner } from './owner.ts';
import { workVault } from './paths.ts';
import { asList, asString, readNote } from './vault.ts';

/** https://github.com/a/b.git, git@github.com:a/b.git and https://github.com/a/b compare equal. */
export function normalRemote(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '').replace(/^git@([^:]+):/, 'https://$1/').replace(/^ssh:\/\/git@/, 'https://');
}

interface NoteExtras { remote: string; database: string; volumes: string[]; text: string }

function extras(repo: Repo, vault: string): NoteExtras {
  const note = readNote(path.join(vault, 'Repos', `${repo.name}.md`));
  return { remote: asString(note.props.remote), database: asString(note.props.database), volumes: asList(note.props.linux_volumes), text: note.text };
}

/** The properties an unmerged library is taken by: all of them, or none (libraries.ts). */
const UNMERGED = ['library_label', 'unmerged_define', 'unmerged_mount', 'unmerged_variable', 'pin_pattern', 'pin_files'];

/** What's wrong with a note's library and volume properties. */
function libraryProblems(r: Repo, repos: Repo[], vault: string): string[] {
  const { props } = readNote(path.join(vault, 'Repos', `${r.name}.md`));
  const problems: string[] = [];
  const has = UNMERGED.filter((k) => asString(props[k]));
  if (r.library) {
    for (const u of r.usedBy) {
      if (u === r.name) problems.push(`${r.name}: \`used_by\` names the repo itself.`);
      else if (!repos.some((x) => x.name === u)) problems.push(`${r.name}: \`used_by\` names '${u}', which has no repo note.`);
    }
    if (has.length && !r.unmerged) problems.push(`${r.name}: it has ${has.map((k) => `\`${k}\``).join(', ')} and not ${UNMERGED.filter((k) => !has.includes(k)).map((k) => `\`${k}\``).join(', ')}; an app takes an unmerged library by all six.`);
    if (r.unmerged) try { new RegExp(r.unmerged.pinPattern); } catch { problems.push(`${r.name}: \`pin_pattern\` isn't a pattern: ${r.unmerged.pinPattern}`); }
  } else {
    for (const k of ['used_by', ...has]) if (k !== 'used_by' || r.usedBy.length) problems.push(`${r.name}: \`${k}\` is a library's, and the note doesn't say \`library: true\`.`);
  }
  const mine = coDevLibraries(repos).filter((l) => l.usedBy.includes(r.name));
  if (mine.length > 1) problems.push(`${r.name}: ${mine.map((l) => l.name).join(' and ')} both name it in \`used_by\` with an unmerged way in; an app can take one library unmerged.`);
  for (const v of asList(props.volume_names)) if (!/^[\w.-]+\s*=\s*[\w.-]+$/.test(v)) problems.push(`${r.name}: \`volume_names\` should read like \`<key>=<volume>\`, not '${v}'.`);
  return problems;
}

/** One sentence per problem, each starting with the repo's name and a colon; none when all is well. */
export function repoNoteProblems(vault = workVault()): string[] {
  const repos = listRepos(vault);
  const problems: string[] = [];
  const shortNames = new Map<string, string>();
  let catalog: ReturnType<typeof loadGates> | null = null;
  try { catalog = loadGates(vault); } catch (e) { problems.push(`The gates can't be read: ${(e as Error).message}`); }

  for (const r of repos) {
    const x = extras(r, vault);
    problems.push(...libraryProblems(r, repos, vault));
    if (!r.shortName) problems.push(`${r.name}: no short_name.`);
    else if (shortNames.has(r.shortName)) problems.push(`${r.name}: short_name '${r.shortName}' is also ${shortNames.get(r.shortName)}'s.`);
    else shortNames.set(r.shortName, r.name);
    if (r.serverPort && !r.databasePrefix) problems.push(`${r.name}: a server but no database_prefix for its slots' databases.`);
    if (r.databasePrefix && !r.databasePrefix.startsWith('stream_')) problems.push(`${r.name}: database_prefix must start with stream_ (only those may be dropped unattended, D8), not '${r.databasePrefix}'.`);
    if (catalog) for (const g of r.gates.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!catalog.gates.has(g) && !catalog.groups.has(g)) problems.push(`${r.name}: gates '${g}' is neither a gate nor a group in any repo note's ## Gates.`);
    }
    // The night runs without a gate that's in no note; `wst gate` refuses any other group with one, by name.
    if (catalog?.groupRepo.get('nightly-win') === r.name) for (const g of catalog.groups.get('nightly-win')!) {
      if (!catalog.gates.has(g)) problems.push(`${r.name}: the group nightly-win names the gate ${g}, which no repo note's ## Gates has.`);
    }
    if (catalog && !loadOwner().test_database) for (const g of catalog.gates.values()) {
      const missing = g.repo === r.name ? [g.script, g.sh ?? ''].map((s) => testDatabaseMissing(s.split('\n'), { name: r.name, variable: r.databaseHostVariable })).find(Boolean) : '';
      if (missing) { problems.push(`${r.name}: ${g.name} can't run. ${missing}`); break; }
    }
    if (r.gates && !/^## Git\s*$/m.test(x.text)) problems.push(`${r.name}: no ## Git section (what Claude may do in git, and what a push to the main branch starts).`);
    if (!r.folder) { problems.push(`${r.name}: no folder.`); continue; }
    if (!fs.existsSync(r.folder)) { problems.push(`${r.name}: folder ${r.folder} doesn't exist.`); continue; }
    // Outside a repo rev-parse fails with "not a git repository" (git config would read the global config instead).
    const main = git(r.folder, 'rev-parse', '--verify', '--quiet', `refs/heads/${r.main}`);
    if (/not a git repository/i.test(main.stderr)) { problems.push(`${r.name}: ${r.folder} isn't a git repository.`); continue; }
    if (main.code !== 0) problems.push(`${r.name}: no branch '${r.main}' in ${r.folder}.`);
    const remote = git(r.folder, 'config', '--get', 'remote.origin.url');
    if (remote.code !== 0 || !remote.stdout.trim()) problems.push(`${r.name}: ${r.folder} has no remote 'origin'.`);
    else if (x.remote && normalRemote(remote.stdout) !== normalRemote(x.remote)) problems.push(`${r.name}: the note says remote ${x.remote}, but ${r.folder} has ${remote.stdout.trim()}.`);
  }

  // Every slot of every repo, and the owner's own checkout (slot 0), gets its own ports, database and volumes.
  const seen = new Map<string, string>();
  for (const r of repos) {
    const x = extras(r, vault);
    for (let i = 0; i <= r.slots; i++) {
      const letter = i ? 'abcdefghij'[i - 1] : '';
      const where = i ? `${r.name} slot ${letter}` : `${r.name} (your checkout)`;
      const place = i ? slotPlace(r, letter) : { serverPort: r.serverPort, ngServePort: r.ngServePort, walkthroughPort: r.walkthroughPort, database: x.database };
      const things = [place.serverPort, place.ngServePort, place.walkthroughPort].filter(Boolean).map((p) => `port ${p}`);
      if (place.database) things.push(`database ${place.database}`);
      for (const v of x.volumes) things.push(`volume ${i ? `${v}-${letter}` : v}`);
      for (const t of things) {
        const other = seen.get(t);
        if (other && other !== where) problems.push(`${r.name}: ${t} is both ${other}'s and ${where}'s.`);
        else seen.set(t, where);
      }
    }
  }
  return problems;
}
