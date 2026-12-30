// The gates, read from every repo note's `## Gates` (8.3): each gate's table row (its result label),
// its `#### <gate>` script, the note's count patterns and groups; and a stream's settings from its
// stream.json. Filling a script in is the Placeholders tables' vocabulary, one rule per word, plus
// the two rules that depend on the machine at the moment,
// plus the queue's own: no gate tests in the Postgres every gate can reach (ownTestDatabase), and a repo's own
// C++ gate also looks for the hidden names only Windows refuses (hiddenNames).
import fs from 'node:fs';
import path from 'node:path';
import { listRepos } from './items.ts';
import type { Repo } from './items.ts';
import { groupMembers, readBeside } from './gates.ts';
import { labelFor, libraryOf, needLibraryOf } from './libraries.ts';
import { libraryPatterns, parsePatterns } from './gatelog.ts';
import type { Patterns } from './gatelog.ts';
import type { CoDevLibrary } from './libraries.ts';
import { loadOwner, ownerFile } from './owner.ts';
import type { TestDatabase } from './owner.ts';
import { toolsDir, workVault, worktreeRoot } from './paths.ts';
import { asList, codeWords, getSection, readNote, splitRow, VaultError } from './vault.ts';

/** A night check's gate: its Night report name, how its log is read, where it runs, and how often the tick queues it (0: never; it follows something else). */
export interface NightInfo { check: string; kind: string; folder: string; everyDays: number }

export interface GateDef {
  name: string;
  repo: string;
  label: string;
  script: string;
  lang: 'bat' | 'sh';
  /** The `sh` block beside a `bat` one under the same heading: what a cloud slot (Linux) runs. */
  sh?: string;
  patterns: Patterns;
  night: NightInfo | null;
}

export interface Catalog {
  gates: Map<string, GateDef>;
  groups: Map<string, string[]>;
  /** Per group: the first repo whose note has it. */
  groupRepo: Map<string, string>;
  /** Per repo note: placeholder → its "Filled with" cell, and what else of the note its scripts are filled in from. */
  notes: Map<string, {
    placeholders: Map<string, string>; volumes: string[]; folder: string; shortName: string;
    beside: Map<string, { mount: string; reads: string[] }>;
    databaseHostVariable: string;
    /** The library its app builds on, when it has one. */
    library: CoDevLibrary | undefined;
  }>;
}

/** The volume every repo's gates share, whoever the owner is: npm's downloads. */
const SHARED_VOLUMES: Record<string, string> = { 'npm-cache': 'workstation-tools-npm-cache' };

/**
 * The volumes a Linux gate builds in when stream.json doesn't name its own (a slot's end -a, -b): each repo note's
 * `volume_names`, and for a `linux_volumes` key it doesn't name, the key itself.
 */
export function defaultVolumes(repos: Repo[], keys: string[] = []): Record<string, string> {
  return { ...Object.fromEntries(keys.map((k) => [k, k])), ...SHARED_VOLUMES, ...Object.assign({}, ...repos.map((r) => r.volumeNames)) };
}

/**
 * The fenced blocks under each `#### name` heading in a section: the first one, and an `sh` one after a `bat` one
 * (the same gate for a cloud slot, which runs Linux only: the cloud design 3.5.2).
 */
export function scriptBlocks(lines: string[]): Map<string, { lang: string; text: string; sh?: string }> {
  const out = new Map<string, { lang: string; text: string; sh?: string }>();
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^####\s+(.+?)\s*$/);
    if (!h) continue;
    const name = h[1].replace(/`/g, '');
    for (let j = i + 1; j < lines.length && !/^#{1,4}\s/.test(lines[j]); j++) {
      const f = lines[j].match(/^```(\w*)\s*$/);
      if (!f) continue;
      const end = lines.findIndex((l, k) => k > j && /^```\s*$/.test(l));
      if (end < 0) throw new VaultError(`The script under "#### ${h[1]}" has no closing fence.`);
      const text = lines.slice(j + 1, end).join('\n');
      const had = out.get(name);
      if (had) {
        if (f[1] === 'sh') had.sh = text;
        break;
      }
      out.set(name, { lang: f[1], text });
      // After a bat block, look on for its sh twin; any other first block is the gate's only one.
      if (f[1] !== 'bat') break;
      j = end;
    }
  }
  return out;
}

/** Every table in the section whose first column is `first`: its header and rows of cells. */
function tables(lines: string[], first: string): { heading: string; header: string[]; rows: string[][] }[] {
  const out: { heading: string; header: string[]; rows: string[][] }[] = [];
  let heading = '';
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^#{2,6}\s+(.+?)\s*$/);
    if (h) heading = h[1];
    if (!lines[i].trim().startsWith('|')) continue;
    const header = splitRow(lines[i]);
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith('|'); j++) rows.push(splitRow(lines[j]));
    if (header[0] === first) out.push({ heading, header, rows });
    i = j - 1;
  }
  return out;
}

const cell = (header: string[], row: string[], name: string): string => row[header.indexOf(name)] ?? '';

export function loadGates(vault = workVault()): Catalog {
  const catalog: Catalog = { gates: new Map(), groups: new Map(), groupRepo: new Map(), notes: new Map() };
  const dir = path.join(vault, 'Repos');
  const repos = listRepos(vault);
  for (const repo of repos) {
    const note = readNote(path.join(dir, `${repo.name}.md`));
    const lines = getSection(note.text, 'Gates');
    if (!lines) continue;
    const where = `${repo.name}.md § Gates`;
    const blocks = scriptBlocks(lines);
    const yaml = [...lines.join('\n').matchAll(/^### Count patterns[\s\S]*?^```yaml\s*\n([\s\S]*?)^```/gm)][0];
    const own = yaml ? parsePatterns(yaml[1]) : {};
    const patterns = { ...own, ...libraryPatterns(labelFor(repo.name, repos), own) };
    const placeholders = new Map<string, string>();
    for (const t of tables(lines, 'Placeholder')) for (const r of t.rows) placeholders.set(codeWords(r[0])[0]?.replace(/[{}]/g, '') ?? '', r[1] ?? '');
    catalog.notes.set(repo.name, { placeholders, volumes: asList(note.props.linux_volumes), folder: repo.folder, shortName: repo.shortName,
      beside: readBeside(note.props.gates_read_beside, `${repo.name}.md`), databaseHostVariable: repo.databaseHostVariable, library: libraryOf(repo.name, repos),
    });

    for (const t of tables(lines, 'Gate')) {
      for (const r of t.rows) {
        const name = codeWords(r[0])[0];
        if (!name) throw new VaultError(`${where}: a row of "${t.heading}" names no gate in backticks: ${r.join(' | ')}`);
        const labelCell = t.header.includes('Result label') ? cell(t.header, r, 'Result label') : cell(t.header, r, 'Notes');
        const label = labelCell.match(/(?:^|Result label )`([^`]+)`/)?.[1];
        if (!label) throw new VaultError(`${where}: ${name}'s row has no result label (\`Result label \\\`…\\\`\` in its Notes).`);
        let night: NightInfo | null = null;
        let block = blocks.get(name);
        if (t.header.includes('Night report check')) {
          const scriptFolder = codeWords(cell(t.header, r, 'Script'))[0] ?? '';
          const often = cell(t.header, r, 'How often').trim().toLowerCase();
          night = {
            check: cell(t.header, r, 'Night report check').replace(/`/g, ''),
            kind: codeWords(cell(t.header, r, 'Kind'))[0] ?? 'night',
            folder: scriptFolder ? '{night_slot}' : '{repo_folder}',
            everyDays: often.startsWith('nightly') ? 1 : often.startsWith('weekly') ? 7 : 0,
          };
          if (!block && scriptFolder) {
            const template = blocks.get('a night check under checks');
            if (!template) throw new VaultError(`${where}: ${name} runs ${scriptFolder}, but there's no "#### a night check under checks" script.`);
            block = { lang: template.lang, text: template.text.replaceAll('{check_folder}', scriptFolder.replace(/^checks[\\/]/, '')) };
          }
        }
        if (!block) throw new VaultError(`${where}: ${name} has no "#### ${name}" script.`);
        if (block.lang !== 'bat' && block.lang !== 'sh') throw new VaultError(`${where}: ${name}'s script is fenced \`${block.lang}\`; the queue runs bat and sh.`);
        if (catalog.gates.has(name)) throw new VaultError(`${where}: ${name} is also a gate in ${catalog.gates.get(name)!.repo}.md.`);
        catalog.gates.set(name, { name, repo: repo.name, label, script: block.text, lang: block.lang, ...(block.sh !== undefined ? { sh: block.sh } : {}), patterns, night });
      }
    }
    for (const t of tables(lines, 'Group')) {
      for (const r of t.rows) {
        const [group] = codeWords(r[0]);
        const members = groupMembers(r[1] ?? '');
        const before = catalog.groups.get(group);
        if (before && before.join(',') !== members.join(',')) throw new VaultError(`${where}: the group ${group} is ${members.join(', ')} here and ${before.join(', ')} in another note.`);
        catalog.groups.set(group, members);
        if (!before) catalog.groupRepo.set(group, repo.name);
      }
    }
  }
  return catalog;
}

/** Names and groups, comma lists allowed, as gates in order (Resolve-GateNames). */
export function resolveGates(catalog: Catalog, names: string[]): string[] {
  const out: string[] = [];
  for (const part of names.flatMap((n) => n.split(',')).map((s) => s.trim()).filter(Boolean)) {
    if (catalog.groups.has(part)) out.push(...catalog.groups.get(part)!);
    else if (catalog.gates.has(part)) out.push(part);
    else throw new VaultError(`Unknown gate '${part}'. Gates: ${[...catalog.gates.keys()].join(', ')}. Groups: ${[...catalog.groups.keys()].join(', ')}.`);
  }
  for (const g of out) if (!catalog.gates.has(g)) throw new VaultError(`A group names the gate ${g}, which no repo note's ## Gates has.`);
  return out;
}

// ---------------------------------------------------------------- a stream's settings

export interface StreamSettings {
  file: string | null;
  name: string;
  repos: Record<string, string>;
  coDev: boolean;
  volumes: Record<string, string>;
  cpus: number;
  priority: number;
  repo: string;
  item: string;
  branch: string;
}

/** stream.json in `start` or a folder above it (Find-StreamFile). */
export function findStreamFile(start: string): string | null {
  if (!start) return null;
  if (start.endsWith('.json') && fs.existsSync(start)) return path.resolve(start);
  let dir = path.resolve(start);
  if (!fs.existsSync(dir)) throw new VaultError(`No such folder: ${start}`);
  for (;;) {
    const candidate = path.join(dir, 'stream.json');
    if (fs.existsSync(candidate)) return candidate;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function streamSettings(file: string | null, repos: Repo[] = listRepos()): StreamSettings {
  const s: StreamSettings = {
    file, name: 'master', repos: Object.fromEntries(repos.map((r) => [r.name, r.folder])), coDev: false,
    volumes: defaultVolumes(repos), cpus: loadOwner().machine.cpus_per_build, priority: 3, repo: '', item: '', branch: '',
  };
  if (!file) return s;
  const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  if (j.name) s.name = String(j.name);
  if (j.repos) for (const [k, v] of Object.entries(j.repos)) s.repos[k] = String(v);
  if ('honuwareCoDev' in j) s.coDev = !!j.honuwareCoDev;
  if (j.linuxVolumes) for (const [k, v] of Object.entries(j.linuxVolumes)) s.volumes[k] = String(v);
  if (j.cpus) s.cpus = Number(j.cpus);
  for (const k of ['repo', 'item', 'branch'] as const) if (j[k]) s[k] = String(j[k]);
  if (j.priority !== undefined && j.priority !== null) {
    const p = Number(j.priority);
    if (!Number.isInteger(p) || p < 1 || p > 5) throw new VaultError(`stream.json's priority must be 1 (Urgent) to 5 (Someday), not '${j.priority}': ${file}`);
    s.priority = p;
  }
  return s;
}

// ---------------------------------------------------------------- filling a script in

export const dockerPath = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\\/g, '/');

export function containerName(gate: string, stream: string): string {
  return `wq-${gate}-${stream}`.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-');
}

/** A CMakeCache.txt entry's value (NAME:TYPE=value), '' when there's no cache or no entry. */
export function cacheValue(cacheFile: string, name: string): string {
  if (!fs.existsSync(cacheFile)) return '';
  const m = fs.readFileSync(cacheFile, 'utf8').match(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:[A-Z]+=(.*?)\\r?$`, 'm'));
  return m ? m[1] : '';
}

export interface FillOptions {
  filter?: string;
  /** Program names running from the build folder (the caller asks the machine; tests pass them). */
  running?: string[];
  /** workstation_tools' folder where the script runs: a cloud slot's host's own copy (`<root>/workstation_tools`). */
  tools?: string;
  /**
   * The script runs on a cloud slot's host, whose CPU count isn't this machine's: {cpus} and {cpuset} take the
   * stream's cpus or the host's own (nproc), whichever is fewer. A c7i.2xlarge has 8, and docker refused
   * --cpuset-cpus=0-11 there (12/22).
   */
  onHost?: boolean;
  /**
   * A home machine's processors for each heavy job at once (hosts.ts machineLimits). Each job then takes its own
   * lane's (WST_QUEUE_LANE, from remote.ts): from 0 for all of them, three jobs would share a third of the machine.
   */
  cpusEach?: number;
}

/** Whether a cloud host can run the gate: it's written in `sh`, or has an `sh` block beside its `bat` one. */
export const runsInCloud = (gate: Pick<GateDef, 'lang' | 'sh'>): boolean => gate.lang === 'sh' || gate.sh !== undefined;

/**
 * The gate as a cloud slot runs it: its `sh` block (a gate written in `sh` only is that already). A gate with
 * only a `bat` block is refused there, as an item's Windows gates are (refuseOtherWindowsGates): the host is Linux.
 */
export function gateForCloud(gate: GateDef, host: string): GateDef {
  if (gate.lang === 'sh') return gate;
  if (gate.sh === undefined) throw new VaultError(`${gate.name} has only a bat script in ${gate.repo}.md § Gates, and this slot is on ${host}, which runs Linux: give its "#### ${gate.name}" a second, \`\`\`sh block to run it there.`);
  return { ...gate, script: gate.sh, lang: 'sh' };
}

/** A stream's settings as a host sees them: every repo folder and the stream file mapped (the cloud design 4.2). */
export function settingsOnHost(s: StreamSettings, map: (p: string) => string): StreamSettings {
  return { ...s, file: s.file ? map(s.file) : null, repos: Object.fromEntries(Object.entries(s.repos).map(([k, v]) => [k, map(v)])) };
}

/** A shell expression for the host's CPU count, at most `cpus`. */
export const hostCpus = (cpus: number): string => `$(( $(nproc) < ${cpus} ? $(nproc) : ${cpus} ))`;

/** A shell expression for a lane's own processors, `each` of them: 0-9 in the first lane, 10-19 in the second. */
const laneCpus = (each: number): string => `$(( (\${WST_QUEUE_LANE:-1} - 1) * ${each} ))-$(( \${WST_QUEUE_LANE:-1} * ${each} - 1 ))`;

/** A script line that starts the gate's own database, or names its host. */
const arrangesItsOwn = (line: string, variable: string): boolean => /wst-scratch-|GATE_TEST_DATABASES/.test(line) || (!!variable && line.includes(variable));

/**
 * What's wrong with a gate whose repo's tests are told their database server (`database_host_variable`) and whose script
 * runs them on a named Docker network, when owner.config has no `test_database`; '' when nothing is. Nothing then says
 * whether that network has a Postgres every gate shares, and the gate would test in it without a word.
 */
export function testDatabaseMissing(lines: string[], repo: { name: string; variable: string }): string {
  if (!repo.variable || lines.some((l) => arrangesItsOwn(l, repo.variable))) return '';
  const network = lines.map((l) => l.match(/^docker run (?!-d\b).*?--network[ =](?!(?:none|host|bridge)(?!\S))(\S+)/)?.[1]).find(Boolean);
  return network ? `${ownerFile()}: \`test_database\` is missing, and a gate of ${repo.name}'s runs its tests on the network ${network}: without it the gate gets no database of its own, and would test in one that other gates use too.` : '';
}

/**
 * Its own test database for every gate that could reach the shared one (12/23: creator_studio's server gate
 * stopped twice with "database test_creator_studio_linux is being accessed by other users", another slot's gate
 * having it open). A test program drops and makes its database by a fixed name, so two gates in one Postgres
 * stop each other. Each `docker run` on the shared network gets a throwaway Postgres beside it (test_databases.sh,
 * in memory, named for the gate's own container, so for its slot), is told to use it (the repo note's
 * `database_host_variable`), and the
 * script goes on with that run's exit code once the database is removed. A script that already starts its own
 * (`wst-scratch-`, ky-linux's eight) or names its host is left as written. This is a rule of the queue and not a
 * line of each repo note so that a gate written tomorrow can't leave it out.
 */
export function ownTestDatabase(lines: string[], lang: 'bat' | 'sh', database: TestDatabase | undefined, repo: { name: string; variable: string }): string[] {
  if (!database) {
    const missing = testDatabaseMissing(lines, repo);
    if (missing) throw new VaultError(missing);
    return lines;
  }
  if (lines.some((l) => arrangesItsOwn(l, repo.variable))) return lines;
  // The network the Postgres that is always running is on: a container on it can reach the database every gate would share.
  const shared = new RegExp(`--network ${database.network.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`);
  const reaches = (line: string): boolean => /^docker run (?!-d\b)/.test(line) && shared.test(line);
  if (lines.some(reaches) && !repo.variable) throw new VaultError(`${repo.name}.md: \`database_host_variable\` is missing, and a gate of ${repo.name}'s runs on ${database.network}: without the variable that names its database server, it would test in the database every gate shares.`);
  const name = 'wst-scratch-{container}';
  const quiet = lang === 'bat' ? '>nul' : '> /dev/null';
  const start = `docker run -d --rm --name ${name} --network ${database.network} --tmpfs /data:mode=777 -e POSTGRES_USER=docker -e POSTGRES_PASSWORD=docker -e GATE_SHARDS=1 -v "{tools_folder_docker}/queue/linux:/tools:ro" ${database.image} bash /tools/test_databases.sh ${quiet}`;
  const remove = `docker rm -f ${name} ${quiet} 2>&1`;
  return lines.flatMap((line) => {
    if (!reaches(line)) return [line];
    const run = line.replace(shared, (network) => `${network} -e ${repo.variable}=${name}`);
    // The last line of each gives what follows (or the script's caller) the gate's own exit code back.
    return lang === 'bat'
      ? [remove, start, run, 'set WST_SCRATCH_CODE=%ERRORLEVEL%', remove, 'cmd /c exit %WST_SCRATCH_CODE%']
      : [remove, start, run, 'wst_scratch_code=$?', remove, '(exit $wst_scratch_code)'];
  });
}

/**
 * The folder a gate's tests read beside the one its script mounts (gates.ts readBeside), read-only and where they look for it:
 * angular_gate.sh copies the project to /work, so `../server` is /server. A script that mounts it itself is left as written.
 */
export function mountReadBeside(lines: string[], folder: string | undefined): string[] {
  if (!folder || lines.some((l) => l.includes(`:/${folder}:ro`))) return lines;
  return lines.map((l) => l.replace(/^docker run (?!-d\b)(--rm )?/, (run) => `${run}-v "{repo_folder_docker}/${folder}:/${folder}:ro" `));
}

/**
 * A repo's own C++ gate also finds the hidden names that Windows refuses and GCC doesn't mention: those in an unnamed
 * namespace (12/26: one passed creator_studio's Linux gate and stopped its nightly Windows build). Each `docker run`
 * with a build volume at /build that runs a script of the repo's (/src or /repo) runs it through hidden_names.sh,
 * which does nothing more for a tree that isn't built with -Wshadow. The gates that run this repo's scripts (/tools)
 * are left as written: none of those builds asks for that warning. A rule of the queue, as ownTestDatabase is: no
 * repo note has to ask for it.
 */
export function hiddenNames(lines: string[]): string[] {
  return lines.map((line) => {
    if (!/^docker run (?!-d\b)/.test(line) || !/:\/build(?=\s)/.test(line) || !/ bash \/(?:src|repo)\/\S+\.sh/.test(line)) return line;
    const run = line.replace(/ bash (?=\/(?:src|repo)\/\S+\.sh)/, ' bash /tools/hidden_names.sh ');
    return /:\/tools(?=[:\s"])/.test(run) ? run : run.replace(/:\/build(?=\s)/, (mount) => `${mount} -v "{tools_folder_docker}/queue/linux:/tools:ro"`);
  });
}

/** The script with its placeholders filled in and the machine's rules applied; a placeholder with no value is an error. */
export function fillScript(catalog: Catalog, gate: GateDef, s: StreamSettings, o: FillOptions = {}): string {
  const note = catalog.notes.get(gate.repo)!;
  const tools = o.tools ?? toolsDir();
  const repoFolder = s.repos[gate.repo] ?? note.folder;
  const lib = note.library;
  if (s.coDev && !lib && s.repo === gate.repo) needLibraryOf(gate.repo);
  const libFolder = lib ? s.repos[lib.name] ?? '' : '';
  const define = !lib || !s.file ? '' : ` "-D${lib.unmerged.define}=${s.coDev ? dockerPath(libFolder) : ''}"`;
  const volumeKey = (): string => {
    const v = note.volumes;
    const codev = v.find((x) => x.endsWith('-codev'));
    const pinned = v.find((x) => x.endsWith('-pinned'));
    return codev && pinned ? (s.coDev ? codev : pinned) : v[0] ?? '';
  };
  const volume = (key: string): string => s.volumes[key] ?? (note.volumes.includes(key) ? key : '');
  const baseKey = (note.volumes[0] ?? '').replace(/-(pinned|codev)$/, '');
  const values: Record<string, string> = {
    repo_folder: repoFolder,
    repo_folder_docker: dockerPath(repoFolder),
    // The library an app builds on, at an unmerged branch in a co-dev slot. A note may name the two after it: {<label>_define}.
    library_folder_docker: dockerPath(libFolder),
    library_define: define,
    ...(lib ? { [`${lib.unmerged.label}_folder_docker`]: dockerPath(libFolder), [`${lib.unmerged.label}_define`]: define } : {}),
    codev_mounts: s.coDev && lib ? ` -v "${dockerPath(libFolder)}:${lib.unmerged.mount}" -e ${lib.unmerged.variable}=${lib.unmerged.mount}` : '',
    volume: volume(volumeKey()),
    asan_volume: volume(`${baseKey}-asan`),
    npm_cache_volume: volume('npm-cache'),
    npm_cache: volume('npm-cache'),
    cpus: o.onHost ? hostCpus(o.cpusEach ?? s.cpus) : String(s.cpus),
    cpuset: o.onHost && o.cpusEach ? laneCpus(o.cpusEach) : o.onHost ? `0-$((${hostCpus(s.cpus)} - 1))` : `0-${s.cpus - 1}`,
    stream: s.name,
    container: containerName(gate.name, s.name),
    tools_folder: tools,
    tools_folder_docker: dockerPath(tools),
    tools_linux_docker: o.tools ? `${dockerPath(tools)}/queue/linux` : dockerPath(path.join(tools, 'queue', 'linux')),
    filter_arg: o.filter ? ` --gtest_filter=${o.filter}` : '',
    // An Angular gate's filter: one spec file or a glob, its test step only (12/19: a stage ran Karma by hand to try one).
    karma_filter: o.filter ? ` -e "GATE_INCLUDE=${o.filter}"` : '',
    night_slot: s.file ? (o.tools ? s.file.replace(/[\\/][^\\/]+$/, '') : path.dirname(s.file)) : path.join(worktreeRoot(), note.shortName, 'b'),
  };
  // A repo with several builds (creator_studio) names the volume it means: {volume_creator_app} is its creator_app entry.
  for (const key of note.volumes) values[`volume_${key.replace(/-/g, '_')}`] = volume(key);
  // A "Filled with" cell that is one code span is a template of other placeholders (build_folder) or a value (vsdevcmd).
  for (const [key, filled] of note.placeholders) {
    if (key in values) continue;
    const m = filled.trim().match(/^`([^`]+)`$/);
    if (m) values[key] = m[1].replace(/\{([a-z_]+)\}/g, (_, k: string) => values[k] ?? `{${k}}`);
  }
  const missing = new Set<string>();
  const fill = (text: string): string => text.replace(/\{([a-z_]+)\}/g, (whole, k: string) => {
    if (k in values) return values[k];
    missing.add(k);
    return whole;
  });

  let lines = gate.script.split('\n');
  if (gate.lang === 'bat') {
    // Rule 1: a stream whose build folder's cache points at another checkout of its library reconfigures.
    if (s.file && lib && ['library', lib.unmerged.label].some((l) => gate.script.includes(`{${l}_define}`))) {
      const want = s.coDev ? dockerPath(libFolder) : '';
      const have = cacheValue(path.join(fill('{build_folder}'), 'CMakeCache.txt'), lib.unmerged.define);
      if (have !== want) lines = lines.filter((l) => !/^if exist ".*CMakeCache\.txt" goto configured$/.test(l));
    }
    // Rule 2: a program running from the build folder isn't linked (its file is in use).
    const running = o.running ?? [];
    const programs = lines.indexOf(':programs');
    if (programs >= 0 && running.length) {
      const out = lines.slice(0, programs + 1);
      for (let i = programs + 1; i < lines.length; i++) {
        const t = lines[i].match(/^cmake --build \. -j \{cpus\} --target (\S+)$/);
        if (t && running.includes(t[1])) {
          out.push(`echo STEP ${t[1]} skipped running from this build folder`);
          i += 3;
        } else out.push(lines[i]);
      }
      lines = out;
    }
  }
  const text = fill(ownTestDatabase(hiddenNames(mountReadBeside(lines, note.beside.get(gate.name)?.mount)), gate.lang, loadOwner().test_database, { name: gate.repo, variable: note.databaseHostVariable }).join('\n'));
  if (missing.size) throw new VaultError(`${gate.repo}.md: ${gate.name}'s script uses ${[...missing].map((m) => `{${m}}`).join(', ')}, which nothing fills in.`);
  return text;
}

/** The record-night folder of a night gate, filled in. */
export function nightFolder(catalog: Catalog, gate: GateDef, s: StreamSettings): string {
  return gate.night ? fillScript(catalog, { ...gate, script: gate.night.folder, lang: 'sh' }, s) : '';
}
