// The walkthrough kit for a desktop app (creator_studio's creator app): walkthrough-kit.mjs's walk.part, step,
// expect, shot and finish, and the same walkthrough.json, recording and contact sheet, but the "page" is the app.
//
// The app runs on made-up data with no network (streams\slot-app.mts), started with `--demo --drive`. It reads one
// JSON command a line on its standard input and answers each with one JSON line on its standard output (the video
// plan's W19 has every command). Controls are named as a person sees them: a button's words, a field's label.
//
//   const { startAppWalkthrough } = await import(process.env.WALK_KIT);
//   const walk = await startAppWalkthrough({ out: process.env.WALK_OUT, slotFolder: process.env.WALK_SLOT });
//   const app = await walk.newWindow('you');
//   walk.part(app, 'A', 'Sessions');
//   await walk.step(app, 'A1', 'Click **Publish** on the left.');
//   await app.click('Publish');
//   walk.expect('The page is headed "Publish"', await app.sees('Publish'));
//   await walk.shot(app, 'publish');
//   process.exit(await walk.finish());
//
// There's no video of a program with no screen, so the app draws a frame (its window, the caption and the pointer)
// around everything the script does; at the end they become the window's video, each shown until the next one.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { captionText, checkClock, WalkthroughRecord } from './walkthrough-kit.mjs';
import { concatList, findFfmpeg } from './record.mjs';

/** ffmpeg's list of frames, each held until the next: `[{ file, at }]` in seconds, to `end`. The last is named twice, as it asks. */
export function frameList(frames, end) {
  const lines = frames.map((f, i) => `${concatList([f.file]).trim()}\nduration ${Math.max(0.04, (frames[i + 1]?.at ?? Math.max(end, f.at + 0.04)) - f.at).toFixed(3)}`);
  return `${lines.join('\n')}\n${concatList([frames[frames.length - 1].file])}`;
}

/** The app's half of the talk: sends a command, and waits for the answer with its number. */
export function talkTo(child, { seconds = 30 } = {}) {
  const waiting = new Map();
  let next = 1;
  let ended = '';
  let errors = '';
  const failAll = (why) => {
    ended = why;
    for (const { reject, timer } of waiting.values()) { clearTimeout(timer); reject(new Error(why)); }
    waiting.clear();
  };
  child.stderr?.on('data', (d) => { errors = (errors + d).slice(-2000); });
  child.stdin.on('error', () => {});   // it ended: the close below says so
  child.on('error', (e) => failAll(`The app couldn't be started: ${e.message}`));
  child.on('close', (code) => failAll(`The app stopped (exit ${code}).${errors.trim() ? ` It said: ${errors.trim()}` : ''}`));
  createInterface({ input: child.stdout }).on('line', (line) => {
    let answer;
    try { answer = JSON.parse(line); } catch { return; }   // something the app printed, not an answer
    const w = waiting.get(answer?.id);
    if (!w) return;
    waiting.delete(answer.id);
    clearTimeout(w.timer);
    if (answer.ok) w.resolve(answer);
    else w.reject(new Error(`${w.what}: ${answer.error ?? 'the app refused it, and said no more'}`));
  });
  return (command) => new Promise((resolve, reject) => {
    if (ended) { reject(new Error(ended)); return; }
    const id = next++;
    const what = `${command.do}${command.name ? ` "${command.name}"` : ''}`;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`${what}: the app didn't answer in ${seconds} seconds.`)); }, seconds * 1000);
    waiting.set(id, { resolve, reject, timer, what });
    child.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
  });
}

async function launchFromSlot(slotFolder, window) {
  const { driveArguments, readAppSlot } = await import('../streams/slot-app.mts');
  return spawn('docker', driveArguments(readAppSlot(slotFolder), window), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Starts a walkthrough of the app. `slotFolder` is the slot whose build runs (WALK_SLOT); `launch(window)` starts the
 * app another way (tests). `pauseMs` is held after each screenshot, long enough to read it in the recording.
 */
export async function startAppWalkthrough({
  out, slotFolder = '', launch = (window) => launchFromSlot(slotFolder, window), title = '', clock = () => Date.now(), pauseMs = 1600, settleMs = 250, seconds = 30,
  ffmpeg = findFfmpeg(), rehearsal = process.env.WALK_REHEARSAL === '1',
} = {}) {
  if (!out) throw new Error("Pass the run's folder: startAppWalkthrough({ out }) (the walkthrough stage sets WALK_OUT).");
  if (!ffmpeg) throw new Error('No ffmpeg: install it (winget install yt-dlp.FFmpeg) or set FFMPEG.');
  if (rehearsal) { pauseMs = 0; settleMs = Math.min(settleMs, 100); }
  checkClock(new Date(clock()));
  const raw = join(out, 'raw');
  rmSync(raw, { recursive: true, force: true });
  mkdirSync(raw, { recursive: true });
  const record = new WalkthroughRecord({ clock, title });
  record.rehearsal = rehearsal;
  const windows = [];

  const save = (file, answer) => {
    if (!answer.png) throw new Error("The app's picture was empty.");
    writeFileSync(file, Buffer.from(answer.png, 'base64'));
  };

  const makeWindow = (name, send, child) => {
    const folder = join(raw, `window-${windows.length + 1}`);
    mkdirSync(folder, { recursive: true });
    const w = { name, child, send, frames: [], caption: '', folder };
    /** One frame of the video: what the window shows now, with the caption and the pointer drawn over it. */
    const frame = async () => {
      if (rehearsal) return;
      const file = join(folder, `${String(w.frames.length + 1).padStart(5, '0')}.png`);
      save(file, await send({ do: 'picture', caption: w.caption, pointer: true }));
      w.frames.push({ file, at: record.at(name) });
      record.active(name);
    };
    /** Something a person does: the app does it, and a frame shows what came of it. */
    const act = async (command) => {
      const answer = await send(command);
      record.click(name);
      await pause(settleMs);
      await frame();
      return answer;
    };
    const look = () => send({ do: 'look' });
    const until = async (what, test, limit) => {
      const started = clock();
      for (;;) {
        const seen = await look();
        if (test(seen)) { await frame(); return seen; }
        if (clock() - started > limit * 1000) throw new Error(`${what}, after ${limit} seconds. The window says: ${String(seen.text ?? '').replace(/\s+/g, ' ').slice(0, 600)}`);
        await pause(200);
        await frame();
      }
    };
    Object.assign(w, {
      frame,
      look,
      /** Clicks the one control a person would call `target`. `within` names the row, card or dialog when several match. */
      click: (target, options = {}) => act({ do: 'click', name: target, ...options }),
      doubleClick: (target, options = {}) => act({ do: 'double_click', name: target, ...options }),
      /** Replaces what a field says. */
      type: (target, text, options = {}) => act({ do: 'type', name: target, text: String(text), ...options }),
      /** Picks an option of a drop-down list. */
      choose: (target, option, options = {}) => act({ do: 'choose', name: target, option, ...options }),
      /** A key, as Qt writes it: "Ctrl+Z", "Return", "Tab". */
      key: (keys) => act({ do: 'key', keys }),
      /** Drags from one control to another, or by an offset: { by: [x, y] }. */
      drag: (target, to, options = {}) => act({ do: 'drag', name: target, ...(typeof to === 'string' ? { to } : to), ...options }),
      /** Drops files of the demo's (names in its demo folder) on a control. */
      dropFiles: (target, files) => act({ do: 'drop_files', name: target, files }),
      /** What the next file dialog answers: names in the demo's folder, or none for Cancel. */
      answerFileDialog: (files) => send({ do: 'answer_file_dialog', files }),
      resize: (width, height) => act({ do: 'resize', width, height }),
      /** Whether the window shows these words now. */
      sees: async (text) => String((await look()).text ?? '').includes(text),
      /** Waits until it does (or, with waitForGone, doesn't). */
      waitFor: (text, limit = 20) => until(`"${text}" never came`, (s) => String(s.text ?? '').includes(text), limit),
      waitForGone: (text, limit = 20) => until(`"${text}" is still there`, (s) => !String(s.text ?? '').includes(text), limit),
      /** One control as `look` lists it: { role, name, text, enabled, checked }. */
      control: async (target, role = '') => ((await look()).controls ?? []).find((c) => c.name === target && (!role || c.role === role)),
    });
    return w;
  };

  const close = async (w) => {
    if (w.child.exitCode === null && w.child.signalCode === null) {
      const gone = new Promise((r) => w.child.once('close', r));
      w.send({ do: 'quit' }).catch(() => {});
      await Promise.race([gone, pause(5000).then(() => { w.child.kill(); })]);
    }
  };

  const walk = {
    record,
    out,

    /** The app, started afresh on new demo data, recorded from now. */
    async newWindow(name) {
      const child = await launch(name);
      const send = talkTo(child, { seconds });
      const hello = await send({ do: 'look' });
      record.addWindow(name);
      const w = makeWindow(name, send, child);
      windows.push(w);
      w.first = hello;
      await w.frame();
      return w;
    },

    part(app, label, partTitle = '') { record.part(app.name, label, partTitle); },

    async step(app, id, text) {
      const s = record.step(id, text);
      const heading = s.part ? `Part ${s.part}, step ${String(id).replace(new RegExp(`^${s.part}\\.?`), '')}` : `Step ${id}`;
      await walk.caption(app, `${heading}\n${text}`);
      return s;
    },

    async caption(app, text) {
      app.caption = captionText(text);
      await app.frame();
      await pause(rehearsal ? 0 : 900);
    },

    /** An Expect of the current step: its words as the doc has them, whether it held, and what was seen. */
    expect(text, ok, detail = '') {
      const e = record.expect(text, ok, detail);
      console.log(`${e.ok ? 'ok  ' : 'FAIL'} ${record.currentStep().id} ${text}${e.detail ? `: ${e.detail}` : ''}`);
      return e.ok;
    },

    /** A screenshot for the current step (without the caption), then a pause to read it in the recording. */
    async shot(app, name = '') {
      await pause(settleMs);
      const file = record.nextShot(name);
      save(join(out, file), await app.send({ do: 'picture' }));
      await app.frame();
      await pause(pauseMs);
      return file;
    },

    note(text) { record.note(text); console.log(`note: ${text}`); },

    /** Closes the app, makes each window's video from its frames, writes walkthrough.json, and returns the exit code. */
    async finish() {
      for (const w of windows) await w.frame().catch(() => {});
      record.close();
      const ends = new Map(windows.map((w) => [w.name, record.at(w.name)]));
      for (const w of windows) await close(w);
      for (const [i, w] of windows.entries()) {
        if (!w.frames.length) continue;
        const list = join(raw, `window-${i + 1}.txt`);
        const video = `raw/window-${i + 1}.mp4`;
        writeFileSync(list, frameList(w.frames, ends.get(w.name)));
        // Even sizes, and every frame at the first one's: the app's window may have been resized on the way.
        execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'scale=1280:800:force_original_aspect_ratio=decrease,pad=1280:800:(ow-iw)/2:(oh-ih)/2,setsar=1',
          '-r', '25', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', join(out, video)]);
        record.windows[w.name].video = video;
      }
      writeFileSync(join(out, 'walkthrough.json'), JSON.stringify(record.toJSON(), null, 2));
      const failed = record.failures.length;
      if (rehearsal) console.log("A rehearsal: it doesn't count as the item's run.");
      console.log(`\n${record.expectCount - failed}/${record.expectCount} Expects held; ${failed} didn't.`);
      if (record.crossedMidnight) console.log('The run crossed midnight: run it again.');
      return failed || record.crossedMidnight ? 1 : 0;
    },
  };
  return walk;
}
