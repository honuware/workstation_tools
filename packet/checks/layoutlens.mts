// LayoutLens's keyless layout scan (plan 6b.4, your note under P4).
//
// LayoutLens is a third-party Python tool, installed and pinned in workstation_tools\checks\python\
// (its own virtual environment and requirements.txt). We write no Python: this drives its
// command line, `layoutlens <page> --layout deterministic`, which measures geometry and
// contrast in a real browser and needs no API key. The model modes (hybrid, llm) are never
// asked for: layoutlensArgs always says `deterministic`, and a test pins it.
//
// It loads the page itself, so it gets a snapshot of the step's page as a file: the page's
// DOM as it is now, scripts removed, with a <base> pointing at the site so its styles load.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Finding } from './findings.mts';

export const PYTHON_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'checks', 'python');
export type LayoutLensViewport = 'mobile' | 'desktop';

export function layoutlensExecutable(folder: string = PYTHON_FOLDER): string | null {
  for (const candidate of [join(folder, '.venv', 'Scripts', 'layoutlens.exe'), join(folder, '.venv', 'bin', 'layoutlens')]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** The command line: the deterministic scan only, JSON out, never a failing exit code for a candidate. */
export function layoutlensArgs(file: string, viewport: LayoutLensViewport): string[] {
  return [file, '--layout', 'deterministic', '--viewport', viewport, '--output', 'json', '--fail-on', 'nothing'];
}

/** The JSON object in LayoutLens's output (its logging comes first). */
export function parseLayoutlensOutput(stdout: string): any {
  const lines = stdout.split(/\r?\n/);
  const start = lines.findIndex((l) => l === '{');
  if (start < 0) throw new Error(`LayoutLens printed no JSON: ${stdout.slice(0, 300)}`);
  return JSON.parse(lines.slice(start).join('\n'));
}

/** Its candidate findings as ours, each marked as LayoutLens's. */
export function layoutlensFindings(report: any, viewport: LayoutLensViewport): Finding[] {
  const list: any[] = report?.metadata?.layout?.findings ?? [];
  return list.map((f) => ({
    source: 'layoutlens' as const,
    kind: String(f.defect_class),
    severity: 'warning' as const,
    selector: String(f.selector ?? ''),
    detail: `LayoutLens (${viewport}): ${f.description}`,
  }));
}

/** A static copy of the page as it is now: scripts removed, <base> set so its styles and images load. */
export async function snapshotHtml(page: any): Promise<string> {
  const origin = new URL(page.url()).origin;
  const html: string = await page.content();
  const noScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<link[^>]+rel=["']?(?:modulepreload|preload)["']?[^>]*>/gi, '');
  const base = `<base href="${origin}/">`;
  return /<head[^>]*>/i.test(noScripts) ? noScripts.replace(/<head([^>]*)>/i, `<head$1>${base}`) : `${base}${noScripts}`;
}

function run(exe: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { timeout: 120000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } },
      (error, stdout, stderr) => {
        // LayoutLens logs on stderr; a non-zero exit with a JSON report is still a report.
        if (error && !/^\{/m.test(String(stdout))) reject(new Error(`layoutlens failed: ${error.message}\n${stderr}`));
        else resolve(String(stdout));
      });
  });
}

/**
 * LayoutLens serves the page to its browser on any free port, and on Windows that can be one a browser refuses
 * (12/17: 6669, which ended VAMP 1's recording at its second step). It picks another each time, so ask again.
 */
export async function scanAgainOnBadPort(scan: () => Promise<string>, tries = 5): Promise<string> {
  for (let n = 1; ; n++) {
    try {
      return await scan();
    } catch (error) {
      if (n >= tries || !/ERR_UNSAFE_PORT/.test((error as Error).message)) throw error;
    }
  }
}

/** Runs the scan on the page at `mobile` and `desktop`. A snapshot per viewport is kept in `folder` (next to the capture). */
export async function runLayoutlens(page: any, folder: string, name: string, viewports: LayoutLensViewport[] = ['mobile', 'desktop']): Promise<Finding[]> {
  const exe = layoutlensExecutable();
  if (!exe) {
    return [{ source: 'layoutlens', kind: 'not-installed', severity: 'warning', detail: 'LayoutLens isn\'t installed in checks\\python (see the header of checks\\python\\requirements.txt)' }];
  }
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${name}.html`);
  writeFileSync(file, await snapshotHtml(page));
  const out: Finding[] = [];
  for (const viewport of viewports) {
    const report = parseLayoutlensOutput(await scanAgainOnBadPort(() => run(exe, layoutlensArgs(file, viewport))));
    out.push(...layoutlensFindings(report, viewport));
  }
  return out;
}
