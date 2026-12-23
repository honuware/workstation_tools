// The model and effort a stage starts with (Workflow.md § Stages): the table's, then one item's own `model`.
import path from 'node:path';
import { expect, it } from 'vitest';
import { loadWorkflow } from './definitions.ts';
import { getItem } from './items.ts';
import { modelAndEffort } from './sessions.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';

const stages = loadWorkflow(path.join(import.meta.dirname, '..', '..', 'workflow')).stages;

it('an item with a model of its own is built and fixed on it, and still reviewed on the table\'s (12/23)', () => {
  const w = makeWorld();
  writeItemNote(w, 'Tried', { model: 'claude-sonnet-5-6' });
  writeItemNote(w, 'Plain', {});
  const on = (item: string, stage: string) => modelAndEffort(stages.get(stage)!, getItem(item));
  expect(on('Tried', 'build')).toEqual({ model: 'claude-sonnet-5-6', effort: 'medium' });
  expect(on('Tried', 'fix').model).toBe('claude-sonnet-5-6');
  expect(on('Tried', 'review')).toEqual({ model: 'claude-opus-5-6', effort: 'high' });
  expect(on('Plain', 'build')).toEqual({ model: 'claude-opus-5-6', effort: 'medium' });
});
