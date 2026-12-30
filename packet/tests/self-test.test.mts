// node --experimental-strip-types --test packet/tests/self-test.test.mts
// Done when C3 (plan 6b.4), for real: the kit's checks run against the self-test site in
// Playwright from knottyyoga's ui, Chromium and WebKit, at all 15 captures. Each planted fault
// must be reported at every width where it shows (and not where it doesn't), the emails'
// faults once for their step, and the clean page nothing.
//
// Also the slow phone against a page whose spinner never ends, and the kit's own record of
// the run (walkthrough.json). Skipped, saying why, without Playwright and both browsers.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FAULTS, formatOutcome, runSelfTest, productUi } from '../self-test/run.mts';
import { startSelfTestSite } from '../self-test/site.mts';
import { captureMatrix } from '../checks/sizes.mts';
import { loadSizes } from '../checks/repo-modules.mts';
import { runSlowPhone } from '../checks/slow-phone.mts';
import { layoutlensExecutable } from '../checks/layoutlens.mts';
import { compareWithBaseline, promoteBaselines } from '../checks/baselines.mts';

test("the self-test borrows its packages from the product's site in the owner's repos folder", () => {
  // The first owner's (use-first-owner.mts), with / as an import takes it.
  assert.equal(productUi(), 'C:/Users/mason/source/repos/knottyyoga/ui');
});

const ui = process.env.WALK_UI ?? productUi();
const playwrightFile = join(ui, 'node_modules', 'playwright', 'index.mjs');
const missing = !existsSync(playwrightFile) ? `no Playwright at ${playwrightFile}`
  : !existsSync(join(ui, 'node_modules', '@axe-core', 'playwright')) ? 'no @axe-core/playwright in the ui'
    : !layoutlensExecutable() ? 'LayoutLens isn\'t installed in checks/python' : false;

test('the self-test site: every planted fault is reported at every width where it shows, in both engines, and the clean page reports none',
  { skip: missing, timeout: 600000 }, async () => {
    const out = mkdtempSync(join(tmpdir(), 'self-test-'));
    try {
      const outcome = await runSelfTest({ ui, out, keep: true });
      const matrix = captureMatrix(await loadSizes(ui));
      assert.equal(matrix.length, 15);
      console.log(formatOutcome(outcome, matrix));
      assert.deepEqual(outcome.wrong, []);
      // Every fault was looked for, and the widths it shows at are the ones the plan names.
      assert.equal(Object.keys(outcome.matrix).length + Object.keys(outcome.stepFaults).length, FAULTS.length);
      const shows = (id: string) => Object.entries(outcome.matrix[id]).filter(([, v]) => v.did).map(([k]) => k);
      assert.equal(shows('overlap').length, 15);
      assert.equal(shows('tap-target-30').length, 13);        // every touch size; not desktop or 2560
      assert.equal(shows('input-14').length, 9);              // the six phone sizes, and three in WebKit
      assert.equal(shows('covered-button').length, 9);
      assert.ok(shows('input-14').every((id) => !/tablet|desktop|wide/.test(id)));
      assert.ok(shows('overlap').includes('phone-se-webkit') && shows('overlap').includes('tablet-landscape-webkit'));
      assert.equal(outcome.clean.captures, 15);

      // The record the validator reads.
      const faults = outcome.walkthrough.steps.find((s: any) => s.id === 'F1');
      assert.match(faults.checks.line, /^Checks: 15 captures\. Findings: .*layout \d+.*axe 1 \(button-name\).*errors 2.*Emails: 2 \(1 placeholder, 1 dead link\)\.$/);
      assert.equal(outcome.walkthrough.steps.find((s: any) => s.id === 'C1').checks.line, 'Checks: 15 captures. Findings: none. Emails: 1 (0 placeholders, 0 dead links).');
      assert.ok(faults.checks.emails.every((e: any) => e.screenshot && existsSync(join(out, e.screenshot))));
      assert.ok(existsSync(join(out, faults.checks.contactSheet)) && existsSync(join(out, faults.checks.text)));
      const first = faults.checks.captures[0];
      assert.ok(existsSync(join(out, first.marked)) && first.marks >= 4);
      assert.match(first.hash, /^[0-9a-f]{64}$/);
      assert.equal(outcome.walkthrough.checks.steps, 2);

      // On merge the captures become the baselines; the same page then compares as the same.
      const target = { root: join(out, 'merged'), repo: 'self-test', walkthrough: 'self-test' };
      const promoted = promoteBaselines(out, target);
      assert.equal(promoted.copied, 30);
      for (const c of faults.checks.captures.slice(0, 3)) assert.equal(compareWithBaseline(target, 'F1', c.id, join(out, c.file)), 'same');
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

test('the slow phone finds a spinner that never ends and an action pressable while data is still loading', { skip: missing || !existsSync(playwrightFile), timeout: 120000 }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightFile).href);
  const site = await startSelfTestSite();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${site.origin}/stuck`);
    const findings = await runSlowPhone(chromium, page, `${site.origin}/stuck`);
    const kinds = findings.map((f) => f.kind);
    assert.ok(kinds.includes('spinner-never-ends'), kinds.join(','));
    assert.ok(kinds.includes('action-enabled-while-loading'), kinds.join(','));
    assert.ok(findings.every((f) => f.source === 'slow-phone'));
    // The clean page settles.
    const clean = await runSlowPhone(chromium, page, `${site.origin}/clean`);
    assert.ok(clean.some((f) => f.kind === 'settled-after'), clean.map((f) => f.kind).join(','));
    assert.ok(!clean.some((f) => f.kind === 'spinner-never-ends'));
  } finally {
    await browser.close();
    await site.close();
  }
});
