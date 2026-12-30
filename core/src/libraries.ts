// The libraries the owner's apps build on, from the repo notes. A library's note has `library: true` and `used_by`, the
// repos that build on it. One whose apps can also build on an unmerged branch of it (co-dev) says how in five more:
//   library_label       what a gate's result line calls it, and the word its log's source line starts with, in capitals
//   unmerged_define     the CMake option that points a Windows build at a checkout of it
//   unmerged_mount      where a Linux build's container finds that checkout
//   unmerged_variable   the environment variable that names that place there
//   pin_pattern, pin_files   the lines of an app's code that name the commit it builds with, and the files they're in
// An app with no such library waits until what it depends on has merged.
//
// A work item's `honuware_branch` and stream.json's `honuwareCoDev` are the library branch an item builds on, whichever
// library that is. They keep the names they were first given: every note and slot already has them, and the version
// before this one, which must be able to go on from the same notes, reads no others.
import path from 'node:path';
import type { Repo } from './items.ts';
import { getRepo, listRepos } from './items.ts';
import { workVault } from './paths.ts';
import { VaultError } from './vault.ts';

export interface CoDevLibrary extends Repo { unmerged: NonNullable<Repo['unmerged']> }

/** Every library: work in one is seen through the apps that use it. */
export const libraries = (repos: Repo[] = listRepos()): Repo[] => repos.filter((r) => r.library);
export const isLibrary = (name: string, repos: Repo[] = listRepos()): boolean => libraries(repos).some((r) => r.name === name);

/** The libraries an app can build on before they merge. */
export const coDevLibraries = (repos: Repo[] = listRepos()): CoDevLibrary[] => libraries(repos).filter((r): r is CoDevLibrary => !!r.unmerged);
export const isCoDevLibrary = (name: string, repos: Repo[] = listRepos()): boolean => coDevLibraries(repos).some((r) => r.name === name);

/** The library `app` builds on and can take unmerged, or undefined. A repo has one at most (reponotes.ts holds the notes to it). */
export const libraryOf = (app: string, repos: Repo[] = listRepos()): CoDevLibrary | undefined => coDevLibraries(repos).find((r) => r.usedBy.includes(app));

/** The same, where an item or a slot already builds on a library branch: with none in the notes, that can't be right. */
export function needLibraryOf(app: string): CoDevLibrary {
  const lib = libraryOf(app);
  if (!lib) throw new VaultError(`${app} builds on a library's branch, and no note in ${path.join(workVault(), 'Repos')} has \`library: true\`, \`used_by\` with ${app} in it, and the \`unmerged_…\` properties that say how.`);
  return getRepo(lib.name) as CoDevLibrary;
}

/** The library whose name a gate's log and result use: the repo's own when it is one, else the one it builds on. */
export const labelFor = (repo: string, repos: Repo[] = listRepos()): string => (coDevLibraries(repos).find((r) => r.name === repo) ?? libraryOf(repo, repos))?.unmerged.label ?? '';
