// Baselines and "seen before" (plan D18 section 1c, 6b.4).
//
// Baselines: the work vault's media\Baselines\<repo>\<walkthrough>\<step>\<size>-<engine>.png,
// one image per step, size and engine, from the latest run that merged. A capture is compared
// with its baseline, with a small tolerance for anti-aliasing, and marked "changed" when it differs.
//
// Seen before: Baselines\seen.md, one line per capture a model has passed. A capture whose
// hash is already there isn't sent to a model again. Hash means exact: one pixel different is
// a different hash. Only a hash with no open finding is skipped.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, appendFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateSync } from 'node:zlib';

// ---------------------------------------------------------------- hashes

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function hashFile(file: string): string {
  return sha256Hex(readFileSync(file));
}

// ---------------------------------------------------------------- PNG and the comparison

export interface Png { width: number; height: number; channels: number; pixels: Uint8Array }

/** A small PNG reader: 8-bit RGB or RGBA, not interlaced (what Chromium and WebKit write). */
export function decodePng(file: Uint8Array): Png {
  const buffer = Buffer.from(file);
  if (buffer.toString('latin1', 1, 4) !== 'PNG') throw new Error('Not a PNG file.');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colourType = 0;
  const data: Buffer[] = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8) throw new Error(`Only 8-bit PNGs are read, not ${body[8]}-bit.`);
      colourType = body[9];
      if (body[12] !== 0) throw new Error('Interlaced PNGs are not read.');
    } else if (type === 'IDAT') {
      data.push(body);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (colourType !== 2 && colourType !== 6) throw new Error(`Only RGB and RGBA PNGs are read, not colour type ${colourType}.`);
  const channels = colourType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      pixels[y * stride + x] = value & 255;
    }
  }
  return { width, height, channels, pixels };
}

export interface CompareOptions {
  /** A channel may differ by this much before a pixel counts as different (anti-aliasing). */
  channelTolerance: number;
  /** Fewer different pixels than this fraction of the image is still "the same". */
  changedFraction: number;
  /** ... and fewer than this many pixels, whatever the image size. */
  minPixels: number;
}

export const DEFAULT_COMPARE: CompareOptions = { channelTolerance: 24, changedFraction: 0.0002, minPixels: 12 };

export interface Comparison { changed: boolean; reason: 'same' | 'size' | 'pixels'; differing: number; total: number }

/** Whether two PNGs differ by more than anti-aliasing. A different size always differs. */
export function compareImages(a: Uint8Array, b: Uint8Array, options: Partial<CompareOptions> = {}): Comparison {
  const o = { ...DEFAULT_COMPARE, ...options };
  const x = decodePng(a);
  const y = decodePng(b);
  if (x.width !== y.width || x.height !== y.height) {
    return { changed: true, reason: 'size', differing: Math.max(x.width * x.height, y.width * y.height), total: Math.max(x.width * x.height, y.width * y.height) };
  }
  const total = x.width * x.height;
  let differing = 0;
  for (let i = 0; i < total; i++) {
    let worst = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(x.pixels[i * x.channels + c] - y.pixels[i * y.channels + c]);
      if (d > worst) worst = d;
    }
    if (worst > o.channelTolerance) differing++;
  }
  const changed = differing >= o.minPixels && differing / total > o.changedFraction;
  return { changed, reason: changed ? 'pixels' : 'same', differing, total };
}

// ---------------------------------------------------------------- baselines

/**
 * The baselines for walkthroughs run on `platform` (a walkthrough.json's, or this machine's): `Baselines` for
 * Windows, `Baselines-linux` for a cloud slot's (the cloud design 3.6.12: Linux draws text differently, so its
 * screenshots are compared only with Linux ones). Each has its own seen.md.
 */
export function defaultBaselinesRoot(platform: string = process.platform): string {
  const vault = process.env.WORKSTATION_WORK_VAULT || 'C:\\Users\\mason\\Documents\\Obsidian\\Agent Work';
  return join(vault, 'media', platform === 'win32' ? 'Baselines' : 'Baselines-linux');
}

export function baselinePath(root: string, repo: string, walkthrough: string, step: string, captureId: string): string {
  return join(root, repo, walkthrough, step, `${captureId}.png`);
}

export interface BaselineTarget { root: string; repo: string; walkthrough: string }

/** How a capture stands against its baseline: none yet, the same, or changed. */
export function compareWithBaseline(target: BaselineTarget, step: string, captureId: string, file: string, options: Partial<CompareOptions> = {}): 'new' | 'same' | 'changed' {
  const baseline = baselinePath(target.root, target.repo, target.walkthrough, step, captureId);
  if (!existsSync(baseline)) return 'new';
  return compareImages(readFileSync(baseline), readFileSync(file), options).changed ? 'changed' : 'same';
}

/**
 * On merge: this run's captures replace the baselines for the steps it ran. `runFolder` has
 * walkthrough.json, whose steps list their captures (checks.captures[].file, relative to it).
 * Returns what it copied. A step the run didn't capture keeps its baseline.
 */
export function promoteBaselines(runFolder: string, target: BaselineTarget, onlySteps?: string[]): { copied: number; steps: string[] } {
  const walkthrough = JSON.parse(readFileSync(join(runFolder, 'walkthrough.json'), 'utf8'));
  let copied = 0;
  const steps = new Set<string>();
  for (const step of walkthrough.steps ?? []) {
    for (const capture of step.checks?.captures ?? []) {
      if (!capture.file || !capture.stepKey) continue;
      if (onlySteps && !onlySteps.includes(step.id) && !onlySteps.includes(capture.stepKey)) continue;
      const to = baselinePath(target.root, target.repo, target.walkthrough, capture.stepKey, capture.id);
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(runFolder, capture.file), to);
      copied++;
      steps.add(capture.stepKey);
    }
    // The step's ARIA snapshot (6d.3) goes with its captures.
    for (const stepKey of new Set<string>((step.checks?.captures ?? []).map((c: any) => c.stepKey).filter(Boolean))) {
      if (onlySteps && !onlySteps.includes(step.id) && !onlySteps.includes(stepKey)) continue;
      const aria = join(runFolder, 'captures', stepKey, 'aria.yml');
      if (existsSync(aria)) copyFileSync(aria, join(target.root, target.repo, target.walkthrough, stepKey, 'aria.yml'));
    }
  }
  return { copied, steps: [...steps] };
}

/** Every baseline image under a walkthrough's folder (for tests and listings). */
export function listBaselines(root: string, repo: string, walkthrough: string): string[] {
  const base = join(root, repo, walkthrough);
  if (!existsSync(base)) return [];
  const out: string[] = [];
  for (const step of readdirSync(base)) {
    const folder = join(base, step);
    if (!statSync(folder).isDirectory()) continue;
    for (const file of readdirSync(folder)) if (file.endsWith('.png')) out.push(join(step, file));
  }
  return out.sort();
}

// ---------------------------------------------------------------- seen.md

export type SeenStatus = 'passed' | 'noted' | 'open';

export interface SeenRecord { hash: string; model: string; date: string; status: SeenStatus; findings: string }

/**
 * One line per capture a model looked at:
 *   sha256:<64 hex> | <model> | <yyyy-MM-dd> | <passed|noted|open> | <findings, or ->
 * `passed`: nothing found. `noted`: findings, none still open (fixed, or accepted by you).
 * `open`: a finding nobody has resolved.
 */
export function formatSeenLine(r: SeenRecord): string {
  const findings = r.findings.trim() ? r.findings.replace(/\s*\|\s*/g, ' / ').replace(/\s+/g, ' ').trim() : '-';
  return `sha256:${r.hash} | ${r.model} | ${r.date} | ${r.status} | ${findings}`;
}

const SEEN_LINE = /^sha256:([0-9a-f]{64}) \| ([^|]+?) \| (\d{4}-\d{2}-\d{2}) \| (passed|noted|open) \| (.*)$/;

export function parseSeen(text: string): SeenRecord[] {
  const out: SeenRecord[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = SEEN_LINE.exec(line.trim());
    if (m) out.push({ hash: m[1], model: m[2], date: m[3], status: m[4] as SeenStatus, findings: m[5] === '-' ? '' : m[5] });
  }
  return out;
}

export interface SeenDecision { send: boolean; reason: 'new' | 'open-finding' | 'seen'; earlierFindings: string[] }

/** Skip a capture whose exact hash a model already passed with no open finding; send any other. */
export function seenDecision(hash: string, records: SeenRecord[]): SeenDecision {
  const mine = records.filter((r) => r.hash === hash);
  if (!mine.length) return { send: true, reason: 'new', earlierFindings: [] };
  if (mine.some((r) => r.status === 'open')) return { send: true, reason: 'open-finding', earlierFindings: mine.filter((r) => r.findings).map((r) => r.findings) };
  return { send: false, reason: 'seen', earlierFindings: [...new Set(mine.filter((r) => r.findings).map((r) => r.findings))] };
}

export function readSeen(file: string): SeenRecord[] {
  return existsSync(file) ? parseSeen(readFileSync(file, 'utf8')) : [];
}

/** Appends records (a line each), creating seen.md with its header when it isn't there. */
export function appendSeen(file: string, records: SeenRecord[]): void {
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file)) {
    appendFileSync(file, '# Seen before\n\nOne line per capture a model passed: hash, model, date, status, findings. Written by packet/checks; see the plan, D18 1c.\n\n');
  }
  appendFileSync(file, records.map((r) => formatSeenLine(r) + '\n').join(''));
}

export function today(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
