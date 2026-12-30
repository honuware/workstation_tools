// Imported first by a test of the scripts outside core\: they, and every program they start, use the first owner's own
// settings from this repo, never the machine's.
import { join } from 'node:path';

process.env.WST_OWNER_CONFIG = join(import.meta.dirname, '..', '..', '..', 'owners', 'first-owner', 'owner.config');
delete process.env.WORKSTATION_WORK_VAULT;
delete process.env.WORKSTATION_WORKTREE_ROOT;
