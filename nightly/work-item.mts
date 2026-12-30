// A work item made by a script: the vault's Templates\Work item.md with its title, Plan and Touches
// lines filled in, its properties set (YAML quoted only where needed), the note in Queued\, and a
// line in Work items.md under its project's heading. Written beside and then moved, so Obsidian
// never reads half a note.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type YamlValue = string | number | boolean | null | string[];

/** A YAML scalar, quoted only when YAML would read it as something else. */
export function yamlScalar(value: string | number | boolean | null): string {
  if (value === null) return '';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const s = value;
  if (s === '') return '""';
  const needsQuotes = /^[\s[\]{}"'*&!|>%@`#,?:-]/.test(s) || /:\s|\s#|:$/.test(s) || s !== s.trim() || /^(true|false|yes|no|null|~)$/.test(s);
  return needsQuotes ? `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : s;
}

export function yamlLines(key: string, value: YamlValue): string[] {
  if (Array.isArray(value)) return value.length ? [`${key}:`, ...value.map((v) => `  - ${yamlScalar(v)}`)] : [`${key}: []`];
  const scalar = yamlScalar(value);
  return [scalar === '' ? `${key}:` : `${key}: ${scalar}`];
}

/** A key's lines replaced where they are, a new key added at the end. */
export function setFrontmatter(text: string, values: Record<string, YamlValue>): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const match = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text);
  const lines = match ? match[1].split(/\r?\n/) : [];
  const body = match ? text.slice(match[0].length) : text;
  for (const [key, value] of Object.entries(values)) {
    const next = yamlLines(key, value);
    const start = lines.findIndex((l) => new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\s|$)`).test(l));
    if (start < 0) { lines.push(...next); continue; }
    let end = start + 1;
    while (end < lines.length && (/^\s+\S/.test(lines[end]) || /^-(\s|$)/.test(lines[end]))) end++;
    lines.splice(start, end - start, ...next);
  }
  return `---${nl}${lines.join(nl)}${nl}---${nl}${body}`;
}

/** A new item's line in Work items.md: `- [[Queued/<name>|<name>]] · Queued` under `## <project>`. */
export function addMasterListLine(text: string, name: string, folder: string, state: string, project: string): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const link = `[[${folder.replace(/\\/g, '/')}/${name}|${name}]]`;
  const line = `- ${link} · ${state}`;
  const lines = text.split(/\r?\n/);
  if (lines.some((l) => l.includes(`/${name}|`) || l.includes(`[[${name}]]`))) return text;
  const heading = `## ${project || 'Other'}`;
  const at = lines.findIndex((l) => l.trim() === heading);
  if (at < 0) {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push('', heading, line, '');
    return lines.join(nl);
  }
  let end = at + 1;
  while (end < lines.length && !/^#/.test(lines[end])) end++;
  let insert = end;
  while (insert > at + 1 && lines[insert - 1].trim() === '') insert--;
  lines.splice(insert, 0, line);
  return lines.join(nl);
}

export function writeNote(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.partial`, text, 'utf8');
  renameSync(`${path}.partial`, path);
}

export interface NewItem {
  vault: string;
  name: string;
  project: string; // the project note's name: Knotty Yoga
  repo: string; // the repo note's name: knottyyoga
  priority: string; // 2 High
  plan: string; // replaces the template's **Plan:** line
  touches: string; // replaces its **Touches:** line
  body: string; // a section put before "## What I did and why"
  queued: Date;
}

export function localTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

/** The note's text, from the vault's template. */
export function workItemText(item: NewItem, template: string): string {
  let text = template.replace(/^﻿/, '').split('{{title}}').join(item.name);
  text = text.replace(/^\*\*Plan:\*\*.*$/m, () => item.plan).replace(/^\*\*Touches:\*\*.*$/m, () => item.touches);
  text = text.replace(/^## What I did and why/m, () => `${item.body.trimEnd()}\n\n## What I did and why`);
  // signed_off is written whatever the template says: Agent Work has no Templates\Work item.md, so the bare fallback
  // had none, and the 12/19 and 12/20 nightly items reached For you with no box for the owner to tick (12/21).
  return setFrontmatter(text, {
    fileClass: 'Work item', project: `[[${item.project}]]`, repo: `[[${item.repo}]]`, priority: item.priority, status: 'queued',
    queued: localTime(item.queued), signed_off: false,
  });
}

/** An unfinished item whose name starts with `prefix` (in Queued, Active or For you), or undefined. */
export function openItem(vault: string, prefix: string): string | undefined {
  for (const folder of ['Queued', 'Active', 'For you']) {
    const dir = join(vault, folder);
    if (!existsSync(dir)) continue;
    const hit = readdirSync(dir).find((f) => f.endsWith('.md') && f.startsWith(prefix));
    if (hit) return hit.slice(0, -3);
  }
  return undefined;
}

/** Makes the item in Queued\ and lists it in Work items.md. Returns the note's path. */
export function createWorkItem(item: NewItem): string {
  const templatePath = join(item.vault, 'Templates', 'Work item.md');
  const template = existsSync(templatePath) ? readFileSync(templatePath, 'utf8') : '---\nfileClass: Work item\n---\n# {{title}}\n\n**Plan:**\n\n**Touches:**\n\n## What I did and why\n';
  const path = join(item.vault, 'Queued', `${item.name}.md`);
  if (existsSync(path)) throw new Error(`There's already a work item called ${item.name}.`);
  writeNote(path, workItemText(item, template));
  const list = join(item.vault, 'Work items.md');
  const listText = existsSync(list) ? readFileSync(list, 'utf8') : '# Work items\n';
  writeNote(list, addMasterListLine(listText, item.name, 'Queued', 'Queued', item.project));
  return path;
}
