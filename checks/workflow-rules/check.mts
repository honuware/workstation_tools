// Checks the Markdown workflow (Phase 6 and 6c, Done when C2; Phase 7.5's rule test): every
// numbered rule carries a `(check: …)` and what it cites exists, every Done when criterion has a
// kind and is in the validator's grammar, every prompt but the shared ones ends with a Done when,
// no changing placeholder comes before a prompt's `## This request` (so the fixed part is cached),
// and every placeholder a prompt uses is in Workflow.md's table.
//
// The check itself is the kernel's (core\src\rules.ts, which `wst check rules` runs with the list of
// wst commands and checks as well); this file keeps the command line it had.
//
// Run: node --experimental-strip-types --no-warnings checks/workflow-rules/check.mts [workflow folder]
// Prints one line per problem and exits 1, or prints CLEAN and exits 0. (core\ needs `npm ci` first.)

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkWorkflowRules } from '../../core/src/rules.ts';

export function checkWorkflow(root: string): { files: number; problems: string[] } {
  return checkWorkflowRules(root);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'workflow');
  const { files, problems } = checkWorkflow(root);
  console.log(`${files} files checked`);
  console.log(problems.length ? problems.join('\n') : 'CLEAN');
  process.exitCode = problems.length ? 1 : 0;
}
