// The add-on packs: what fits one owner's product and nobody else's, each named in packs\<name>\pack.json with the files
// it's made of. A pack is off unless owner.config's `packs` names it, and what belongs to one that's off refuses to run
// (or, inside a walkthrough, adds nothing). The files stay in the folders they've always been in, as the repo notes'
// scripts name them there.
import fs from 'node:fs';
import path from 'node:path';
import { loadOwner, OwnerError } from './owner.ts';

export interface Pack {
  name: string;
  about: string;
  /** Files and folders (ending in `/`) of workstation_tools, with `/`. */
  files: string[];
}

export const packsFolder = (): string => path.join(import.meta.dirname, '..', '..', 'packs');

export function listPacks(): Pack[] {
  return fs.readdirSync(packsFolder(), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
    .map((name) => ({ name, ...(JSON.parse(fs.readFileSync(path.join(packsFolder(), name, 'pack.json'), 'utf8')) as Omit<Pack, 'name'>) }));
}

/** The pack a file of this repo belongs to. */
export function packOf(file: string, packs = listPacks()): string {
  const f = file.replace(/\\/g, '/');
  return packs.find((p) => p.files.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x)) || f.startsWith(`packs/${p.name}/`))?.name ?? '';
}

/** What's wrong with owner.config's `packs`, or ''. */
export function packsProblem(): string {
  const names = listPacks().map((p) => p.name);
  const unknown = loadOwner().packs.find((p) => !names.includes(p));
  return unknown === undefined ? '' : `\`packs\` names '${unknown}', which isn't one: ${names.join(', ')}`;
}

export function packOn(name: string): boolean {
  const owner = loadOwner();
  const problem = packsProblem();
  if (problem) throw new OwnerError(`${owner.file}: ${problem}.`);
  return owner.packs.includes(name);
}

/** For the start of a program that belongs to a pack. */
export function requirePack(name: string, what: string): void {
  if (!packOn(name)) throw new OwnerError(`${what} is part of the pack '${name}', which is off. To turn it on, add "${name}" to \`packs\` in ${loadOwner().file}.`);
}
