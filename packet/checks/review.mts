// What the model review needs from the kit (plan D18 section 1b, 6b.4): numbered boxes over
// the interactive elements on a copy of each capture, frames from the recording after each
// click, the visible text of the page, and one contact sheet per step.
import { mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { drawMarks, removeMarks, pageText } from './page-checks.mts';
import type { Mark } from './page-checks.mts';
import type { CaptureSize } from './sizes.mts';

/**
 * Screenshots the whole page. WebKit takes none taller than 32767 pixels, which a long page passes on a phone with
 * three pixels to a point: that one is taken again at one pixel to a point, with the same layout and all of the page
 * (12/30: Studio Settings stopped two walkthrough runs at their first step).
 */
export async function wholePage(page: any, file: string): Promise<void> {
  try {
    await page.screenshot({ path: file, fullPage: true });
  } catch (e) {
    if (!/screenshot larger than \d+ pixels/.test(String((e as Error)?.message))) throw e;
    await page.screenshot({ path: file, fullPage: true, scale: 'css' });
  }
}

/** Screenshots a copy of the page with a numbered box on each button, link and field; returns what each number is. */
export async function markedCopy(page: any, file: string): Promise<Mark[]> {
  const marks: Mark[] = await page.evaluate(drawMarks);
  try {
    await wholePage(page, file);
  } finally {
    await page.evaluate(removeMarks);
  }
  return marks;
}

export async function visibleText(page: any): Promise<string> {
  return await page.evaluate(pageText);
}

// ---------------------------------------------------------------- the contact sheet

export interface SheetItem { label: string; file: string; size: CaptureSize }

/** Cell sizes: phones a little taller than the rest, each scaled to its own aspect ratio. */
export function sheetCells(items: SheetItem[], phoneHeight = 520, wideHeight = 340): { label: string; file: string; width: number; height: number; row: 'phones' | 'wider' }[] {
  return items.map((item) => {
    const height = item.size.isPhone ? phoneHeight : wideHeight;
    const width = Math.max(60, Math.round(item.size.width * height / item.size.height));
    return { label: item.label, file: item.file, width, height, row: item.size.isPhone ? 'phones' : 'wider' };
  });
}

export function sheetHtml(cells: ReturnType<typeof sheetCells>, images: Map<string, string>): string {
  const cell = (c: (typeof cells)[number]) => `<figure><figcaption>${escapeHtml(c.label)}</figcaption>`
    + `<img style="width:${c.width}px;height:${c.height}px" src="data:image/png;base64,${images.get(c.file) ?? ''}"></figure>`;
  const rows = (['phones', 'wider'] as const).map((row) => `<section>${cells.filter((c) => c.row === row).map(cell).join('')}</section>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;padding:12px;background:#fff;font:600 13px Arial,sans-serif;width:2600px}
    section{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start;margin-bottom:16px}
    figure{margin:0}figcaption{margin-bottom:4px}
    img{display:block;object-fit:cover;object-position:top;border:1px solid #999}
  </style>${rows}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

/** One image of every capture of a step: phones in one row, wider screens in the next. */
export async function makeContactSheet(sheetPage: any, items: SheetItem[], outFile: string): Promise<void> {
  const images = new Map<string, string>();
  for (const item of items) images.set(item.file, readFileSync(item.file).toString('base64'));
  await sheetPage.setViewportSize({ width: 2624, height: 800 });
  await sheetPage.setContent(sheetHtml(sheetCells(items), images), { waitUntil: 'load' });
  await sheetPage.screenshot({ path: outFile, fullPage: true, type: 'jpeg', quality: 72 });
}

// ---------------------------------------------------------------- frames after each click

export interface ClickMark { window: string; step: string; seconds: number }

/** When to take frames: shortly after each click, in seconds into that window's video; clicks closer than half a second share them. */
export function frameTimes(clicks: ClickMark[], offsets: number[] = [0.3, 1.0], maxPerStep = 12): { step: string; window: string; seconds: number; click: number }[] {
  const out: { step: string; window: string; seconds: number; click: number }[] = [];
  const perStep = new Map<string, number>();
  let previous: ClickMark | null = null;
  for (const c of clicks) {
    if (previous && previous.step === c.step && previous.window === c.window && c.seconds - previous.seconds < 0.5) { previous = c; continue; }
    previous = c;
    const n = perStep.get(c.step) ?? 0;
    if (n >= maxPerStep) continue;
    perStep.set(c.step, n + 1);
    for (const o of offsets) out.push({ step: c.step, window: c.window, seconds: Math.round((c.seconds + o) * 100) / 100, click: n + 1 });
  }
  return out;
}

export function frameArgs(input: string, seconds: number, output: string): string[] {
  return ['-y', '-loglevel', 'error', '-ss', seconds.toFixed(2), '-i', input, '-frames:v', '1', '-q:v', '3', output];
}

/** Cuts the frames out of each window's raw video, into `<run>/frames/<step>-c<click>-<seconds>.jpg`. Returns file names by step. */
export function extractFrames(ffmpeg: string, runFolder: string, windows: Record<string, string>, clicks: ClickMark[]): Record<string, string[]> {
  const folder = join(runFolder, 'frames');
  mkdirSync(folder, { recursive: true });
  const byStep: Record<string, string[]> = {};
  for (const t of frameTimes(clicks)) {
    const video = windows[t.window];
    if (!video) continue;
    const name = `${t.step.toLowerCase()}-c${t.click}-${String(Math.round(t.seconds * 10)).padStart(4, '0')}.jpg`;
    try {
      execFileSync(ffmpeg, frameArgs(join(runFolder, video), t.seconds, join(folder, name)));
      (byStep[t.step] ??= []).push(`frames/${name}`);
    } catch {
      // A time past the end of the video has no frame; skip it.
    }
  }
  return byStep;
}
