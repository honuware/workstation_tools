// What every night check that needs the running site starts with: a blank scratch database and
// server of its own from the slot's build (nightSlot, startFreshSlot), the made-up world in it, and the server stopped at the
// end. `--reuse` keeps whatever is running (for working on a check by hand).
import { flag, nightSlot, readSlot, startFreshSlot, stopSlot, waitForServer } from './slot.mts';
import type { SiteCheck, SlotInfo } from './slot.mts';
import { seedWorld } from './world.mts';
import type { World } from './world.mts';

export interface Site { slot: SlotInfo; world: World }

export async function withSite<T>(args: string[], options: { check: SiteCheck; members?: number; env?: Record<string, string>; log?: (line: string) => void }, body: (site: Site) => Promise<T>): Promise<T> {
  const log = options.log ?? ((line: string) => console.log(line));
  const folder = args[args.indexOf('--slot') + 1];
  const slot = nightSlot(readSlot(folder), options.check);
  const reuse = flag(args, 'reuse');
  if (reuse) await waitForServer(slot.baseUrl, 10); else { log(`Bringing up ${slot.database} and its server on ${slot.baseUrl}`); await startFreshSlot(slot, options.env); }
  try {
    const world = await seedWorld(slot, { members: options.members, log });
    return await body({ slot, world });
  } finally {
    if (!flag(args, 'keep')) await stopSlot(slot);
  }
}
