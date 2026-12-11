// Accessibility (plan 6b.4): axe-core through @axe-core/playwright, loaded from the repo under
// test (ui/node_modules). The kit has no npm packages of its own.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Finding, Severity } from './findings.mts';

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

export function loadAxeBuilder(uiFolder: string): any {
  const require = createRequire(join(uiFolder, 'package.json'));
  try {
    const module = require('@axe-core/playwright');
    return module.default ?? module.AxeBuilder ?? module;
  } catch (error) {
    throw new Error(`No @axe-core/playwright in ${uiFolder}\\node_modules (npm install --save-dev @axe-core/playwright there): ${(error as Error).message}`);
  }
}

export function axeSeverity(impact: string | null | undefined): Severity {
  return impact === 'critical' || impact === 'serious' ? 'error' : 'warning';
}

/** axe's violations as findings: one per rule per element, so each one names where to look. */
export function axeFindings(violations: any[]): Finding[] {
  const out: Finding[] = [];
  for (const v of violations) {
    const nodes: any[] = v.nodes?.length ? v.nodes : [{ target: [] }];
    for (const node of nodes.slice(0, 5)) {
      out.push({
        source: 'axe', kind: v.id, severity: axeSeverity(v.impact),
        selector: (node.target ?? []).join(' '),
        detail: `${v.help} (${v.impact ?? 'minor'})`,
      });
    }
  }
  return out;
}

export async function runAxe(page: any, uiFolder: string): Promise<Finding[]> {
  const AxeBuilder = loadAxeBuilder(uiFolder);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return axeFindings(results.violations);
}
