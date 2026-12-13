// Turns a walkthrough run's window videos into one recording (Phase 3.1, D3):
// a clip per Part, cut from its window's video, joined in the walkthrough's order, as
// H.264 MP4 (Obsidian plays it inline). Then a contact sheet, 24 frames across it, to
// look at before handing the packet over. The raw videos are deleted afterwards.
//
//   node --experimental-strip-types record.mjs <run folder>   (the walkthrough stage's step 6; the frames
//   for the model review come from checks/review.mts, which is TypeScript)
//
// ffmpeg: FFMPEG in the environment, else on the PATH, else WinGet's install.
import { readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const RECORDING = 'walkthrough.mp4';
export const CONTACT_SHEET = 'contact-sheet.jpg';
const PAD = 0.3;

/** The clips to cut: one per Part, padded a little each side, in the walkthrough's order. */
export function clipsFor(walkthrough) {
  const clips = [];
  walkthrough.parts.forEach((p, i) => {
    const video = walkthrough.windows[p.window];
    if (!video) throw new Error(`Part ${p.label}'s window '${p.window}' has no video.`);
    if (p.end === undefined || p.end === null) throw new Error(`Part ${p.label} never ended.`);
    const start = Math.max(0, p.start - PAD);
    clips.push({ label: p.label, video, start, length: p.end + PAD - start, file: `part-${String(i + 1).padStart(2, '0')}-${p.label}.mp4` });
  });
  if (!clips.length) throw new Error('The walkthrough has no Parts, so there is nothing to cut (walk.part).');
  return clips;
}

export function cutArgs(clip, input, output) {
  return ['-y', '-loglevel', 'error', '-ss', clip.start.toFixed(2), '-i', input, '-t', clip.length.toFixed(2),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '26', '-pix_fmt', 'yuv420p', '-r', '25', '-an',
    '-movflags', '+faststart', output];
}

export function concatList(files) {
  return files.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n';
}

/** 24 frames spread over the whole recording, on a 4 by 6 sheet (a frame more is asked for, so the sheet fills). */
export function contactSheetArgs(input, output, seconds) {
  const rate = (25 / Math.max(1, seconds)).toFixed(4);
  return ['-y', '-loglevel', 'error', '-i', input, '-vf', `fps=${rate},scale=480:-1,tile=4x6,format=yuvj420p`, '-frames:v', '1', '-q:v', '4', output];
}

/** ffmpeg's path: FFMPEG, then the PATH, then WinGet's FFmpeg package. Null when there's none. */
export function findFfmpeg({ env = process.env, exists = existsSync, list = safeList } = {}) {
  if (env.FFMPEG) return exists(env.FFMPEG) ? env.FFMPEG : null;
  for (const dir of (env.PATH || env.Path || '').split(';').filter(Boolean)) {
    const candidate = join(dir, 'ffmpeg.exe');
    if (exists(candidate)) return candidate;
  }
  const packages = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages') : null;
  if (!packages) return null;
  for (const pkg of list(packages).filter((n) => /ffmpeg/i.test(n))) {
    for (const build of list(join(packages, pkg))) {
      const candidate = join(packages, pkg, build, 'bin', 'ffmpeg.exe');
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

function safeList(dir) {
  try { return readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory()); } catch { return []; }
}

/** Cuts and joins the run's recording, makes the contact sheet, and removes the raw videos. */
export function makeRecording(runFolder, { ffmpeg = findFfmpeg(), keepRaw = false } = {}) {
  if (!ffmpeg) throw new Error('No ffmpeg: install it (winget install yt-dlp.FFmpeg) or set FFMPEG.');
  const walkthrough = JSON.parse(readFileSync(join(runFolder, 'walkthrough.json'), 'utf8'));
  const clips = clipsFor(walkthrough);
  const files = [];
  for (const clip of clips) {
    const input = isAbsolute(clip.video) ? clip.video : join(runFolder, clip.video);
    const output = join(runFolder, clip.file);
    execFileSync(ffmpeg, cutArgs(clip, input, output));
    files.push(output);
  }
  const list = join(runFolder, 'concat.txt');
  writeFileSync(list, concatList(files));
  const recording = join(runFolder, RECORDING);
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', recording]);
  rmSync(list);
  for (const f of files) rmSync(f);
  if (!keepRaw) rmSync(join(runFolder, 'raw'), { recursive: true, force: true });
  const seconds = Math.round(clips.reduce((n, c) => n + c.length, 0));
  execFileSync(ffmpeg, contactSheetArgs(recording, join(runFolder, CONTACT_SHEET), seconds));
  walkthrough.recording = RECORDING;
  walkthrough.contactSheet = CONTACT_SHEET;
  walkthrough.recordingSeconds = seconds;
  writeFileSync(join(runFolder, 'walkthrough.json'), JSON.stringify(walkthrough, null, 2));
  return { recording, seconds, parts: clips.length };
}

/**
 * The frames for the model review (plan 6b.4): a couple of frames from each window's raw video
 * just after every click, into <run>/frames/, listed in each step's checks.frames. Needs the
 * raw videos, so it runs before they are deleted. Only for a run that had checks (its steps
 * have a `checks` record); the review code is TypeScript, so this needs
 * node --experimental-strip-types.
 */
export async function addFrames(runFolder, { ffmpeg = findFfmpeg() } = {}) {
  const file = join(runFolder, 'walkthrough.json');
  const walkthrough = JSON.parse(readFileSync(file, 'utf8'));
  if (!ffmpeg || !walkthrough.clicks?.length || !walkthrough.steps.some((s) => s.checks)) return 0;
  const { extractFrames } = await import('./checks/review.mts');
  const byStep = extractFrames(ffmpeg, runFolder, walkthrough.windows, walkthrough.clicks);
  let count = 0;
  for (const step of walkthrough.steps) {
    if (step.checks && byStep[step.id]) { step.checks.frames = byStep[step.id]; count += byStep[step.id].length; }
  }
  writeFileSync(file, JSON.stringify(walkthrough, null, 2));
  return count;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const folder = process.argv[2];
  if (!folder) { console.error('Usage: node record.mjs <run folder>'); process.exit(2); }
  try {
    const hadChecks = JSON.parse(readFileSync(join(folder, 'walkthrough.json'), 'utf8')).steps.some((s) => s.checks);
    const r = makeRecording(folder, { keepRaw: hadChecks });
    if (hadChecks) {
      const frames = await addFrames(folder);
      rmSync(join(folder, 'raw'), { recursive: true, force: true });
      console.log(`frames/: ${frames} frames after clicks, for the model review.`);
    }
    console.log(`${RECORDING}: ${r.parts} parts, about ${Math.floor(r.seconds / 60)} min ${r.seconds % 60} s; ${CONTACT_SHEET} beside it.`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
