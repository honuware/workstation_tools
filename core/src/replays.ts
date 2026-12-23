// The findings' replays that are running, and where: a slot with one in it isn't free for a stage.
import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from './paths.ts';
import { ownerAlive, readText } from './vault.ts';

export const replaysDir = (): string => path.join(stateDir(), 'batches', 'replays');

const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** Whether a replay the tick started is running in this slot's folder (batch.ts startReplays marks each). */
export const replayingIn = (folder: string): boolean => replaying((slot) => same(slot, folder));

/** The same for a slot's letter, whichever repo's folder the replay has: a letter is one machine's slot. */
export const replayingInSlot = (letter: string): boolean => replaying((slot) => path.basename(slot).toLowerCase() === letter);

function replaying(there: (slot: string) => boolean): boolean {
  if (!fs.existsSync(replaysDir())) return false;
  return fs.readdirSync(replaysDir()).filter((f) => f.endsWith('.json')).some((f) => {
    try {
      const { pid, started, slot } = JSON.parse(readText(path.join(replaysDir(), f)));
      return !!slot && there(String(slot)) && Number(pid) > 0 && ownerAlive(Number(pid), Number(started) || undefined);
    } catch {
      return false;
    }
  });
}
