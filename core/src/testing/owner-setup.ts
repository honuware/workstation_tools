// Every test file starts with an owner of its own whose folders don't exist: no test reads the machine's owner.config,
// or the vault, repos or worktrees it names. A test that needs more makes a world (world.ts), which has its own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const folder = path.join(os.tmpdir(), 'wst-no-owner');
const file = path.join(folder, `owner-${process.pid}.config`);
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(file, JSON.stringify({
  name: 'Nobody', folders: { work_vault: path.join(folder, 'vault'), repos: path.join(folder, 'repos'), worktrees: path.join(folder, 'worktrees') },
  machine: { cpus_per_build: 12 }, packs: ['honuware', 'studio-checks', 'platform-requests'],
}, null, 2));
process.env.WST_OWNER_CONFIG = file;
