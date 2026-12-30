// Runs every check on a walkthrough step (plan 6b.4, D18 section 1).
//
// At each screenshot the kit hands over the page; this opens a copy of it (the same
// sign-in, the same address) at every size in every engine, and on each capture runs the
// layout checks (the repo's own), axe, the phone-only checks, and the error watch; takes the
// screenshot, compares it with its baseline, looks it up in the seen-before record, and draws
// the numbered-box copy for the model review. LayoutLens, the emails, the slow phone and the
// contact sheet are once per step.
//
// A copy opens the page's address with its cookies and local storage. State that lives only in
// the page's memory (a half-filled form) isn't carried: the walkthrough's own window, at the
// kit's size, is the one that has it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyExpected } from './findings.mts';
import type { Expected, Finding } from './findings.mts';
import { againOnNetworkChange } from './watch.mts';
import type { PageWatch } from './watch.mts';
import { captureMatrix } from './sizes.mts';
import type { Capture, CaptureSize } from './sizes.mts';
import { loadLayoutChecksSource, loadSizes, runLayoutChecks } from './repo-modules.mts';
import { runAxe } from './axe.mts';
import {
  LAYOUT_SHIFT_SCRIPT, coveredFindings, desktopOnlyFinding, desktopOnlyLabels, keyboardFindings, layoutShiftFinding,
  touchTargetMin, visibleLabels,
} from './page-checks.mts';
import { runLayoutlens } from './layoutlens.mts';
import { runSlowPhone } from './slow-phone.mts';
import { compareWithBaseline, defaultBaselinesRoot, hashFile, readSeen, seenDecision } from './baselines.mts';
import type { BaselineTarget } from './baselines.mts';
import { checkNewEmails, clearMessages } from './email.mts';
import type { MailpitEndpoints } from './email.mts';
import { makeContactSheet, markedCopy, visibleText } from './review.mts';
import { stepLine } from './summary.mts';
import type { CaptureResult, StepChecks } from './summary.mts';
import { runInlineStyleCheck } from './inline-style.mts';
import type { InlineStyleAllow } from './inline-style.mts';
import { runThemeCheck } from './theme.mts';
import type { Theme } from './theme.mts';
import { phraseFindings, runPhraseCheck } from './phrases.mts';
import { ariaBaselinePath, runAriaCheck, runKeyboardCheck } from './keyboard.mts';
import { TEXT_ZOOM_HEIGHT, TEXT_ZOOM_WIDTH, runTextZoomCheck, sidewaysFinding } from './text-size.mts';
import { runLocaleScan } from './locale.mts';
import { packOn } from '../../core/src/packs.ts';

/** The site-wide checks (plan 6d.3, 6d.4). Each is off unless it is named here. */
export interface PlatformOptions {
  /** Elements with an inline style; Material's and the CDK's are allowed by name, `allow` adds the rest (each with its reason). */
  inlineStyle?: boolean | { allow?: InlineStyleAllow[] };
  /** The second studio's theme: every visible text element's font, weight, size and colour must be one it defines. */
  theme?: Theme;
  /** Colours the theme doesn't list but the text may have (the browser's black, white on a button). */
  themeAlsoColours?: string[];
  /** The studio phrases (checks/house-rules/studio-phrases.txt): none may be on a page or in an email. */
  phrases?: string[];
  /** A Tab-through and an ARIA snapshot compared with the baseline. */
  keyboard?: boolean;
  /** The page at 390 px with its text at 200%. */
  text200?: boolean;
  /** The run's locale (en-GB): the page's dates are scanned for what that locale can't have. */
  locale?: string;
}

export interface ChecksOptions {
  /** The run's folder (WALK_OUT). */
  out: string;
  /** Playwright's engines, from the repo under test. */
  chromium: any;
  webkit?: any;
  /** The repo's ui folder: where @axe-core/playwright, cspell and the mobile audit's files are loaded from. */
  uiFolder?: string;
  /** root defaults to the work vault's media\Baselines. */
  baselines?: { root?: string; repo: string; walkthrough: string };
  /** Baselines\seen.md; defaults to the one beside the baselines. */
  seenFile?: string;
  mailpit?: MailpitEndpoints;
  /** Waits for a copy of the page to settle (default: network idle, fonts, a beat). */
  settle?: (page: any) => Promise<void>;
  sizes?: CaptureSize[];
  /** Turn parts off (tests do; a walkthrough leaves them all on). */
  layoutlens?: boolean;
  axe?: boolean;
  /** How many copies of a page are captured at once (PARALLEL_CAPTURES; 1 is one after the other). */
  parallel?: number;
  /** Called with each capture's id as it finishes (progress). */
  onCapture?: (id: string) => void;
  /** The wait before a page is loaded again after the machine's network changed under it (tests). */
  networkWait?: (ms: number) => Promise<unknown>;
  /** The site-wide checks (6d.3, 6d.4). */
  platform?: PlatformOptions;
  /** Playwright context options for every copy of a page: `{ timezoneId, locale }` for the time zone and language run. */
  contextOptions?: Record<string, unknown>;
}

export interface ShotRequest {
  page: any;
  stepId: string;
  /** The folder name for this step's captures and baselines: the step id, or step-shotname for a second shot. */
  stepKey: string;
  expected?: Expected;
  slowPhone?: boolean;
}

/** The document types the page checks are for. A picture or PDF the browser opens on its own isn't a page of the site. */
const WEB_PAGE_TYPES = new Set(['text/html', 'application/xhtml+xml']);

/** The finding a shot of something other than a web page gets instead of the page checks. */
export function notAWebPageFinding(contentType: string): Finding {
  return { source: 'layout', kind: 'not-a-web-page', severity: 'info', detail: `not a web page (${contentType}): checks skipped` };
}

/**
 * How many copies of a page are captured at once, after the desktop one. One at a time, a shot took about 80 seconds,
 * nearly all of a recording's 10 to 13 minutes (12/20 to 12/22), most of it waiting for the page to settle.
 */
export const PARALLEL_CAPTURES = 4;

/** Runs `work` on every item, at most `limit` at once. The first failure is thrown once those running have ended. */
export async function inParallel<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  const waiting = [...items];
  const errors: unknown[] = [];
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (waiting.length && !errors.length) {
      try {
        await work(waiting.shift()!);
      } catch (e) {
        errors.push(e);
      }
    }
  }));
  if (errors.length) throw errors[0];
}

export async function defaultSettle(page: any): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
  await page.evaluate(() => (document as any).fonts?.ready).catch(() => undefined);
  await page.waitForTimeout(400);
}

/** Without the checks of the pack 'studio-checks' when it's off: a walkthrough that names one goes on, and it adds nothing. */
export function checksThatAreOn(p: PlatformOptions): PlatformOptions {
  if (!(p.inlineStyle || p.theme || p.phrases?.length) || packOn('studio-checks')) return p;
  return { ...p, inlineStyle: undefined, theme: undefined, phrases: undefined };
}

export async function createChecks(options: ChecksOptions) {
  const sizes = options.sizes ?? await loadSizes(options.uiFolder);
  const matrix = captureMatrix(sizes);
  const settle = options.settle ?? defaultSettle;
  const layoutSource = options.uiFolder ? loadLayoutChecksSource(options.uiFolder) : null;
  const baselines: BaselineTarget | undefined = options.baselines
    ? { root: options.baselines.root ?? defaultBaselinesRoot(), repo: options.baselines.repo, walkthrough: options.baselines.walkthrough }
    : undefined;
  const seenFile = options.seenFile ?? (baselines ? join(baselines.root, 'seen.md') : undefined);
  const browsers: Record<string, Promise<any>> = {};
  const launched = new Set<string>();
  const mailSeen = new Set<string>();
  let helperContext: any = null;
  let sheetPage: any = null;
  let mailBrowserPage: any = null;

  const browserFor = async (engine: string) => {
    if (!browsers[engine]) {
      const launcher = engine === 'webkit' ? options.webkit : options.chromium;
      if (!launcher) throw new Error(`No ${engine} to launch: pass Playwright's ${engine} to startWalkthrough.`);
      // The launch itself is kept, so captures asking at the same moment share one browser.
      browsers[engine] = launcher.launch();
      launched.add(engine);
    }
    return await browsers[engine];
  };

  if (options.mailpit) await clearMessages(options.mailpit);

  /** The page-level site-wide checks, on the desktop capture's page. */
  async function platformOnPage(page: any): Promise<Finding[]> {
    if (!options.platform) return [];
    const p = checksThatAreOn(options.platform);
    const found: Finding[] = [];
    if (p.inlineStyle) found.push(...await runInlineStyleCheck(page, typeof p.inlineStyle === 'object' ? p.inlineStyle.allow : []));
    if (p.theme) found.push(...await runThemeCheck(page, p.theme, { alsoColours: p.themeAlsoColours }));
    if (p.phrases?.length) found.push(...await runPhraseCheck(page, p.phrases));
    if (p.locale) found.push(...await runLocaleScan(page, p.locale));
    return found;
  }

  /** A copy of the page in its own context (same sign-in), for the checks that need their own size or keys. */
  async function withCopy<T>(request: ShotRequest, storageState: any, url: string, view: Record<string, unknown>, use: (page: any) => Promise<T>): Promise<T> {
    const browser = await browserFor('chromium');
    return againOnNetworkChange(async (watching) => {
      const context = await browser.newContext({ ...view, storageState, ...options.contextOptions });
      try {
        const page = await context.newPage();
        watching(page);
        await page.goto(url, { waitUntil: 'load' });
        await settle(page);
        return await use(page);
      } finally {
        await context.close();
      }
    }, { wait: options.networkWait });
  }

  /** One capture; taken again when the machine's network changed under its page, so only a load that got its files is judged. */
  function runCapture(capture: Capture, request: ShotRequest, storageState: any, url: string, desktopLabels: { value: string[] | null }): Promise<{ result: CaptureResult; labels: string[]; page?: any; text?: string; platform?: Finding[] }> {
    return againOnNetworkChange((watching) => captureOnce(capture, request, storageState, url, desktopLabels, watching), { wait: options.networkWait });
  }

  async function captureOnce(capture: Capture, request: ShotRequest, storageState: any, url: string, desktopLabels: { value: string[] | null }, watching: (page: any) => PageWatch): Promise<{ result: CaptureResult; labels: string[]; page?: any; text?: string; platform?: Finding[] }> {
    const { size, engine } = capture;
    const browser = await browserFor(engine);
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.deviceScaleFactor,
      isMobile: size.isMobile, hasTouch: size.hasTouch, userAgent: size.userAgent, storageState, ...options.contextOptions,
    });
    try {
      await context.addInitScript(LAYOUT_SHIFT_SCRIPT);
      const page = await context.newPage();
      const watch = watching(page);
      await page.goto(url, { waitUntil: 'load' });
      await settle(page);

      const findings: Finding[] = [];
      // A bare picture (the browser's own image page) has no language, no alt text and no layout of the site's: only the screenshot and the error watch.
      const contentType: string = await page.evaluate(() => document.contentType).catch(() => 'text/html');
      const webPage = WEB_PAGE_TYPES.has(contentType);
      if (!webPage) {
        findings.push(notAWebPageFinding(contentType));
      } else if (layoutSource) {
        const minTap = await page.evaluate(touchTargetMin);
        const layout = await runLayoutChecks(page, layoutSource, { minTapTarget: minTap, minInputFontPx: 16, checkInputFont: size.isPhone, ignore: [] });
        findings.push(...layout.findings.filter((f) => size.hasTouch || f.kind !== 'tap-target'));
      } else {
        findings.push(...await sidewaysFinding(page));
      }
      if (webPage && options.axe !== false && options.uiFolder) findings.push(...await runAxe(page, options.uiFolder));

      const labels: string[] = webPage ? await page.evaluate(visibleLabels) : [];
      if (webPage && size.isPhone) {
        findings.push(...await coveredFindings(page));
        const shift = await layoutShiftFinding(page);
        if (shift) findings.push(shift);
        if (desktopLabels.value) {
          const missing = desktopOnlyFinding(desktopOnlyLabels(desktopLabels.value, labels));
          if (missing) findings.push(missing);
        }
      }
      let text: string | undefined;
      let platform: Finding[] | undefined;
      if (size.name === 'desktop' && engine === 'chromium') {
        text = await visibleText(page);
        platform = webPage ? await platformOnPage(page) : [];
      }

      const folder = join(options.out, 'captures', request.stepKey);
      mkdirSync(folder, { recursive: true });
      const fileName = `${capture.id}.png`;
      const marks = await watch.whileShooting(async () => {
        await page.screenshot({ path: join(folder, fileName), fullPage: true });
        return await markedCopy(page, join(folder, `${capture.id}.marked.png`));
      });
      writeFileSync(join(folder, `${capture.id}.marks.json`), JSON.stringify(marks, null, 1));

      if (webPage && options.layoutlens !== false && size.name === 'desktop' && engine === 'chromium') {
        findings.push(...await runLayoutlens(page, join(folder, 'layoutlens'), capture.id));
      }
      // Last, because it focuses a field and cuts the window to half height (and puts it back).
      if (webPage && size.isPhone) findings.push(...await keyboardFindings(page, size.width, size.height));
      findings.push(...watch.findings());
      const marked = applyExpected(findings, request.expected);

      const file = `captures/${request.stepKey}/${fileName}`;
      const absolute = join(folder, fileName);
      const hash = hashFile(absolute);
      const baseline = baselines ? compareWithBaseline(baselines, request.stepKey, capture.id, absolute) : 'new';
      const seen = seenDecision(hash, seenFile ? readSeen(seenFile) : []);
      options.onCapture?.(capture.id);
      return {
        result: {
          id: capture.id, stepKey: request.stepKey, size: size.name, engine, file, hash, baseline, seen,
          findings: marked.findings, marked: `captures/${request.stepKey}/${capture.id}.marked.png`, marks: marks.length,
        },
        labels, text, platform,
      };
    } finally {
      await context.close();
    }
  }

  async function screenshotEmail(url: string, file: string): Promise<void> {
    const browser = await browserFor('chromium');
    helperContext ??= await browser.newContext({ viewport: { width: 320, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    mailBrowserPage ??= await helperContext.newPage();
    await mailBrowserPage.setViewportSize({ width: 320, height: 640 });
    // No watch here: the page is kept between emails, so only a load that failed outright is done again.
    await againOnNetworkChange(() => mailBrowserPage.goto(url, { waitUntil: 'load' }), { wait: options.networkWait });
    await mailBrowserPage.waitForTimeout(300);
    await mailBrowserPage.screenshot({ path: file, fullPage: true });
  }

  return {
    matrix,
    sizes,

    /** Checks one screenshot's worth of a step: every capture, the emails since the last, the slow phone if asked, the contact sheet. */
    async checkShot(request: ShotRequest, into: StepChecks): Promise<void> {
      const url = request.page.url();
      if (/^(about:|data:)/.test(url)) return;
      const storageState = await request.page.context().storageState();
      const desktopLabels: { value: string[] | null } = { value: null };
      // The desktop capture goes first: the phones are compared with what it shows.
      const ordered = [...matrix].sort((a, b) => Number(b.size.name === 'desktop' && b.engine === 'chromium') - Number(a.size.name === 'desktop' && a.engine === 'chromium'));
      const results = new Map<string, CaptureResult>();
      let webPage = true;
      const captureOne = async (capture: Capture): Promise<void> => {
        const { result, labels, text, platform } = await runCapture(capture, request, storageState, url, desktopLabels);
        if (capture.size.name === 'desktop' && capture.engine === 'chromium') {
          desktopLabels.value = labels;
          webPage = !result.findings.some((f) => f.kind === 'not-a-web-page');
          if (platform) (into.platform ??= []).push(...applyExpected(platform, request.expected).findings);
          if (text !== undefined) {
            const textFile = `captures/${request.stepKey}/text.txt`;
            writeFileSync(join(options.out, textFile), text);
            into.text = textFile;
          }
        }
        results.set(capture.id, result);
      };
      if (ordered.length) await captureOne(ordered[0]);
      await inParallel(ordered.slice(1), options.parallel ?? PARALLEL_CAPTURES, captureOne);
      for (const capture of matrix) into.captures.push(results.get(capture.id)!);

      const p = options.platform;
      if (webPage && p?.keyboard) {
        // A desktop-sized copy: the Tab-through and the ARIA snapshot (what a screen reader is told).
        const desktop = sizes.find((s) => s.name === 'desktop') ?? { width: 1280, height: 800 };
        // The copy answers with what it found and the step gets it here: a load done again for a network change leaves nothing behind.
        const { aria, found } = await withCopy(request, storageState, url, { viewport: { width: desktop.width, height: desktop.height } }, async (page) => {
          const folder = join(options.out, 'captures', request.stepKey);
          const baselinePath = baselines ? ariaBaselinePath(baselines.root, baselines.repo, baselines.walkthrough, request.stepKey) : undefined;
          const aria = await runAriaCheck(page, join(folder, 'aria.yml'), baselinePath);
          return { aria, found: [...(aria.finding ? [aria.finding] : []), ...await runKeyboardCheck(page)] };
        });
        (into.aria ??= []).push({ file: `captures/${request.stepKey}/aria.yml`, baseline: aria.baseline });
        (into.platform ??= []).push(...applyExpected(found, request.expected).findings);
      }
      if (webPage && p?.text200) {
        const found = await withCopy(request, storageState, url, { viewport: { width: TEXT_ZOOM_WIDTH, height: TEXT_ZOOM_HEIGHT }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, (page) => runTextZoomCheck(page, { layoutSource }));
        (into.platform ??= []).push(...applyExpected(found, request.expected).findings);
      }

      const sheetItems = matrix.map((c) => ({ label: c.id, file: join(options.out, results.get(c.id)!.file), size: c.size }));
      const browser = await browserFor('chromium');
      sheetPage ??= await browser.newPage();
      const sheet = `captures/${request.stepKey}/contact-sheet.jpg`;
      await makeContactSheet(sheetPage, sheetItems, join(options.out, sheet));
      into.contactSheet = sheet;

      if (options.mailpit) {
        const emails = await checkNewEmails(options.mailpit, mailSeen, {
          folder: join(options.out, 'emails'), prefix: `email-${request.stepKey.toLowerCase()}`, screenshotPage: screenshotEmail,
          phrases: options.platform?.phrases,
        });
        for (const e of emails) {
          const marked = applyExpected(e.findings, request.expected);
          e.findings = marked.findings;
          if (e.screenshot) e.screenshot = `emails/${e.screenshot}`;
          into.emails.push(e);
        }
      }
      if (webPage && request.slowPhone) {
        const slow = await runSlowPhone(options.chromium, request.page, url, { settle });
        into.slowPhone.push(...applyExpected(slow, request.expected).findings);
      }
    },

    /** The expectations a step listed that nothing matched, and the step's one line. */
    finishStep(checks: StepChecks, expected: Expected | undefined): void {
      const live = applyExpected(checks.live, expected);
      checks.live = live.findings;
      const all = [...checks.captures.flatMap((c) => c.findings), ...live.findings, ...checks.slowPhone, ...(checks.platform ?? []), ...checks.emails.flatMap((e) => e.findings)];
      const stillUnused = applyExpected(all, expected).unused;
      checks.unused = stillUnused;
      checks.line = stepLine(checks);
    },

    async close(): Promise<void> {
      for (const engine of launched) await browsers[engine].then((b) => b.close()).catch(() => undefined);
    },
  };
}

export type Checks = Awaited<ReturnType<typeof createChecks>>;
