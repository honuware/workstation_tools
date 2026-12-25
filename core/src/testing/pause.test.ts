import { spawnSync } from 'node:child_process';
import { MessageChannel } from 'node:worker_threads';
import { expect, it } from 'vitest';
import { letWorkerRead } from './pause.ts';

it('letWorkerRead reads a message that came while the worker waited on a process (the nightly Windows run, 12/25)', async () => {
  const { port1, port2 } = new MessageChannel();
  const read: string[] = [];
  port2.on('message', (m: string) => read.push(m));
  try {
    port1.postMessage('answer');
    spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
    expect(read).toEqual([]);
    await letWorkerRead();
    expect(read).toEqual(['answer']);
  } finally {
    port1.close();
  }
});
