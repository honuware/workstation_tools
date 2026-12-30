import '../../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkWorkflow } from '../check.mts';

const WORKFLOW = '# Workflow\n\n## Placeholders\n\n| `{item}` | the item |\n| `{design_rules}` | the rules |\n';

function scratch(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-rules-'));
  for (const [name, text] of Object.entries({ 'Workflow.md': WORKFLOW, ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const GOOD_PROMPT = [
  '# Build',
  '{design_rules}',
  '## This request',
  'The item: {item}',
  '- **build.R1 Build on the base.** *(check: command C1)*',
  '## Done when',
  '- C1 *(command)* `git status`',
  '',
].join('\n');

test('a clean prompt passes', () => {
  const { problems } = checkWorkflow(scratch({ 'prompts/build.md': GOOD_PROMPT }));
  assert.deepEqual(problems, []);
});

test('a rule without a check is reported', () => {
  const root = scratch({ 'prompts/build.md': GOOD_PROMPT.replace(' *(check: command C1)*', '') });
  assert.match(checkWorkflow(root).problems.join('\n'), /prompts\/build\.md:5 rule without a check/);
});

test('a check on an indented line under the rule counts', () => {
  const rule = '- **build.R1 Build on the base:**\n  1. this\n  2. that\n  *(check: command C1)*';
  const root = scratch({ 'prompts/build.md': GOOD_PROMPT.replace('- **build.R1 Build on the base.** *(check: command C1)*', rule) });
  assert.deepEqual(checkWorkflow(root).problems, []);
});

test('a criterion without a kind, or with an unknown one, is reported', () => {
  const root = scratch({ 'prompts/build.md': GOOD_PROMPT + '- C2 no kind\n- C3 *(guess)* x\n' });
  const problems = checkWorkflow(root).problems.join('\n');
  assert.match(problems, /criterion without a kind/);
  assert.match(problems, /unknown kind "guess"/);
});

test('a prompt with no Done when is reported, but not the shared ones', () => {
  const root = scratch({ 'prompts/build.md': '# Build {item}\n', 'prompts/common.md': '# Common\n' });
  assert.deepEqual(checkWorkflow(root).problems, ['prompts/build.md has no Done when']);
});

test('a changing placeholder before This request is reported; a stable one is not', () => {
  const root = scratch({ 'prompts/build.md': GOOD_PROMPT.replace('{design_rules}', '{design_rules} {item}') });
  assert.deepEqual(checkWorkflow(root).problems, ['prompts/build.md {item} comes before ## This request']);
});

test("a placeholder missing from Workflow.md's table is reported, but not inside a code fence", () => {
  const root = scratch({ 'prompts/build.md': GOOD_PROMPT + '{branch}\n```\n{fenced}\n```\n' });
  assert.deepEqual(checkWorkflow(root).problems, ["prompts/build.md {branch} isn't in Workflow.md's placeholder table"]);
});
