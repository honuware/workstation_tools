// The `checks` option for startWalkthrough, from the environment packet.ps1 gives a walkthrough
// script (WALK_PLAYWRIGHT, WALK_SLOT, WALK_REPO, WALK_ITEM), so a script says it in one line:
//
//   const { checksFromEnvironment } = await import(process.env.WALK_CHECKS);
//   const walk = await startWalkthrough({ chromium, webkit, out: process.env.WALK_OUT,
//                                         checks: await checksFromEnvironment({ walkthrough: 'site-tour' }) });
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { mailPorts, readStreamFile, MAIL_HOST } from '../../streams/slot-mail.mts';

export interface ChecksFromEnvironmentOptions {
  /** The walkthrough's own name: the folder its baselines live in. Defaults to the work item's name. */
  walkthrough?: string;
  /** cspell over what the item changed: the base branch to compare with (default master); false to skip. */
  spellingBase?: string | false;
  env?: Record<string, string | undefined>;
}

/** ui/node_modules/playwright/index.mjs -> the ui folder. */
export function uiFolderFromPlaywright(playwrightModule: string): string {
  const file = playwrightModule.startsWith('file:') ? fileURLToPath(playwrightModule) : playwrightModule;
  return dirname(dirname(dirname(file)));
}

export async function checksFromEnvironment(options: ChecksFromEnvironmentOptions = {}): Promise<Record<string, unknown>> {
  const env = options.env ?? process.env;
  if (!env.WALK_PLAYWRIGHT) throw new Error('WALK_PLAYWRIGHT isn\'t set: run the walkthrough through packet.ps1 -Run.');
  const uiFolder = uiFolderFromPlaywright(env.WALK_PLAYWRIGHT);
  const checks: Record<string, unknown> = { uiFolder };
  const repo = env.WALK_REPO ?? '';
  const walkthrough = options.walkthrough ?? env.WALK_ITEM ?? '';
  if (repo && walkthrough) checks.baselines = { repo, walkthrough };
  if (env.WALK_SLOT && existsSync(join(env.WALK_SLOT, 'stream.json'))) {
    const stream = readStreamFile(env.WALK_SLOT);
    checks.mailpit = { web: `http://${MAIL_HOST}:${mailPorts(stream.slot).web}` };
    if (options.spellingBase !== false && repo) {
      checks.spelling = { repoFolder: env.WALK_SLOT, base: options.spellingBase ?? 'master', repo };
    }
  }
  return checks;
}
