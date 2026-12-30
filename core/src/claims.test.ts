// The claims' ledger (claims.ts): numbers, time limits, and what a number that's over is told.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeClaim, claimProblem, claimsDir, closeClaim, heardFrom, openClaim, openClaims, ownClaim, ownClaimProblem, readClaim, writeWhole } from './claims.ts';
import type { Claim } from './claims.ts';
import { offsetStamp } from './paths.ts';
import { makeWorld } from './testing/world.ts';
import { inZone } from './testing/zone.ts';

const AT = new Date('2026-12-30T10:00:00');
const later = (minutes: number): Date => new Date(AT.getTime() + minutes * 60_000);
const open = (item = 'Beta 1'): Claim => openClaim({ worker: 'this-pc', item, stage: 'build', run: `C:\\runs\\${item}`, slot: 'a', before: [] }, 15, AT);

beforeEach(() => {
  makeWorld();
});
afterEach(() => {
  delete process.env.WST_CLAIM;
});

describe('a claim', () => {
  it('has a number and a time limit, and is a file of its own while it holds', () => {
    const c = open();
    expect(c).toMatchObject({ number: 1, worker: 'this-pc', item: 'Beta 1', stage: 'build', slot: 'a', state: 'open', at: '2026-12-30T10:00:00', until: offsetStamp(later(15)), uploads: [] });
    expect(JSON.parse(fs.readFileSync(path.join(claimsDir(), 'open', '1.json'), 'utf8'))).toEqual(c);
    expect(readClaim(1)).toEqual(c);
    expect(claimProblem(1)).toBe('');
  });

  it("never gets a number that was used, though the claims' files are cleared away", () => {
    closeClaim(open(), 'finished', 'done', AT);
    fs.rmSync(path.join(claimsDir(), 'closed'), { recursive: true });
    expect(open().number).toBe(2);
    writeWhole(path.join(claimsDir(), 'last.json'), { number: 'two' });
    expect(() => open()).toThrow(/doesn't hold the last claim's number/);
  });

  it('holds for its time again each time its worker is heard', () => {
    expect(heardFrom(open(), 15, later(10))).toMatchObject({ heard: '2026-12-30T10:10:00', until: offsetStamp(later(25)), at: '2026-12-30T10:00:00' });
    expect(readClaim(1)?.until).toBe(offsetStamp(later(25)));
  });

  it('has a limit that reads back as the same moment on both sides of a clock change, west and east', () => {
    for (const [zone, moment, until] of [
      ['America/Los_Angeles', '2027-11-07T08:50:00Z', '2027-11-07T01:05:00-08:00'],
      ['America/Los_Angeles', '2027-03-14T09:50:00Z', '2027-03-14T03:05:00-07:00'],
      ['Asia/Kolkata', '2027-11-07T08:50:00Z', '2027-11-07T14:35:00+05:30'],
    ]) {
      inZone(zone, () => {
        const c = heardFrom(open(), 15, new Date(moment));
        expect(c.until).toBe(until);
        expect(new Date(c.until).getTime()).toBe(new Date(moment).getTime() + 15 * 60_000);
      });
    }
  });

  it("is refused once it's over, with why; its record stays, without what was only for giving it back", () => {
    const c = open();
    closeClaim(c, 'taken-back', "this-pc wasn't heard from", later(20));
    expect(openClaims()).toEqual([]);
    expect(readClaim(1)).toMatchObject({ state: 'taken-back', why: "this-pc wasn't heard from", ended: '2026-12-30T10:20:00' });
    expect(readClaim(1)).not.toHaveProperty('before');
    expect(claimProblem(1, 'this-pc')).toBe("Claim 1 (Beta 1's build) is over: this-pc wasn't heard from. Nothing done under it counts any more.");
  });

  it('is refused to another worker, and a number never given is refused', () => {
    open();
    expect(claimProblem(1, 'laptop')).toBe("Claim 1 is this-pc's, not laptop's.");
    for (const n of [0, -1, 2, 1.5, NaN]) expect(claimProblem(n), String(n)).toBe(`There is no claim ${n}.`);
  });

  it('lists the open ones oldest first by number, not by name', () => {
    for (let i = 0; i < 11; i += 1) open(`Beta ${i}`);
    expect(openClaims().map((c) => c.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    changeClaim(readClaim(2)!, { uploads: ['x'] });
    expect(readClaim(2)?.uploads).toEqual(['x']);
  });
});

describe("a session's own claim", () => {
  it('is none for one started the present way, which nothing here refuses', () => {
    expect(ownClaim()).toBe(0);
    expect(ownClaimProblem()).toBe('');
    process.env.WST_CLAIM = '';
    expect(ownClaimProblem()).toBe('');
  });

  it('is a problem once it is over, or was never given', () => {
    const c = open();
    process.env.WST_CLAIM = '1';
    expect(ownClaim()).toBe(1);
    expect(ownClaimProblem()).toBe('');
    closeClaim(c, 'replaced', 'started again', AT);
    expect(ownClaimProblem()).toMatch(/is over: started again/);
    process.env.WST_CLAIM = 'x';
    expect(ownClaimProblem()).toMatch(/There is no claim/);
  });
});
