// The walkthrough kit (plan "Better using Claude for Agentic development", Phase 3.1, D3).
//
// A phase's walkthrough script is a literal transcription of the walkthrough in its plan
// doc: one line per written click, every Expect asserted word for word. This kit does the
// rest, the same way for every phase and project:
//   - records a video per window (Playwright records one per page), with a caption box and
//     a mouse dot drawn over the page (pointer-events: none, so no check or click changes);
//   - marks where each Part starts and ends in its window's video, so record.mjs can cut a
//     clip per Part and join them in the walkthrough's order;
//   - takes a screenshot per step, named by step, tied to the step's Expect lines;
//   - writes walkthrough.json, which packet.ps1 turns into the note's Walkthrough section;
//   - refuses to start within 15 minutes of midnight, and fails a run that crosses it (the
//     day's money figures change halfway through).
//
// It imports nothing: the script passes in Playwright's chromium, from its own repo.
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

/** Throws when `now` is within the margin before midnight: the run must start and end on one day. */
export function checkClock(now = new Date(), marginMinutes = MIDNIGHT_MARGIN_MINUTES) {
  const minutesLeft = 24 * 60 - (now.getHours() * 60 + now.getMinutes());
  if (minutesLeft <= marginMinutes) {
    throw new Error(`It's ${now.toTimeString().slice(0, 5)}: a walkthrough doesn't start within ${marginMinutes} minutes of midnight, `
      + 'since a run that crosses it changes the day\'s figures halfway through. Start it after midnight.');
  }
}

/** The same calendar day, in local time. */
export function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Get Started!" -> "get-started": safe in a file name and an Obsidian embed. */
export function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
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
    this.openPart = null;
    this.shotCount = 0;
  }

  addWindow(name) {
    if (this.windows[name]) throw new Error(`There's already a window called '${name}'.`);
    this.windows[name] = { startedAt: this.clock(), video: null };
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
      started: this.started.toISOString(),
      finished: this.finished ? this.finished.toISOString() : null,
      crossedMidnight: Boolean(this.crossedMidnight),
      windows: Object.fromEntries(Object.entries(this.windows).map(([k, v]) => [k, v.video])),
      parts: this.parts.map((p) => ({ ...p, start: round(p.start), end: round(p.end) })),
      steps: this.steps,
      notes: this.notes,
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
 * Starts a walkthrough. `out` is the run's folder (packet.ps1 makes media/<item>/run-N and
 * passes it as WALK_OUT); screenshots go there, the raw videos into its raw/ folder.
 * Options: viewport, slowMo (ms between actions), pause (ms held after each screenshot,
 * long enough to read the screen in the recording), title, clock, now (tests).
 */
export async function startWalkthrough({
  chromium, out, viewport = DEFAULT_VIEWPORT, slowMo = 60, pause = 1600, title = '',
  clock = () => Date.now(), headless = true,
} = {}) {
  if (!chromium) throw new Error('Pass Playwright\'s chromium: startWalkthrough({ chromium, out }).');
  if (!out) throw new Error('Pass the run\'s folder: startWalkthrough({ chromium, out }) (packet.ps1 sets WALK_OUT).');
  checkClock(new Date(clock()));
  const raw = join(out, 'raw');
  rmSync(raw, { recursive: true, force: true });
  mkdirSync(raw, { recursive: true });

  const record = new WalkthroughRecord({ clock, title });
  const browser = await chromium.launch({ slowMo, headless });
  const contexts = [];
  const pageWindow = new Map();

  const windowOf = (page) => {
    const name = pageWindow.get(page);
    if (!name) throw new Error('That page isn\'t one of this walkthrough\'s windows (walk.newWindow).');
    return name;
  };

  const walk = {
    record,
    out,

    /** A new window (its own browser context: its own sign-in), recorded from now. */
    async newWindow(name, options = {}) {
      const context = await browser.newContext({ viewport, recordVideo: { dir: raw, size: viewport }, ...options });
      await context.addInitScript(overlay);
      const page = await context.newPage();
      record.addWindow(name);
      contexts.push({ name, context, page });
      pageWindow.set(page, name);
      return page;
    },

    /** Starts Part `label` in this window's video (and ends the one before). */
    part(page, label, partTitle = '') { record.part(windowOf(page), label, partTitle); },

    /** Names the step and shows it in the caption: "Part A, step 1" over the step's words. */
    async step(page, id, text) {
      const s = record.step(id, text);
      const heading = s.part ? `Part ${s.part}, step ${String(id).replace(new RegExp(`^${s.part}\\.?`), '')}` : `Step ${id}`;
      await walk.caption(page, `${heading}\n${text}`);
      return s;
    },

    /** Replaces the caption (a second line for what the video can't show, like the tab's title). */
    async caption(page, text) {
      await page.evaluate((t) => window.__setCaption?.(t), text).catch(() => {});
      await page.waitForTimeout(900);
    },

    /** An Expect of the current step: its words as the doc has them, whether it held, and what was seen. */
    expect(text, ok, detail = '') {
      const e = record.expect(text, ok, detail);
      console.log(`${e.ok ? 'ok  ' : 'FAIL'} ${record.currentStep().id} ${text}${e.detail ? `: ${e.detail}` : ''}`);
      return e.ok;
    },

    /** A screenshot of this window for the current step, then a pause to read it in the recording. */
    async shot(page, name = '') {
      await page.waitForTimeout(300);
      const file = record.nextShot(name);
      await page.screenshot({ path: join(out, file) });
      await page.waitForTimeout(pause);
      return file;
    },

    note(text) { record.note(text); console.log(`note: ${text}`); },

    /** Closes everything, writes walkthrough.json, and returns the exit code (0 only if every Expect held). */
    async finish() {
      record.close();
      for (const { name, context, page } of contexts) {
        const video = page.video();
        await context.close();
        if (video) record.windows[name].video = relative(out, await video.path()).replace(/\\/g, '/');
      }
      await browser.close();
      writeFileSync(join(out, 'walkthrough.json'), JSON.stringify(record.toJSON(), null, 2));
      const failed = record.failures.length;
      console.log(`\n${record.expectCount - failed}/${record.expectCount} Expects held; ${failed} didn't.`);
      if (record.crossedMidnight) console.log('The run crossed midnight: run it again.');
      return failed || record.crossedMidnight ? 1 : 0;
    },
  };
  return walk;
}
