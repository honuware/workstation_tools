// The walkthrough kit (plan "Better using Claude for Agentic development", Phase 3.1, D3).
//
// A phase's walkthrough script is a literal transcription of the walkthrough in its plan
// doc: one line per written click, every Expect asserted word for word. This kit does the
// rest, the same way for every phase and project:
//   - records a video per window (Playwright records one per page), with a caption box and
//     a mouse dot drawn over the page (pointer-events: none, so no check or click changes);
//   - marks where each Part starts and ends in its window's video, so record.mjs can cut a
//     clip per Part and join them in the walkthrough's order;
//   - marks when something happens on the page, and when its own checks run, so record.mjs can
//     leave the waiting out of the recording;
//   - takes a screenshot per step, named by step, tied to the step's Expect lines;
//   - writes walkthrough.json, from which the walkthrough stage writes the note's Walkthrough section;
//   - refuses to start within 15 minutes of midnight, and fails a run that crosses it (the
//     day's money figures change halfway through);
//   - opens a page again when the machine's network changed while it loaded, and fails a run in
//     which a page lost a request to such a change anywhere else (throughNetworkChanges).
//
// It imports nothing: the script passes in Playwright's chromium, from its own repo.
//
// Per-step checks (plan 6b.4), when startWalkthrough gets `checks` (and Playwright's `webkit`):
// at each walk.shot the page is opened again at 15 sizes in two engines and checked (the repo's
// layout checks, axe, phone-only checks, errors, speed, LayoutLens), compared with its
// baseline, drawn with numbered boxes for the model review, and its emails read from Mailpit.
// A step names what it expects: walk.step(page, 'A3', 'Click Pay.', { expected: { requests:
// ['/api/pay 402'] }, slowPhone: true }). The code is TypeScript in packet/checks/*.mts, imported
// only when `checks` is given, so run node with --experimental-strip-types (the walkthrough stage does):
//   const { checksFromEnvironment } = await import(process.env.WALK_CHECKS);
//   const walk = await startWalkthrough({ chromium, webkit, out: process.env.WALK_OUT,
//     checks: await checksFromEnvironment({ walkthrough: 'site-tour' }) });
//
//   import { startWalkthrough } from 'file:///C:/Users/mason/source/repos/workstation_tools/packet/walkthrough-kit.mjs';
//   const { chromium } = await import(process.env.WALK_PLAYWRIGHT);
//   const walk = await startWalkthrough({ chromium, out: process.env.WALK_OUT });
//   const page = await walk.newWindow('you');
//   walk.part(page, 'A', 'Page names, signed out');
//   await walk.step(page, 'A1', 'Open the site.');
//   await page.goto(base + '/');
//   walk.expect('The tab reads "Knotty Yoga"', (await page.title()) === 'Knotty Yoga', await page.title());
//   await walk.shot(page, 'home');
//   process.exit(await walk.finish());
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';

export const DEFAULT_VIEWPORT = Object.freeze({ width: 1440, height: 1000 });
export const MIDNIGHT_MARGIN_MINUTES = 15;
// Chromium's error for a request it dropped because the machine's network changed (the checks have the same, in checks/watch.mts).
export const NETWORK_CHANGED = /ERR_NETWORK_CHANGED/;
export const NETWORK_CHANGE_TRIES = 3;
// As long as the checks' own wait for the same thing (settle, in checks/capture.mts).
export const QUIET_NETWORK_MS = 5000;

/**
 * Chromium drops every request in flight when the machine's network changes, and a container starting or stopping
 * for another slot's work changes it: the page is left without a script or an answer, blank or half there, through
 * no fault of its own (12/23: several items' runs were done again for it). This tells `seen` of each request `page`
 * loses that way, and has page.goto open the address again, up to `tries` times, when one was lost while it loaded:
 * `mark` is asked before each try and `forget` given its answer when the try is done again, so what that load saw
 * can be taken back. A request lost anywhere else (after a click) can't be done again from here; `seen` has it.
 */
export function throughNetworkChanges(page, {
  seen = () => {}, mark = () => null, forget = () => {}, tries = NETWORK_CHANGE_TRIES,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let changes = 0;
  page.on('requestfailed', (request) => {
    if (!NETWORK_CHANGED.test(request.failure?.()?.errorText ?? '')) return;
    changes += 1;
    seen();
  });
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    for (let n = 1; ; n += 1) {
      const before = changes;
      const at = mark();
      let response;
      let error = null;
      try { response = await goto(url, options); } catch (e) { error = e; }
      const changed = changes > before || (error !== null && NETWORK_CHANGED.test(String(error?.message ?? error)));
      if (!changed || n >= tries) {
        if (error !== null) throw error;
        return response;
      }
      // After the wait: the page left open through it is thrown away too, with whatever it loses meanwhile.
      await wait(1000 * n);
      forget(at);
    }
  };
}

/**
 * A script's waitForLoadState('networkidle') is a pause for the page to settle, not something it checks, and a page
 * that keeps a request open never goes quiet: each such wait then took the window's whole
 * timeout, 30 or 40 seconds a click (12/28: a small fix's run took over half an hour). With no timeout of its own, the wait
 * ends after `limit` and the script goes on to its next click or Expect, which still has to hold. A wait that names
 * its timeout, and a wait for any other state, are Playwright's own.
 */
export function limitQuietWaits(page, limit = QUIET_NETWORK_MS) {
  const waitForLoadState = page.waitForLoadState.bind(page);
  page.waitForLoadState = async (state, options) => {
    if (state !== 'networkidle' || options?.timeout !== undefined) return waitForLoadState(state, options);
    try {
      return await waitForLoadState(state, { ...options, timeout: limit });
    } catch (error) {
      if (error?.name !== 'TimeoutError') throw error;
    }
  };
}

/** The zone a studio's day changes in. The machine's own won't do: a cloud slot's clock is UTC, where midnight is 4 PM here (12/24: two walkthroughs waited eight hours for it). */
const STUDIO_TIME_ZONE = 'America/Los_Angeles';

/** The studio's day, hour and minute at a moment, whatever zone this machine keeps. */
export function studioClock(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: STUDIO_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}

/** Throws when `now` is within the margin before midnight: the run must start and end on one day. */
export function checkClock(now = new Date(), marginMinutes = MIDNIGHT_MARGIN_MINUTES) {
  const { hour, minute } = studioClock(now);
  const minutesLeft = 24 * 60 - (hour * 60 + minute);
  if (minutesLeft <= marginMinutes) {
    throw new Error(`It's ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} at the studio: a walkthrough doesn't start within ${marginMinutes} minutes of midnight, `
      + 'since a run that crosses it changes the day\'s figures halfway through. Start it after midnight.');
  }
}

/** "The machine's network changed under the browser at A3 and B1, so the page lost requests": the steps as walkthrough.json's networkChanged has them. */
export function networkChangedWords(steps) {
  const names = steps.map((s) => s || 'before the first step');
  const where = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `The machine's network changed under the browser ${/^before/.test(where) ? '' : 'at '}${where}, so the page lost requests`;
}

/** The same calendar day, in local time. */
export function sameDay(a, b) {
  return studioClock(a).day === studioClock(b).day;
}

/** "Get Started!" -> "get-started": safe in a file name and an Obsidian embed. */
export function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** A step's words as the caption shows them: the plan's Markdown marks (**Add**, *note*, `code`) taken out. */
export function captionText(text) {
  return String(text).replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|[^\w*])\*([^*\n]+)\*(?![\w*])/g, '$1$2').replace(/`([^`\n]+)`/g, '$1');
}

/** 03-A2-get-started.png: the order, the step, then what it shows. */
export function shotName(index, stepId, name) {
  const parts = [String(index).padStart(2, '0'), slug(stepId), slug(name)].filter(Boolean);
  return `${[...new Set(parts)].join('-')}.png`;
}

/**
 * The walkthrough's record: windows (one video each), parts (a span of one window's video),
 * steps (each with its Expect lines and screenshots). The clock is injectable for tests.
 */
export class WalkthroughRecord {
  constructor({ clock = () => Date.now(), title = '' } = {}) {
    this.clock = clock;
    this.title = title;
    this.started = new Date(clock());
    this.windows = {};       // name -> { startedAt (ms), video (path, at the end) }
    this.parts = [];         // { label, title, window, start, end } in seconds of that window's video
    this.steps = [];         // { id, text, part, expects: [{ text, ok, detail }], shots: [] }
    this.notes = [];
    this.clicks = [];         // { window, step, seconds }: where each click is in its window's video
    this.activity = {};       // window -> [seconds]: when something happened on its page, for record.mjs
    this.skips = [];          // { window, start, end }: the checks ran here, over a page standing still
    this.networkChanges = []; // { window, step }: a request the page lost because the machine's network changed
    this.openPart = null;
    this.shotCount = 0;
  }

  addWindow(name) {
    if (this.windows[name]) throw new Error(`There's already a window called '${name}'.`);
    this.windows[name] = { startedAt: this.clock(), video: null };
    this.activity[name] = [];
  }

  /** Seconds into `windowName`'s video, now. */
  at(windowName) {
    const w = this.windows[windowName];
    if (!w) throw new Error(`No window called '${windowName}'.`);
    return Math.max(0, (this.clock() - w.startedAt) / 1000);
  }

  /** Ends the open Part, and starts `label` in `windowName` (or none, with no label). */
  part(windowName, label, title = '') {
    if (this.openPart) this.openPart.end = this.at(this.openPart.window);
    this.openPart = null;
    if (!label) return;
    if (this.parts.some((p) => p.label === label && p.window === windowName && p.end === undefined)) {
      throw new Error(`Part ${label} is already open.`);
    }
    this.openPart = { label: String(label), title, window: windowName, start: this.at(windowName) };
    this.parts.push(this.openPart);
  }

  step(id, text) {
    if (this.steps.some((s) => s.id === id)) throw new Error(`Step ${id} is already in the walkthrough.`);
    const s = { id: String(id), text, part: this.openPart ? this.openPart.label : '', expects: [], shots: [] };
    this.steps.push(s);
    return s;
  }

  currentStep() {
    if (!this.steps.length) throw new Error('Name a step (walk.step) before its Expects and screenshots.');
    return this.steps[this.steps.length - 1];
  }

  expect(text, ok, detail = '') {
    const e = { text, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) };
    this.currentStep().expects.push(e);
    return e;
  }

  nextShot(name) {
    this.shotCount += 1;
    const file = shotName(this.shotCount, this.currentStep().id, name);
    this.currentStep().shots.push(file);
    return file;
  }

  note(text) { this.notes.push(String(text)); }

  /** A click in `windowName`'s page, during the current step (for the frames the model review looks at). */
  click(windowName) {
    const step = this.steps.length ? this.steps[this.steps.length - 1].id : '';
    this.clicks.push({ window: windowName, step, seconds: Math.round(this.at(windowName) * 100) / 100 });
  }

  /** `windowName`'s page lost a request because the machine's network changed, during the current step. */
  networkChange(windowName) {
    this.networkChanges.push({ window: windowName, step: this.steps.length ? this.steps[this.steps.length - 1].id : '' });
  }

  /** How many such losses `windowName` has so far, and taking back those after that many (its page was opened again). */
  networkChangesOf(windowName) { return this.networkChanges.filter((c) => c.window === windowName).length; }
  forgetNetworkChanges(windowName, after) {
    let kept = 0;
    this.networkChanges = this.networkChanges.filter((c) => c.window !== windowName || (kept += 1) <= after);
  }

  /** The steps in which a page lost a request to a change of the machine's network ('' is before the first step). */
  get networkChanged() { return [...new Set(this.networkChanges.map((c) => c.step))]; }

  /** Something happened on `windowName`'s page: a tenth of a second apart is close enough. */
  active(windowName) {
    const at = round(this.at(windowName));
    const seen = this.activity[windowName];
    if (!seen.length || at - seen[seen.length - 1] >= 0.1) seen.push(at);
  }

  /** Runs `work` (the checks) with its time marked, so every window's video leaves it out. */
  async skipping(work) {
    const from = Object.keys(this.windows).map((window) => ({ window, start: round(this.at(window)) }));
    try {
      return await work();
    } finally {
      for (const span of from) this.skips.push({ ...span, end: round(this.at(span.window)) });
    }
  }

  get expectCount() { return this.steps.reduce((n, s) => n + s.expects.length, 0); }
  get failures() { return this.steps.flatMap((s) => s.expects.filter((e) => !e.ok).map((e) => ({ step: s.id, ...e }))); }

  /** Closes the open Part and checks the run stayed on one day. */
  close() {
    if (this.openPart) this.part(this.openPart.window, null);
    this.finished = new Date(this.clock());
    this.crossedMidnight = !sameDay(this.started, this.finished);
  }

  toJSON() {
    return {
      title: this.title,
      ...(this.rehearsal ? { rehearsal: true } : {}),
      started: this.started.toISOString(),
      // Which baselines its screenshots are compared with and promoted into (Baselines or Baselines-linux).
      platform: process.platform,
      finished: this.finished ? this.finished.toISOString() : null,
      crossedMidnight: Boolean(this.crossedMidnight),
      networkChanged: this.networkChanged,
      windows: Object.fromEntries(Object.entries(this.windows).map(([k, v]) => [k, v.video])),
      parts: this.parts.map((p) => ({ ...p, start: round(p.start), end: round(p.end) })),
      steps: this.steps,
      notes: this.notes,
      clicks: this.clicks,
      activity: this.activity,
      skips: this.skips,
      checks: this.checkSummary ?? null,
      spelling: this.spelling ?? null,
      expectCount: this.expectCount,
      failed: this.failures.length,
      failures: this.failures,
    };
  }
}

function round(n) { return n === undefined ? undefined : Math.round(n * 100) / 100; }

/**
 * Draws the caption box (bottom left, its text kept in sessionStorage so it survives a
 * reload) and the mouse dot. Runs in the page: passed to addInitScript, so it can't use
 * anything from this module.
 */
export function overlay() {
  const install = () => {
    if (document.getElementById('__walk')) return;
    const cap = document.createElement('div');
    cap.id = '__walk';
    cap.style.cssText = 'position:fixed;left:16px;bottom:16px;max-width:1000px;z-index:2147483647;pointer-events:none;'
      + 'background:rgba(17,24,39,.88);color:#fff;font:600 17px/1.4 "Segoe UI",Arial,sans-serif;padding:10px 16px;'
      + 'border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.35);white-space:pre-line';
    let saved = '';
    try { saved = sessionStorage.getItem('__walkCaption') || ''; } catch { /* data: pages */ }
    cap.textContent = saved;
    cap.style.display = saved ? 'block' : 'none';
    const dot = document.createElement('div');
    dot.id = '__walkDot';
    dot.style.cssText = 'position:fixed;left:-50px;top:-50px;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;'
      + 'background:rgba(229,57,53,.5);border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.4);z-index:2147483647;'
      + 'pointer-events:none;transition:transform .12s';
    document.documentElement.appendChild(cap);
    document.documentElement.appendChild(dot);
    addEventListener('mousemove', (e) => { dot.style.left = `${e.clientX}px`; dot.style.top = `${e.clientY}px`; }, true);
    addEventListener('mousedown', () => { dot.style.transform = 'scale(1.7)'; }, true);
    addEventListener('mouseup', () => { dot.style.transform = ''; }, true);
  };
  window.__setCaption = (t) => {
    try { sessionStorage.setItem('__walkCaption', t); } catch { /* data: pages */ }
    install();
    const c = document.getElementById('__walk');
    c.textContent = t;
    c.style.display = t ? 'block' : 'none';
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
}

/**
 * Says on the console when something happens on the page: a click, typing, a scroll, the mouse, or anything in the
 * page changing (the caption too). Runs in the page, so it can't use anything from this module.
 */
export function watchActivity() {
  let last = -1000;
  const say = () => {
    if (performance.now() - last < 100) return;
    last = performance.now();
    console.debug('__walkactive');
  };
  say();
  for (const event of ['mousemove', 'mousedown', 'keydown', 'input', 'change', 'scroll', 'focusin']) addEventListener(event, say, { capture: true, passive: true });
  new MutationObserver(say).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
}

/**
 * Starts a walkthrough. `out` is the run's folder (the walkthrough stage makes media/<item>/run-N and
 * passes it as WALK_OUT); screenshots go there, the raw videos into its raw/ folder.
 * Options: viewport, slowMo (ms between actions), pause (ms held after each screenshot,
 * long enough to read the screen in the recording), title, clock, now (tests).
 */
export async function startWalkthrough({
  chromium, webkit, out, viewport = DEFAULT_VIEWPORT, slowMo = 60, pause = 1600, title = '',
  clock = () => Date.now(), headless = true, checks = null,
  // Playwright context options for every window and every check's copy of a page: the time zone and
  // language run is { timezoneId: 'Pacific/Auckland', locale: 'en-GB' } (plan 6d.3).
  contextOptions = {},
  // A rehearsal (WALK_REHEARSAL=1) finds the script's own mistakes in a minute or two: the same clicks, Expects and
  // screenshots, without the checks at every size and without the pauses for a viewer. It's never the item's run.
  rehearsal = process.env.WALK_REHEARSAL === '1',
  // The wait before a page is opened again after the machine's network changed under it (tests).
  networkWait = undefined,
} = {}) {
  if (rehearsal) {
    checks = null;
    slowMo = 0;
    pause = 0;
  }
  if (!chromium) throw new Error('Pass Playwright\'s chromium: startWalkthrough({ chromium, out }).');
  if (!out) throw new Error('Pass the run\'s folder: startWalkthrough({ chromium, out }) (the walkthrough stage sets WALK_OUT).');
  checkClock(new Date(clock()));
  const raw = join(out, 'raw');
  rmSync(raw, { recursive: true, force: true });
  mkdirSync(raw, { recursive: true });

  contextOptions = { ...contextOptions, ...(checks?.contextOptions ?? {}) };   // checksFromEnvironment can carry them (WALK_TIMEZONE, WALK_LOCALE)
  const record = new WalkthroughRecord({ clock, title });
  record.rehearsal = rehearsal;
  const browser = await chromium.launch({ slowMo, headless });
  const contexts = [];
  const pageWindow = new Map();

  // The checks (plan 6b.4) are TypeScript (packet/checks/*.mts): imported only when asked for,
  // so a walkthrough without them runs on plain node. With them, run node with
  // --experimental-strip-types (the walkthrough stage does).
  //   checks: { uiFolder, baselines: { root, repo, walkthrough }, mailpit: { web }, spelling: { repoFolder, base, repo }, ... }
  let engine = null;
  let PageWatch = null;
  const watches = [];
  const stepOptions = new Map();   // step id -> { expected, slowPhone }
  if (checks) {
    ({ PageWatch } = await import('./checks/watch.mts'));
    const { createChecks } = await import('./checks/capture.mts');
    engine = await createChecks({ out, chromium, webkit, contextOptions, ...checks });
  }

  const windowOf = (page) => {
    const name = pageWindow.get(page);
    if (!name) throw new Error('That page isn\'t one of this walkthrough\'s windows (walk.newWindow).');
    return name;
  };

  /** Each step's live findings (what happened in its window while the script ran), its one line, the item's spelling, and the totals. */
  const finishChecks = async () => {
    const live = watches.flatMap((w) => w.findings());
    for (const step of record.steps) {
      step.checks.live = live.filter((f) => f.step === step.id).map(({ step: s, at, ...finding }) => finding);
      engine.finishStep(step.checks, stepOptions.get(step.id)?.expected);
    }
    const { distinctFindings } = await import('./checks/summary.mts');
    let counted = 0;
    let errors = 0;
    for (const step of record.steps) {
      const bad = distinctFindings(step.checks).filter((f) => !f.expected && f.severity !== 'info');
      counted += bad.length;
      errors += bad.filter((f) => f.severity === 'error').length;
    }
    record.checkSummary = { steps: record.steps.length, findings: counted, errors };
    if (checks.spelling) {
      const { checkSpelling, changedFiles } = await import('./checks/spelling.mts');
      const s = checks.spelling;
      const result = await checkSpelling({
        repoFolder: s.repoFolder, uiFolder: checks.uiFolder, repo: s.repo, scratch: join(out, 'spelling'),
        files: s.files ?? changedFiles(s.repoFolder, s.base),
      });
      record.spelling = { files: result.files, words: result.words };
    }
    await engine.close();
    for (const step of record.steps) console.log(`${step.id}: ${step.checks.line}`);
    console.log(`Checks: ${counted} finding${counted === 1 ? '' : 's'} that count (${errors} error${errors === 1 ? '' : 's'}).`);
  };

  const walk = {
    record,
    out,

    /** A new window (its own browser context: its own sign-in), recorded from now. */
    async newWindow(name, options = {}) {
      const context = await browser.newContext({ viewport, recordVideo: { dir: raw, size: viewport }, ...contextOptions, ...options });
      await context.addInitScript(overlay);
      await context.addInitScript(watchActivity);
      const page = await context.newPage();
      limitQuietWaits(page);
      page.on('console', (m) => { if (m.text() === '__walkactive' && record.windows[name]) record.active(name); });
      // Errors and slow requests while the script clicks.
      const watch = engine ? new PageWatch(page, { currentStep: () => (record.steps.length ? record.currentStep().id : undefined), clock }) : null;
      throughNetworkChanges(page, {
        seen: () => record.networkChange(name),
        mark: () => ({ lost: record.networkChangesOf(name), watch: watch?.checkpoint() }),
        forget: (at) => { record.forgetNetworkChanges(name, at.lost); watch?.rewind(at.watch); },
        wait: networkWait,
      });
      if (engine) {
        watches.push(watch);
        // Where each click is in the video.
        await context.addInitScript('addEventListener("click", () => console.debug("__walkclick"), true);');
        page.on('console', (m) => { if (m.text() === '__walkclick') record.click(name); });
      }
      record.addWindow(name);
      contexts.push({ name, context, page });
      pageWindow.set(page, name);
      return page;
    },

    /** Starts Part `label` in this window's video (and ends the one before). */
    part(page, label, partTitle = '') { record.part(windowOf(page), label, partTitle); },

    /** Names the step and shows it in the caption: "Part A, step 1" over the step's words. */
    async step(page, id, text, options = {}) {
      const s = record.step(id, text);
      // options.expected: the console errors, failed requests and so on this step is meant to
      // produce (see checks/findings.mts); options.slowPhone: also load it on a slow phone.
      if (engine) {
        stepOptions.set(s.id, options);
        s.checks = { captures: [], emails: [], slowPhone: [], live: [], unused: [] };
      }
      const heading = s.part ? `Part ${s.part}, step ${String(id).replace(new RegExp(`^${s.part}\\.?`), '')}` : `Step ${id}`;
      await walk.caption(page, `${heading}\n${text}`);
      return s;
    },

    /** Replaces the caption (a second line for what the video can't show, like the tab's title). */
    async caption(page, text) {
      await page.evaluate((t) => window.__setCaption?.(t), captionText(text)).catch(() => {});
      await page.waitForTimeout(rehearsal ? 50 : 900);
    },

    /** An Expect of the current step: its words as the doc has them, whether it held, and what was seen. */
    expect(text, ok, detail = '') {
      const e = record.expect(text, ok, detail);
      console.log(`${e.ok ? 'ok  ' : 'FAIL'} ${record.currentStep().id} ${text}${e.detail ? `: ${e.detail}` : ''}`);
      return e.ok;
    },

    /** A screenshot of this window for the current step, then a pause to read it in the recording. */
    async shot(page, name = '', options = {}) {
      await page.waitForTimeout(300);
      const file = record.nextShot(name);
      await page.screenshot({ path: join(out, file) });
      if (engine && options.checks !== false) {
        const step = record.currentStep();
        const options2 = stepOptions.get(step.id) ?? {};
        // A step's first screenshot is the step's key in the baselines; a later one adds its name.
        const stepKey = step.shots.length === 1 ? step.id : `${step.id}-${slug(name || String(step.shots.length))}`;
        await record.skipping(() => engine.checkShot({ page, stepId: step.id, stepKey, expected: options2.expected, slowPhone: Boolean(options2.slowPhone) }, step.checks));
      }
      await page.waitForTimeout(pause);
      return file;
    },

    note(text) { record.note(text); console.log(`note: ${text}`); },

    /** Closes everything, writes walkthrough.json, and returns the exit code (0 only if every Expect held). */
    async finish() {
      record.close();
      if (engine) await finishChecks();
      for (const { name, context, page } of contexts) {
        const video = page.video();
        await context.close();
        if (video) record.windows[name].video = relative(out, await video.path()).replace(/\\/g, '/');
      }
      await browser.close();
      writeFileSync(join(out, 'walkthrough.json'), JSON.stringify(record.toJSON(), null, 2));
      const failed = record.failures.length;
      if (rehearsal) console.log('A rehearsal: no checks ran, and it doesn\'t count as the item\'s run.');
      console.log(`\n${record.expectCount - failed}/${record.expectCount} Expects held; ${failed} didn't.`);
      if (record.crossedMidnight) console.log('The run crossed midnight: run it again.');
      const lost = record.networkChanged;
      if (lost.length) console.log(`${networkChangedWords(lost)}: run it again.`);
      return failed || record.crossedMidnight || lost.length ? 1 : 0;
    },
  };
  return walk;
}
