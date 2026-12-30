// The first owner's own configuration (owners/first-owner), and what the kernel makes of it: every gate's command,
// every slot, the folders, the slots' stream.json, the host's folder pairs, the result lines and each stage's brief.
// `asItWas.json` beside this file is the same description, made by the kernel from before the owner's details moved
// into owner.config and the repo notes (7a12963): first-owner.test.ts holds the two to be equal. The old kernel read
// these same notes, new properties and all, so it also shows that going back needs no note changed.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadWorkflow } from '../definitions.ts';
import { fillScript, gateForCloud, loadGates, nightFolder, resolveGates, runsInCloud, streamSettings } from '../gatedefs.ts';
import { formatGateResult, readGateLog } from '../gatelog.ts';
import { gateCoverage } from '../gates.ts';
import { loadHosts, pathPairs, withSessionManagerPlugin } from '../hosts.ts';
import { getItem, getRepo, listRepos, slotPlace } from '../items.ts';
import { labelFor } from '../libraries.ts';
import { promptOf } from '../merge-batch.ts';
import { toolsDir, workflowDir, worktreeRoot } from '../paths.ts';
import { buildPrompt, writeStreamJson } from '../sessions.ts';
import { coveredByRule } from '../signoff.ts';
import { asList, asString, readNote } from '../vault.ts';

export const FIRST_OWNER = path.join(import.meta.dirname, '..', '..', '..', 'owners', 'first-owner');

/** The names of the first owner's own things, read from their configuration: repos, library, images, volumes, database. */
export function firstOwnersNames(): string[] {
  const owner = JSON.parse(fs.readFileSync(path.join(FIRST_OWNER, 'owner.config'), 'utf8')) as { test_database: { network: string; container: string }; slot_env: Record<string, string> };
  const names = new Set([owner.test_database.network, owner.test_database.container, ...Object.keys(owner.slot_env)]);
  for (const f of fs.readdirSync(path.join(FIRST_OWNER, 'Repos'))) {
    const { props } = readNote(path.join(FIRST_OWNER, 'Repos', f));
    const name = f.replace(/\.md$/, '');
    // This repo's own name is every owner's.
    if (name !== 'workstation_tools') names.add(name);
    for (const k of ['library_label', 'unmerged_define', 'unmerged_mount', 'unmerged_variable', 'database_host_variable']) if (asString(props[k])) names.add(asString(props[k]));
    for (const v of asList(props.volume_names)) for (const part of v.split('=')) names.add(part.trim());
    for (const v of asList(props.cloud_images)) names.add(v.split('=')[0].trim());
  }
  return [...names].filter((n) => n.length > 3);
}

/** A state folder and a vault with a first owner's notes in them, and the kernel pointed at both. No folder of theirs is set here: those come from owner.config. */
export function firstOwnerWorld(): { root: string; vault: string; state: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-first-owner-'));
  const vault = path.join(root, 'Agent Work');
  const state = path.join(root, 'state');
  for (const d of ['Projects', 'Repos', 'Hosts']) fs.cpSync(path.join(FIRST_OWNER, d), path.join(vault, d), { recursive: true });
  for (const d of ['Queued', 'Active', 'For you', 'Completed', 'Findings', 'media']) fs.mkdirSync(path.join(vault, d), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.copyFileSync(path.join(FIRST_OWNER, 'owner.config'), path.join(state, 'owner.config'));
  for (const k of ['WORKSTATION_WORKTREE_ROOT', 'WST_WORKFLOW_DIR', 'WST_ITEM', 'WST_STAGE', 'WST_RUN', 'WST_CLAIM', 'WST_CHECK', 'WST_SESSION_MANAGER_PLUGIN']) delete process.env[k];
  Object.assign(process.env, { WORKSTATION_WORK_VAULT: vault, WORKSTATION_TOOLS_STATE: state, WST_OWNER_CONFIG: '', WST_NO_START: '1', WST_NOW: '2026-12-30T10:00:00' });
  return { root, vault, state };
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The stages of each kind of item, so that no brief is made for a stage its repo never has. */
const BRIEFS: { item: string; repo: string; project: string; props: Record<string, string>; walks: '' | 'walkthrough' | 'walkthrough-app' }[] = [
  { item: 'Beta 1', repo: 'knottyyoga', project: 'Knotty Yoga', props: { honuware_branch: 'claude/hw/beta-1' }, walks: 'walkthrough' },
  { item: 'Beta 2', repo: 'communityfinder', project: 'CommunityFinder', props: {}, walks: 'walkthrough' },
  { item: 'Video 1', repo: 'creator_studio', project: 'Video platform', props: {}, walks: 'walkthrough-app' },
  { item: 'Library 1', repo: 'server_components', project: 'honuware', props: {}, walks: '' },
  { item: 'Tools 1', repo: 'workstation_tools', project: 'workstation_tools', props: { finding: '[[A finding]]' }, walks: '' },
];

export interface Described {
  folders: Record<string, string>;
  slots: Record<string, unknown>;
  gates: Record<string, string>;
  streams: Record<string, unknown>;
  hosts: Record<string, unknown>;
  results: Record<string, string>;
  byRule: Record<string, boolean>;
  covers: Record<string, string[]>;
  briefs: Record<string, string>;
}

/** What the kernel makes of the notes and owner.config, with this checkout's and the temporary folders' names taken out and every separator a `/`. */
export function describeSystem(w: { root: string; vault: string; state: string }, keepText?: (name: string, text: string, prompt: string) => void): Described {
  const plain = (text: string): string => {
    let t = text.replace(/\r\n/g, '\n').replace(/\\/g, '/').replace(/\/\/+/g, '/');
    // Only a whole folder name: the gate's checkout is /work, which is also how /workstation_tools starts.
    for (const [folder, name] of [[w.root, '{root}'], [toolsDir(), '{tools}']]) {
      t = t.replace(new RegExp(`(?<![\\w.-])${folder.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), () => name);
    }
    return t;
  };
  const plainAll = <T>(value: T): T => JSON.parse(plain(JSON.stringify(value).replace(/\\\\/g, '/'))) as T;
  const out: Described = { folders: {}, slots: {}, gates: {}, streams: {}, hosts: {}, results: {}, byRule: {}, covers: {}, briefs: {} };

  out.folders.worktrees = plain(worktreeRoot());
  out.folders.plugin = plain(String(withSessionManagerPlugin({ Path: 'C:\\Windows' }, { platform: 'win32', exists: () => true }).Path));
  const repos = listRepos();
  for (const r of repos) {
    out.folders[r.name] = plain(r.folder);
    for (let i = 0; i < 'abcdefgh'.length; i++) out.slots[`${r.name} ${'abcdefgh'[i]}`] = plainAll(slotPlace(r, 'abcdefgh'[i]));
    out.covers[r.name] = [...gateCoverage(r.name)].map(([gate, paths]) => `${gate}: ${paths.join(', ')}`);
  }

  const catalog = loadGates();
  const streams: Record<string, string> = {};
  for (const [name, coDev] of [['pinned', false], ['codev', true]] as const) {
    streams[name] = path.join(w.root, `${name}.json`);
    fs.writeFileSync(streams[name], JSON.stringify({
      name: 'a', slot: 'a', honuwareCoDev: coDev, cpus: 12,
      repos: Object.fromEntries(repos.map((r) => [r.name, `C:\\Users\\mason\\wt\\${r.shortName}\\a`])),
      linuxVolumes: { 'knottyyoga-pinned': 'ky-pinned-a', 'knottyyoga-codev': 'ky-codev-a' },
    }));
  }
  for (const gate of catalog.gates.values()) {
    // The two of a replay's own, which `wst replay` fills in before the rest.
    const whole = { ...gate, script: gate.script.replace(/\{replay_\w+\}/g, 'x'), ...(gate.sh ? { sh: gate.sh.replace(/\{replay_\w+\}/g, 'x') } : {}) };
    for (const [name, file] of [['no stream', null], ...Object.entries(streams)] as [string, string | null][]) {
      const s = streamSettings(file);
      out.gates[`${gate.name}, ${name}`] = plain(fillScript(catalog, whole, s, { filter: 'SomeTest.*' }));
      if (runsInCloud(whole)) out.gates[`${gate.name}, ${name}, on a host`] = plain(fillScript(catalog, gateForCloud(whole, 'cloud-1'), s, { tools: '/home/ubuntu/workstation_tools', onHost: true }));
    }
    if (gate.night) out.gates[`${gate.name}, its night folder`] = plain(nightFolder(catalog, gate, streamSettings(null)));
    for (const log of ['app_linux_pass.log', 'gtest_windows_fail.log', 'gtest_windows_pass.log', 'karma_linux_pass.log', 'vitest_linux_pass.log']) {
      const text = fs.readFileSync(path.join(toolsDir(), 'tests', 'fixtures', log), 'utf8');
      // A repo that builds on no library never prints which one it built with, as that log does.
      if (log === 'app_linux_pass.log' && !labelFor(gate.repo)) continue;
      out.results[`${gate.name}, ${log}`] = formatGateResult(gate.label, readGateLog(text, gate.patterns));
      if (labelFor(gate.repo)) out.results[`${gate.name}, ${log}, co-dev`] = formatGateResult(gate.label, readGateLog(`${text}\nHONUWARE local /honuware\n`, gate.patterns));
    }
  }
  for (const [group, members] of catalog.groups) out.gates[`group ${group}`] = resolveGates(catalog, members).join(', ');

  // The items, one of each kind of repo, and each one's brief at every stage it can have.
  const template = fs.readFileSync(path.join(workflowDir(), 'templates', 'Work item.md'), 'utf8').replace(/\r\n/g, '\n');
  const doc = path.join(w.root, 'Plan.md');
  fs.writeFileSync(doc, '# A plan\n\n## Phase 1\n\nA change.\n');
  for (const b of BRIEFS) {
    const props: Record<string, string> = {
      project: `"[[${b.project}]]"`, repo: `"[[${b.repo}]]"`, doc: JSON.stringify(doc), phase: 'Phase 1', status: 'active', stage: 'build', slot: 'b', branch: 'claude/x/y',
      base: 'master', base_commit: 'abc1234', ...Object.fromEntries(Object.entries(b.props).map(([k, v]) => [k, JSON.stringify(v)])),
    };
    let text = template.replaceAll('{{title}}', b.item);
    for (const [k, v] of Object.entries(props)) text = new RegExp(`^${k}:.*$`, 'm').test(text) ? text.replace(new RegExp(`^${k}:.*$`, 'm'), () => `${k}: ${v}`) : text.replace('---\n', () => `---\n${k}: ${v}\n`);
    fs.writeFileSync(path.join(w.vault, 'Active', `${b.item}.md`), text);
  }
  const workflow = loadWorkflow();
  for (const b of BRIEFS) {
    const item = getItem(b.item);
    out.byRule[b.item] = coveredByRule(item);
    for (const def of workflow.stages.values()) {
      const prompt = promptOf(def, item);
      if (/^walkthrough/.test(prompt) && prompt !== b.walks) continue;
      for (const host of [undefined, loadHosts()[0]]) {
        // What a stage's own caller adds (a batch, a finding's text) is named by the refusal, and filled in with its name.
        const extra: Record<string, string> = { base_now: 'def5678' };
        for (let tries = 0; ; tries++) {
          try {
            const text = plain(buildPrompt(def, item, path.join(w.root, 'run'), extra, host));
            const name = `${def.name}, ${b.repo}${host ? ', on a host' : ''}`;
            keepText?.(name, text, prompt);
            out.briefs[name] = sha(text);
            break;
          } catch (e) {
            const holes = [...(e as Error).message.matchAll(/`?\{(\w+)\}`?/g)].map((m) => m[1]);
            if (!holes.length || tries > 2) throw e;
            for (const h of holes) extra[h] = `(${h})`;
          }
        }
      }
    }
  }

  // Each repo's stream.json, in worktrees of this world's own: the real ones are never written.
  process.env.WORKSTATION_WORKTREE_ROOT = path.join(w.root, 'wt');
  for (const b of BRIEFS) out.streams[b.repo] = plainAll(JSON.parse(fs.readFileSync(writeStreamJson(getItem(b.item), getRepo(b.repo), 'b'), 'utf8')));
  delete process.env.WORKSTATION_WORKTREE_ROOT;
  for (const h of loadHosts()) out.hosts[h.name] = plainAll({ slots: [...h.slots], pairs: pathPairs(h).map((p) => plain(`${p.local} = ${p.remote}`)).sort() });
  return out;
}
