import { describe, expect, it } from 'vitest';
import { crashBoxUnder, listedPrograms, startedBy } from './crash-box.ts';

describe('a crashed program that waits on an error box (12/31, the creator app)', () => {
  const box = '"creator_tests.exe","24480","Console","1","66,508 K"\r\n';
  const none = 'INFO: No tasks are running which match the specified criteria.\r\n';
  // limited.ts's cmd.exe is 53064, and the tests are under it.
  const processes = '74484,66500\r\n53064,74484\r\n24480,53064\r\n900,4\r\n';
  const asks = (tasks: string, asked: string[] = []) => (command: string): string => { asked.push(command); return command === 'tasklist' ? tasks : processes; };

  it('reads the programs Windows lists, and none from its sentence', () => {
    expect(listedPrograms(box)).toEqual([{ name: 'creator_tests.exe', pid: 24480 }]);
    expect(listedPrograms(none)).toEqual([]);
    expect(listedPrograms('')).toEqual([]);
  });

  it('knows what a process started, through others too, and ends on a loop', () => {
    const parents = new Map([[24480, 53064], [53064, 74484], [7, 8], [8, 7]]);
    expect(startedBy(53064, 24480, parents)).toBe(true);
    expect(startedBy(74484, 24480, parents)).toBe(true);
    expect(startedBy(24480, 53064, parents)).toBe(false);
    expect(startedBy(1, 7, parents)).toBe(false);
  });

  it("names the gate's own program, never someone else's", () => {
    expect(crashBoxUnder(53064, asks(box))).toBe('creator_tests.exe');
    expect(crashBoxUnder(900, asks(box))).toBe('');
  });

  it('asks for every process only when there is a box', () => {
    const asked: string[] = [];
    expect(crashBoxUnder(53064, asks(none, asked))).toBe('');
    expect(asked).toEqual(['tasklist']);
  });
});
