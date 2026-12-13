// The `checks` option for startWalkthrough, from the environment the walkthrough stage gives a walkthrough
// script (WALK_PLAYWRIGHT, WALK_SLOT, WALK_REPO, WALK_ITEM), so a script says it in one line:
//
//   const { checksFromEnvironment } = await import(process.env.WALK_CHECKS);
//   const walk = await startWalkthrough({ chromium, webkit, out: process.env.WALK_OUT,
//                                         checks: await checksFromEnvironment({ walkthrough: 'site-tour' }) });
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { mailPorts, readStreamFile, MAIL_HOST } from '../../streams/slot-mail.mts';
import { parseTheme } from './theme.mts';
import { readPhrases } from './phrases.mts';
import type { PlatformOptions } from './capture.mts';

export interface ChecksFromEnvironmentOptions {
  /** The walkthrough's own name: the folder its baselines live in. Defaults to the work item's name. */
  walkthrough?: string;
  /** cspell over what the item changed: the base branch to compare with (default master); false to skip. */
  spellingBase?: string | false;
  env?: Record<string, string | undefined>;
  /** Site-wide checks the script asks for itself (the environment adds to them). */
  platform?: PlatformOptions;
}

/** ui/node_modules/playwright/index.mjs -> the ui folder. */
export function uiFolderFromPlaywright(playwrightModule: string): string {
  const file = playwrightModule.startsWith('file:') ? fileURLToPath(playwrightModule) : playwrightModule;
  return dirname(dirname(dirname(file)));
}

export async function checksFromEnvironment(options: ChecksFromEnvironmentOptions = {}): Promise<Record<string, unknown>> {
  const env = options.env ?? process.env;
  if (!env.WALK_PLAYWRIGHT) throw new Error('WALK_PLAYWRIGHT isn\'t set: set it as the walkthrough prompt\'s step 6 says.');
  const uiFolder = uiFolderFromPlaywright(env.WALK_PLAYWRIGHT);
  const checks: Record<string, unknown> = { uiFolder };
  const repo = env.WALK_REPO ?? '';
  const walkthrough = options.walkthrough ?? env.WALK_ITEM ?? '';
  if (repo && walkthrough) checks.baselines = { repo, walkthrough };
  if (env.WALK_SLOT && existsSync(join(env.WALK_SLOT, 'stream.json'))) {
    const stream = readStreamFile(env.WALK_SLOT);
    // A repo with no server (its stream.json has no `server`) sends no mail, so there's no Mailpit to read.
    if (stream.server) checks.mailpit = { web: `http://${MAIL_HOST}:${mailPorts(stream.slot).web}` };
    if (options.spellingBase !== false && repo) {
      checks.spelling = { repoFolder: env.WALK_SLOT, base: options.spellingBase ?? 'master', repo };
    }
  }
  Object.assign(checks, platformFromEnvironment(env, options.platform));
  return checks;
}

/**
 * The 6d.3 and 6d.4 options from the environment: WALK_THEME (a theme file: see theme.mts) turns on the
 * theme check, WALK_SECOND_STUDIO=1 the inline style and studio phrase checks (phrases from
 * checks\house-rules\studio-phrases.txt, or WALK_PHRASES), WALK_KEYBOARD=1 and WALK_TEXT200=1 those two,
 * and WALK_TIMEZONE / WALK_LOCALE the time zone and language run. `base` is what the script itself asks for.
 */
export function platformFromEnvironment(env: Record<string, string | undefined>, base: PlatformOptions = {}): Record<string, unknown> {
  const platform: PlatformOptions = { ...base };
  if (env.WALK_THEME && !platform.theme) platform.theme = parseTheme(JSON.parse(readFileSync(env.WALK_THEME, 'utf8')));
  if (env.WALK_SECOND_STUDIO === '1') {
    platform.inlineStyle ??= true;
    platform.phrases ??= readPhrases(env.WALK_PHRASES);
  }
  if (env.WALK_KEYBOARD === '1') platform.keyboard = true;
  if (env.WALK_TEXT200 === '1') platform.text200 = true;
  const out: Record<string, unknown> = {};
  if (env.WALK_TIMEZONE || env.WALK_LOCALE) {
    out.contextOptions = { ...(env.WALK_TIMEZONE ? { timezoneId: env.WALK_TIMEZONE } : {}), ...(env.WALK_LOCALE ? { locale: env.WALK_LOCALE } : {}) };
    if (env.WALK_LOCALE) platform.locale = env.WALK_LOCALE;
  }
  if (Object.keys(platform).length) out.platform = platform;
  return out;
}
