// A test's own little server, on a port a browser (and Node's fetch) will open.
// `listen(0)` takes any free port, and on Windows that can be one they refuse as unsafe: on 12/15/2026
// it was 6666, the page never opened, and the test's browser kept the gate running for 18 minutes.
import type { Server } from 'node:http';

/** Every port on the Fetch standard's list of bad ports is 10080 or below. */
export const LOWEST_PORT = 20000;

/** Listens on a free port on 127.0.0.1, from 20000 to 59999; returns the port. */
export async function listenLocal(server: Server, pick = (): number => LOWEST_PORT + Math.floor(Math.random() * 40000)): Promise<number> {
  for (let tries = 1; ; tries++) {
    const port = pick();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      return port;
    } catch (e) {
      // In use, or one Windows keeps for itself (Hyper-V): another.
      if (tries >= 50 || !['EADDRINUSE', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    }
  }
}
