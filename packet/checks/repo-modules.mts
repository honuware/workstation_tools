// Loads what the repo under test already has (plan 6b.4: "loaded from the repo under test
// when it has them"): the mobile audit's layout checks and its viewports.
//
// Both are TypeScript with erasable types. node:module's stripTypeScriptTypes turns them into
// plain JavaScript, so the kit needs nothing from the repo's build.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fromAuditViewport, buildSizes } from './sizes.mts';
import type { CaptureSize } from './sizes.mts';
import type { Finding } from './findings.mts';

export const LAYOUT_CHECKS_PATH = join('e2e', 'mobile-audit', 'layout-checks.ts');
export const VIEWPORTS_PATH = join('e2e', 'mobile-audit', 'viewports.ts');

/** The repo's layout-checks.ts as JavaScript text defining `layoutChecks`, or null when it has none. */
export function loadLayoutChecksSource(uiFolder: string): string | null {
  const file = join(uiFolder, LAYOUT_CHECKS_PATH);
  if (!existsSync(file)) return null;
  return stripExports(stripTypeScriptTypes(readFileSync(file, 'utf8')));
}

function stripExports(js: string): string {
  return js.replace(/^export\s+/gm, '');
}

export interface LayoutCheckOptions {
  minTapTarget: number;
  minInputFontPx: number;
  checkInputFont: boolean;
  ignore: string[];
}

/** The JavaScript expression that runs the repo's `layoutChecks(options)` in the page. */
export function layoutChecksExpression(source: string, options: LayoutCheckOptions): string {
  return `(() => { ${source}\nreturn layoutChecks; })()(${JSON.stringify(options)})`;
}

/** Runs the repo's layout checks in `page`. `[]` and a note when the repo has none. */
export async function runLayoutChecks(page: any, source: string, options: LayoutCheckOptions): Promise<{ viewportWidth: number; findings: Finding[] }> {
  const result = await page.evaluate(layoutChecksExpression(source, options));
  const findings: Finding[] = (result.findings as any[]).map((f) => ({
    source: 'layout',
    kind: f.kind,
    severity: f.severity,
    selector: f.selector,
    detail: `${f.detail}${f.component && f.component !== '(none)' ? ` [${f.component}]` : ''}`,
  }));
  return { viewportWidth: result.viewportWidth, findings };
}

/** The repo's viewports.ts sizes (with its userAgentFor), or the built-in copy of the audit's seven. */
export async function loadSizes(uiFolder?: string): Promise<CaptureSize[]> {
  const file = uiFolder ? join(uiFolder, VIEWPORTS_PATH) : '';
  if (!file || !existsSync(file)) return buildSizes();
  const js = stripExports(stripTypeScriptTypes(readFileSync(file, 'utf8'))) + '\nexport { VIEWPORTS, userAgentFor };';
  const module = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
  const sizes: CaptureSize[] = module.VIEWPORTS.map((v: Record<string, unknown>) => fromAuditViewport(v, module.userAgentFor(v)));
  return buildSizes(sizes);
}
