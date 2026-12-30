// Runs the walkthrough kit's checks against the self-test site and says, for each planted
// fault, at which widths and in which engine the kit found it (plan 6b.4, Done when C3).
//
//   node --experimental-strip-types packet/self-test/run.mts [--playwright <file url>] [--ui <ui folder>]
//
// Needs Playwright (with chromium and webkit installed) from the repo under test, by default
// knottyyoga's ui. Exit code 0 only when every fault shows exactly where it should and the
// clean page shows nothing.
import { reposFolder } from '../../core/src/owner.ts';
import { requirePack } from '../../core/src/packs.ts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startWalkthrough } from '../walkthrough-kit.mjs';
import { startSelfTestSite } from './site.mts';
import { captureMatrix } from '../checks/sizes.mts';
import type { Capture } from '../checks/sizes.mts';
import type { CaptureResult, StepChecks } from '../checks/summary.mts';
import { distinctFindings } from '../checks/summary.mts';
import { loadSizes } from '../checks/repo-modules.mts';

/** The site whose packages this borrows: Playwright, and the pages' own look. */
export const productUi = (): string => join(reposFolder(), 'knottyyoga', 'ui').replace(/\\/g, '/');

export interface Fault {
  id: string;
  label: string;
  /** Where the kit should report it: per capture ("every width where it shows"), or once per step (emails). */
  scope: 'capture' | 'step';
  appearsAt(capture: Capture): boolean;
  /** Did this capture / this step's results report it? */
  found(result: CaptureResult | StepChecks): boolean;
}

const has = (result: CaptureResult | StepChecks, test: (f: any) => boolean): boolean => (result as CaptureResult).findings.some(test);

export const FAULTS: Fault[] = [
  { id: 'overlap', label: 'overlap', scope: 'capture', appearsAt: () => true, found: (r) => has(r, (f) => f.source === 'layout' && f.kind === 'overlap') },
  { id: 'unlabelled-button', label: 'an unlabelled button', scope: 'capture', appearsAt: () => true, found: (r) => has(r, (f) => f.source === 'axe' && f.kind === 'button-name') },
  { id: 'tap-target-30', label: 'a 30 px tap target', scope: 'capture', appearsAt: (c) => c.size.hasTouch, found: (r) => has(r, (f) => f.source === 'layout' && f.kind === 'tap-target' && /30×30/.test(f.detail)) },
  { id: 'input-14', label: 'a 14 px input', scope: 'capture', appearsAt: (c) => c.size.isPhone, found: (r) => has(r, (f) => f.source === 'layout' && f.kind === 'input-font' && /14px/.test(f.detail)) },
  { id: 'covered-button', label: 'a button covered by the sticky bar', scope: 'capture', appearsAt: (c) => c.size.isPhone, found: (r) => has(r, (f) => f.source === 'phone' && f.kind === 'covered-button' && /Pay now/.test(f.detail)) },
  { id: 'console-error', label: 'a console error', scope: 'capture', appearsAt: () => true, found: (r) => has(r, (f) => f.kind === 'console-error' && /planted console error/.test(f.detail)) },
  { id: 'server-error', label: 'a server error', scope: 'capture', appearsAt: () => true, found: (r) => has(r, (f) => f.kind === 'server-error' && /\/api\/boom 500/.test(f.detail)) },
  { id: 'slow-request', label: 'a slow request', scope: 'capture', appearsAt: () => true, found: (r) => has(r, (f) => f.kind === 'slow-request' && /\/api\/slow/.test(f.detail)) },
  { id: 'email-placeholder', label: 'a {placeholder} left in an email', scope: 'step', appearsAt: () => true, found: (r) => (r as StepChecks).emails.some((e) => e.placeholders.includes('{first_name}')) },
  { id: 'email-dead-link', label: 'a dead link in an email', scope: 'step', appearsAt: () => true, found: (r) => (r as StepChecks).emails.some((e) => e.links.some((l) => !l.ok && /\/dead$/.test(l.url))) },
];

export interface SelfTestOutcome {
  /** fault id -> capture id -> { should, did } */
  matrix: Record<string, Record<string, { should: boolean; did: boolean }>>;
  stepFaults: Record<string, { should: boolean; did: boolean }>;
  clean: { captures: number; findings: string[]; emailFindings: string[] };
  /** Findings on the faults page that aren't one of the planted ones (listed for information). */
  layoutlens: { faults: number; clean: number };
  walkthrough: any;
  out: string;
  wrong: string[];
}

export async function runSelfTest(options: { playwright?: string; ui?: string; out?: string; keep?: boolean; log?: (line: string) => void } = {}): Promise<SelfTestOutcome> {
  const ui = options.ui ?? productUi();
  const playwrightUrl = options.playwright ?? pathToFileURL(join(ui, 'node_modules', 'playwright', 'index.mjs')).href;
  const { chromium, webkit } = await import(playwrightUrl);
  const log = options.log ?? (() => undefined);
  const out = options.out ?? mkdtempSync(join(tmpdir(), 'self-test-'));
  mkdirSync(out, { recursive: true });
  const site = await startSelfTestSite();
  const matrix = captureMatrix(await loadSizes(ui));
  try {
    const walk = await startWalkthrough({
      chromium, webkit, out, pause: 0, slowMo: 0, title: 'Kit self-test',
      checks: { uiFolder: ui, mailpit: { web: site.mailWeb }, baselines: { root: join(out, 'baselines'), repo: 'self-test', walkthrough: 'self-test' }, onCapture: (id: string) => log(`  captured ${id}`) },
    });
    const page = await walk.newWindow('you');
    walk.part(page, 'A', 'The clean page');
    await walk.step(page, 'C1', 'Open the clean page.');
    await page.goto(`${site.origin}/clean`);
    site.send({ subject: 'Welcome', html: `<html><body><p>Hello Kit, your pass is ready.</p><p><a href="${site.origin}/ok-link">See the policy</a></p></body></html>` });
    walk.expect('The heading reads "Your pass"', (await page.locator('h1').innerText()) === 'Your pass');
    await walk.shot(page, 'clean');
    walk.part(page, 'B', 'The page with a fault of each kind');
    await walk.step(page, 'F1', 'Open the page with the planted faults.');
    await page.goto(`${site.origin}/faults`);
    site.send({ subject: 'Your booking', html: '<html><body><p>Hello {first_name}, you are booked.</p></body></html>' });
    site.send({ subject: 'Your receipt', html: `<html><body><p>Thanks.</p><p><a href="${site.origin}/dead">Your receipt</a></p></body></html>` });
    walk.expect('The heading reads "Faults"', (await page.locator('h1').innerText()) === 'Faults');
    await walk.shot(page, 'faults');
    await walk.finish();
  } finally {
    await site.close();
  }

  const walkthrough = JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8'));
  const faultsStep: StepChecks = walkthrough.steps.find((s: any) => s.id === 'F1').checks;
  const cleanStep: StepChecks = walkthrough.steps.find((s: any) => s.id === 'C1').checks;
  const wrong: string[] = [];
  const result: SelfTestOutcome['matrix'] = {};
  const stepFaults: SelfTestOutcome['stepFaults'] = {};
  for (const fault of FAULTS) {
    if (fault.scope === 'step') {
      const did = fault.found(faultsStep);
      stepFaults[fault.id] = { should: true, did };
      if (!did) wrong.push(`${fault.id}: not reported for the step`);
      continue;
    }
    result[fault.id] = {};
    for (const capture of matrix) {
      const r: CaptureResult | undefined = faultsStep.captures.find((c) => c.id === capture.id);
      const should = fault.appearsAt(capture);
      const did = r ? fault.found(r) : false;
      result[fault.id][capture.id] = { should, did };
      if (should !== did) wrong.push(`${fault.id} at ${capture.id}: ${should ? 'should be reported and was not' : 'was reported where it does not show'}`);
    }
  }
  const cleanFindings = distinctFindings(cleanStep).filter((f) => f.severity !== 'info' && f.source !== 'email');
  const cleanEmail = cleanStep.emails.flatMap((e) => e.findings);
  for (const f of cleanFindings) wrong.push(`clean page: ${f.source} ${f.kind} ${f.selector ?? ''} ${f.detail}`);
  for (const f of cleanEmail) wrong.push(`clean email: ${f.kind} ${f.detail}`);
  if (cleanStep.captures.length !== matrix.length) wrong.push(`clean page has ${cleanStep.captures.length} captures, not ${matrix.length}`);
  const ll = (s: StepChecks) => s.captures.flatMap((c) => c.findings).filter((f) => f.source === 'layoutlens').length;
  if (ll(faultsStep) === 0) wrong.push('LayoutLens reported nothing on the faults page (it should run and report)');
  if (!options.keep && !options.out) rmSync(out, { recursive: true, force: true });
  return {
    matrix: result, stepFaults,
    clean: { captures: cleanStep.captures.length, findings: cleanFindings.map((f) => `${f.source} ${f.kind}`), emailFindings: cleanEmail.map((f) => f.kind) },
    layoutlens: { faults: ll(faultsStep), clean: ll(cleanStep) },
    walkthrough, out, wrong,
  };
}

/** A table: each fault, and per capture a `x` (reported, as it should be), `-` (not there, not reported) or `!` (wrong). */
export function formatOutcome(outcome: SelfTestOutcome, matrixCaptures: Capture[]): string {
  const lines: string[] = [];
  lines.push(`captures: ${matrixCaptures.map((c) => c.id).join(', ')}`);
  for (const [fault, perCapture] of Object.entries(outcome.matrix)) {
    const row = matrixCaptures.map((c) => {
      const cell = perCapture[c.id];
      return cell.should === cell.did ? (cell.did ? 'x' : '-') : '!';
    }).join('');
    lines.push(`${fault.padEnd(20)} ${row}`);
  }
  for (const [fault, cell] of Object.entries(outcome.stepFaults)) lines.push(`${fault.padEnd(20)} ${cell.did ? 'reported for the step' : 'MISSING'}`);
  lines.push(`clean page: ${outcome.clean.findings.length + outcome.clean.emailFindings.length} findings over ${outcome.clean.captures} captures`);
  lines.push(`LayoutLens: ${outcome.layoutlens.faults} on the faults page, ${outcome.layoutlens.clean} on the clean page`);
  lines.push(outcome.wrong.length ? `WRONG:\n  ${outcome.wrong.join('\n  ')}` : 'All as planted.');
  return lines.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  requirePack('studio-checks', 'packet\\self-test');
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
  const ui = arg('--ui') ?? productUi();
  const outcome = await runSelfTest({ playwright: arg('--playwright'), ui, out: arg('--out'), log: (l) => console.log(l) });
  console.log(formatOutcome(outcome, captureMatrix(await loadSizes(ui))));
  process.exit(outcome.wrong.length ? 1 : 0);
}
