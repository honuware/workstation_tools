// Batch requests (8.5) through WST_BATCH_FAKE's files: what each step of the credit sends, the
// seen-before record, a design stage waiting on planted batches (Done when C5), a resend, and P6.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendSeen, defaultBaselinesRoot } from '../../packet/checks/baselines.mts';
import { run as runChecksCli } from '../../packet/checks/cli.mts';
import { allRecords, buildRequest, cacheOrderProblems, parseDesignAnswer, collectBatches, dueRequests, opportunityEntries, promptParts, queueDue, readRecord, requestCost, requestDefs, screenshotPlan, seenFile, sendBatch, sendDue, sendingMark } from './batch.ts';
import { getFinding, getItem, list, prop } from './items.ts';
import { parseArgs, writeItem } from './kernel.ts';
import { recordFinding, recordRequestFinding } from './tasks.ts';
import type { Item } from './items.ts';
import { workflowDir } from './paths.ts';
import { creditWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { readText, withLock } from './vault.ts';

const ITEM = 'Beta 1';
const AT = new Date('2026-12-10T12:00:00');
const later = (minutes: number): Date => new Date(AT.getTime() + minutes * 60_000);
let w: World;
let fake: string;

beforeEach(() => {
  w = creditWorld();
  fake = path.join(w.root, 'batch-fake');
  process.env.WST_BATCH_FAKE = fake;
  process.env.WST_NOW = AT.toISOString();
});
afterEach(() => {
  for (const k of ['WST_BATCH_FAKE', 'WST_NOW', 'WST_WORKFLOW_DIR']) delete process.env[k];
});

/** A walkthrough run with one changed step: a phone, a tablet and a desktop capture, the desktop one flagged by a script. */
function plantRun(): void {
  const folder = path.join(w.vault, 'media', ITEM, 'run-1');
  fs.mkdirSync(folder, { recursive: true });
  const capture = (id: string, size: string, hash: string, flagged = false): Record<string, unknown> => {
    fs.writeFileSync(path.join(folder, `${id}.png`), 'not really a png');
    return {
      id, stepKey: 'A1', size, engine: 'chromium', file: `${id}.png`, hash, baseline: 'changed', seen: { send: true, reason: 'new', earlierFindings: [] },
      findings: flagged ? [{ source: 'layout', kind: 'overflow', severity: 'error', detail: '.card is wider than the screen' }] : [],
    };
  };
  fs.writeFileSync(path.join(folder, 'A1-sheet.png'), 'not really a png');
  const data = {
    started: '2026-12-10T11:00:00', expectCount: 1, failed: 0, parts: [{ label: 'A', title: 'Open' }],
    steps: [{ id: 'A1', text: 'Open the page', part: 'A', shots: [], expects: [{ text: 'It opens', ok: true }], checks: {
      captures: [capture('c1', 'phone', H1), capture('c2', 'tablet', H2), capture('c3', 'desktop', H3, true)],
      emails: [], slowPhone: [], live: [], unused: [], contactSheet: 'A1-sheet.png',
    } }],
  };
  fs.writeFileSync(path.join(folder, 'walkthrough.json'), JSON.stringify(data, null, 2));
}

function waitingForDesign(props: Record<string, unknown> = {}): Item {
  writeItemNote(w, ITEM, { status: 'waiting-batch', stage: 'design', stage_state: 'done', changed_steps: 1, user_surface: 1, waiting: 'waits for the screenshot reviews', ...props }, 'Active');
  plantRun();
  return getItem(ITEM);
}

/** The fake API's answers for a batch: each request answered with `text`, or as `texts` says by custom id. */
function answer(id: string, text: string, texts: Record<string, string> = {}): void {
  const lines = readRecord(id).requests.map((r) => JSON.stringify({
    custom_id: r.custom_id,
    result: { type: 'succeeded', message: { model: r.model, content: [{ type: 'text', text: texts[r.custom_id] ?? text }], usage: { input_tokens: 2000, output_tokens: 100, cache_read_input_tokens: 1500 } } },
  }));
  fs.writeFileSync(path.join(fake, `${id}.results.jsonl`), lines.join('\n') + '\n');
}

/** A batch's record in another state. */
function writeRecordAs(id: string, state: 'in' | 'lost'): void {
  fs.writeFileSync(path.join(w.state, 'batches', `${id}.json`), JSON.stringify({ ...readRecord(id), state }));
}

const [H1, H2, H3] = ['a', 'b', 'c'].map((c) => c.repeat(64));
const OK = 'VERDICT: ok\nCHECKS:\n- the card fits\nFINDINGS:\n- none\n';

describe("triage of a studio's request (P10.8)", () => {
  it('is told where it came from, and its answer makes the work item under the name the kernel gives it', async () => {
    const workflow = path.join(process.env.WST_WORKFLOW_DIR!, 'Workflow.md');
    fs.writeFileSync(workflow, fs.readFileSync(workflow, 'utf8').replace('| Repo | `knottyyoga` |', '| Repo | `app` |'));
    const request = withLock(() => recordRequestFinding('www.example.com', 12, 'Let members pause.'));
    const body = path.join(w.root, 'friction.md');
    fs.writeFileSync(body, 'No sign it worked.');
    const explored = withLock(() => recordFinding(parseArgs(['--kind', 'friction', '--source', 'explore', '--page', '/', '--title', 'Add says nothing', '--body-file', body])));
    queueDue('triage', '', { findings: [request, explored] });
    expect((await sendDue(later(1))).join('\n')).toMatch(/sent msgbatch_fake_001: triage for findings, 2 request\(s\)/);
    const sent = fs.readFileSync(path.join(fake, 'msgbatch_fake_001.requests.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).params.messages[0].content[0].text as string);
    expect(sent[0]).toContain("\nnone: this is a studio's request");
    expect(sent[0]).not.toContain('\nnone: this is an explore finding');
    expect(sent[1]).toContain('\nnone: this is an explore finding');

    answer('msgbatch_fake_001', 'no answer', { t1: [
      `FINDING: ${request}`, 'REPRODUCED: not applicable', 'DUPLICATE: no', 'PART OF THE ITEM: not applicable', 'PART WHY: a studio asked for it.',
      'SIGNIFICANT: not applicable', 'SIGNIFICANT WHY: a studio asked for it.', 'OUTCOME: new work item', 'PRIORITY: 1 Urgent', 'TELL: no', 'CALLS:',
      `wst recordDecision --finding "${request}" --decision "new work item" --reason "approved"`, `wst createTask --name "Do this first" --finding "${request}" --priority "1 Urgent"`,
    ].join('\n') });
    await collectBatches(later(5));
    expect(getItem('Studio request 12').props).toMatchObject({ status: 'queued', repo: '[[app]]', priority: '3 Normal' });
    expect(prop(getFinding(request), 'status')).toBe('queued');
  });
});

describe('the tick', () => {
  it("moves the notes to their folders before it sends the batches, which can take ten minutes (12/22)", async () => {
    const { tick } = await import('./tick.ts');
    writeItemNote(w, ITEM, { status: 'active', stage: 'build', stage_state: 'pending' }, 'For you');
    const active = path.join(w.vault, 'Active', `${ITEM}.md`);
    let atSending: boolean | null = null;
    // The batches' first step reads the due requests: where the note is by then is what Mason sees while they go.
    const real = fs.readdirSync;
    const spy = vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      if (atSending === null && path.basename(String(p)) === 'due') atSending = fs.existsSync(active);
      return (real as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readdirSync);
    queueDue('sorting', ITEM);
    atSending = null;
    try {
      await tick({ _: [], quiet: true } as never);
    } finally {
      spy.mockRestore();
    }
    expect(atSending).toBe(true);
  });
});

describe('the sorting request', () => {
  it("is sent with the item's phase (run 0827 held it back for a hole in {phase})", async () => {
    const file = writeItemNote(w, ITEM, { status: 'active', stage: 'merge', stage_state: 'done', phase: '7.9' }, 'Active');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/## Opportunities for improvement\s*\n[^#]*/, '## Opportunities for improvement\n\n- **O1** A sticky header would help on long pages.\n\n'));
    queueDue('sorting', ITEM);
    const lines = await sendDue(later(1));
    expect(lines.join('\n')).not.toMatch(/has no value/);
    const sorting = allRecords().find((r) => r.purpose === 'sorting')!;
    expect(fs.readFileSync(sorting.file, 'utf8')).toContain(`${ITEM}, phase 7.9`);
  });

  it('leaves out a withdrawn entry, and goes not at all when every entry is withdrawn (12/18)', () => {
    const text = '## Opportunities for improvement\n\n- **O1** (caught by the walkthrough) Focus moved. *Where:* A3.\n  - Withdrawn: no step caught it.\n- **O2** (caught by the walkthrough) The doc\'s step 1 was wrong. *Where:* A1.\n\n## Next\n';
    expect(opportunityEntries(text)).toBe("- **O2** (caught by the walkthrough) The doc's step 1 was wrong. *Where:* A1.");
    expect(opportunityEntries(text.replace(/- \*\*O2\*\*.*\n/, ''))).toBe('');
  });

  it('is sent for an item made from a finding, which has no phase (12/17)', async () => {
    const file = writeItemNote(w, ITEM, { status: 'completed', stage: 'ci', stage_state: 'done', doc: '', phase: '' }, 'Active');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/## Opportunities for improvement\s*\n[^#]*/, '## Opportunities for improvement\n\n- **O1** A sticky header would help on long pages.\n\n'));
    queueDue('sorting', ITEM);
    expect((await sendDue(later(1))).join('\n')).not.toMatch(/has no value/);
    expect(dueRequests()).toEqual([]);
    expect(fs.readFileSync(allRecords()[0].file, 'utf8')).toContain(`${ITEM}, phase (none)`);
  });
});

describe("the design answer's form", () => {
  it('takes a step, several, or all (a DR28 inconsistency is across steps), and refuses a step not in the request', () => {
    const steps = new Set(['A1', 'A2', 'A3']);
    const rules = new Set(['DR9', 'DR28']);
    const ok = parseDesignAnswer([
      'DEFECT: DR9 | A1 | phone | The total line runs off the right edge.',
      'DEFECT: DR28 | all | webkit vs chromium | Remove looks different by engine.',
      'SUGGESTION: A1, A3 | all | Set the total apart from the form. | general: no',
    ].join('\n'), rules, steps);
    expect(ok.problems).toEqual([]);
    expect(ok.defects.map((d) => d.step)).toEqual(['A1', 'all']);
    expect(parseDesignAnswer('DEFECT: DR9 | B7 | phone | Off the edge.', rules, steps).problems).toEqual(["B7 isn't a changed step in the request."]);
  });
});

describe('a request', () => {
  it('sends the fixed instructions first, marked for caching, and never the Done when', () => {
    const def = requestDefs().get('design')!;
    plantRun();
    const r = buildRequest(def, 'design', { item: ITEM, phase: '7.9', plan_text: 'Change the greeting.', design_rules: 'DR1 Nothing overflows.', review_findings: '- A1: nothing found', contact_sheets: path.join(w.vault, 'media', ITEM, 'run-1', 'A1-sheet.png') });
    expect(r.params.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(r.params.system[0].text).toContain('DR1 Nothing overflows.');
    const user = r.params.messages[0].content;
    expect(user[0]).toMatchObject({ type: 'text', text: expect.stringContaining('**Item:** Beta 1, phase 7.9.') });
    expect(user[0].type === 'text' && user[0].text).not.toContain('## Done when');
    expect(user[1]).toMatchObject({ type: 'image', source: { media_type: 'image/png' } });
    expect(r.params.output_config).toEqual({ effort: 'medium' });
    expect(() => buildRequest(def, 'design', { item: ITEM })).toThrow(/has no value for \{design_rules\}; a request is never sent with a hole in it/);
  });

  it("names the owner in the cached part: a name is as fixed as the instructions", () => {
    const def = requestDefs().get('triage')!;
    const text = readText(path.join(workflowDir(), 'prompts', 'triage.md'));
    const r = buildRequest(def, 'x', Object.fromEntries([...text.matchAll(/\{(\w+)\}/g)].filter((m) => m[1] !== 'owner').map((m) => [m[1], 'x'])));
    expect(r.params.system[0].text).toMatch(/\bMason\b/);
    expect(JSON.stringify(r.params)).not.toContain('{owner}');
  });

  it("keeps every batch prompt's placeholders after `## This request`, so its start is cached", () => {
    for (const def of requestDefs().values()) {
      const file = path.join(workflowDir(), 'prompts', `${def.prompt}.md`);
      expect(cacheOrderProblems(readText(file), def.prompt), def.prompt).toEqual([]);
    }
    expect(cacheOrderProblems('## Fixed instructions\nFor {item}.\n## This request\nx', 'p')[0]).toMatch(/\{item\} comes before/);
    expect(promptParts('## Fixed instructions\nA\n## This request\nB\n## Done when\nC', 'p')).toEqual({ fixed: '## Fixed instructions\nA', request: 'B' });
  });

  it("costs its usage at the batch prices (P1)", () => {
    // Haiku: 1000 in at 0.05, 100 out at 0.25, 1000 cache reads at 0.005 per million.
    expect(requestCost('claude-haiku-5-5', { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 1000 })).toBeCloseTo((50 + 25 + 5) / 1_000_000, 12);
    expect(() => requestCost('claude-none', {})).toThrow(/no batch price for claude-none/);
  });
});

describe('what a screenshot batch sends', () => {
  const sent = (item: Item, step: number): string[] => screenshotPlan(item, step).map((p) => `${p.meta.request === 'screenshot review' ? 'haiku' : 'sonnet'} ${p.meta.capture}`);

  it('follows the step-down: Sonnet on the phone and the flagged, then only the flagged, then no in-between sizes', () => {
    const item = waitingForDesign();
    expect(sent(item, 0)).toEqual(['haiku c1', 'sonnet c1', 'haiku c2', 'haiku c3', 'sonnet c3']);
    expect(sent(item, 1)).toEqual(['haiku c1', 'haiku c2', 'haiku c3', 'sonnet c3']);
    expect(sent(item, 2)).toEqual(['haiku c1', 'haiku c3', 'sonnet c3']);
  });

  it('gives each capture its own custom id when a step captured twice (the API refuses a batch with two alike)', async () => {
    const item = waitingForDesign();
    // A step that captures two screens ("C2" and "C2-person"): the same capture ids, told apart by stepKey.
    const file = path.join(w.vault, 'media', ITEM, 'run-1', 'walkthrough.json');
    const data = JSON.parse(readText(file));
    const caps = data.steps[0].checks.captures;
    caps.push(...caps.map((c: Record<string, unknown>, i: number) => ({ ...c, stepKey: 'A1-person', hash: String(i + 4).repeat(64) })));
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
    const plan = screenshotPlan(item, 1);
    const ids = plan.map((p) => p.meta.custom_id);
    expect(new Set(ids).size).toBe(ids.length);
    // The answers come back to the capture each was asked about.
    const record = (await sendBatch('screenshots', ITEM, plan, AT)).record!;
    const person = plan.find((p) => p.meta.custom_id.includes('person') && p.meta.capture === 'c2')!.meta.custom_id;
    answer(record.id, OK, { [person]: 'VERDICT: findings\nCHECKS:\n- the name fits\nFINDINGS:\n- page: cut off: the name is cut off\n' });
    await collectBatches(later(10));
    const after = JSON.parse(readText(file)).steps[0].checks.captures;
    expect(after.filter((c: any) => c.findings.some((f: any) => f.source === 'review')).map((c: any) => `${c.stepKey} ${c.id}`)).toEqual(['A1-person c2']);
  });

  it("goes by a Linux run's own seen.md and baselines (a cloud slot's walkthrough, the cloud design 3.6.12)", () => {
    const item = waitingForDesign();
    const file = path.join(w.vault, 'media', ITEM, 'run-1', 'walkthrough.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(readText(file)), platform: 'linux' }));
    // Seen on Windows only: a Linux capture with the same hash is still new.
    const fresh = sent(item, 0);
    expect(fresh).toContain('haiku c1');
    appendSeen(seenFile(), [{ hash: H1, model: 'claude-haiku-5-5', date: '2026-12-09', status: 'passed', findings: '' }]);
    expect(sent(item, 0)).toEqual(fresh);
    appendSeen(seenFile('linux'), [{ hash: H1, model: 'claude-haiku-5-5', date: '2026-12-09', status: 'passed', findings: '' }]);
    expect(sent(item, 0)).toEqual(['haiku c2', 'haiku c3', 'sonnet c3']);
    expect(seenFile('linux')).toBe(path.join(w.vault, 'media', 'Baselines-linux', 'seen.md'));
    expect(defaultBaselinesRoot('linux')).toBe(path.join(w.vault, 'media', 'Baselines-linux'));
    expect(defaultBaselinesRoot('win32')).toBe(path.join(w.vault, 'media', 'Baselines'));
    // On merge, a Linux run's captures go into the Linux baselines.
    const lines: string[] = [];
    expect(runChecksCli(['promote-baselines', path.dirname(file), '--repo', 'app', '--walkthrough', 'tour'], (l) => lines.push(l))).toBe(0);
    expect(lines[0]).toContain(path.join(w.vault, 'media', 'Baselines-linux', 'app', 'tour'));
    expect(fs.existsSync(path.join(w.vault, 'media', 'Baselines-linux', 'app', 'tour', 'A1', 'c1.png'))).toBe(true);
    expect(fs.existsSync(path.join(w.vault, 'media', 'Baselines', 'app'))).toBe(false);
  });

  it("doesn't send a capture seen before with no open finding", () => {
    const item = waitingForDesign();
    appendSeen(seenFile(), [{ hash: H1, model: 'claude-haiku-5-5', date: '2026-12-09', status: 'passed', findings: '' }, { hash: H3, model: 'claude-haiku-5-5', date: '2026-12-09', status: 'open', findings: 'page: cut off: the card' }]);
    expect(sent(item, 0)).toEqual(['haiku c2', 'haiku c3', 'sonnet c3']);
  });
});

describe('a tick stopped while sending', () => {
  it('never sends (or pays for) the same request twice', async () => {
    const item = waitingForDesign();
    const plan = screenshotPlan(item, 0);
    const sentFiles = (): number => (fs.existsSync(fake) ? fs.readdirSync(fake).filter((f) => f.endsWith('.requests.jsonl')).length : 0);
    // Sent and recorded, but the tick stopped before the due file went: the next tick finishes the bookkeeping only.
    const first = (await sendBatch('screenshots', ITEM, plan, AT, 'due-1.json')).record!;
    const again = await sendBatch('screenshots', ITEM, plan, AT, 'due-1.json');
    expect(again.record?.id).toBe(first.id);
    expect(sentFiles()).toBe(1);
    expect(list(getItem(ITEM), 'batches')).toEqual([first.id]);
    // Stopped between the send and its record: the mark has no batch id, so it isn't sent again.
    fs.mkdirSync(path.dirname(sendingMark('due-2.json')), { recursive: true });
    fs.writeFileSync(sendingMark('due-2.json'), JSON.stringify({ at: 'then', requests: plan.length }));
    const cut = await sendBatch('screenshots', ITEM, plan, AT, 'due-2.json');
    expect(cut.record).toBeNull();
    expect(cut.why).toMatch(/may have gone already; it is not sent twice/);
    expect(sentFiles()).toBe(1);
  });

  it('takes a batch made by a send that timed out as the request\'s, and never sends it again (12/21: 30 screenshots batches paid for and lost)', async () => {
    waitingForDesign();
    queueDue('screenshots', ITEM);
    const sentFiles = (): number => (fs.existsSync(fake) ? fs.readdirSync(fake).filter((f) => f.endsWith('.requests.jsonl')).length : 0);
    fs.mkdirSync(fake, { recursive: true });
    fs.writeFileSync(path.join(fake, 'timeout-next'), '');
    expect((await sendDue(later(1))).join('\n')).toMatch(/screenshots for Beta 1 not sent: .*timed out/);
    expect(sentFiles()).toBe(1);
    expect(allRecords()).toEqual([]);
    const shots = (): unknown[] => dueRequests().filter((d) => d.due.purpose === 'screenshots');
    expect(shots()).toHaveLength(1);
    expect((await sendDue(later(12))).join('\n')).toMatch(/sent msgbatch_fake_001: screenshots for Beta 1/);
    expect(allRecords().filter((r) => r.purpose === 'screenshots').map((r) => r.id)).toEqual(['msgbatch_fake_001']);
    expect(list(getItem(ITEM), 'batches')).toContain('msgbatch_fake_001');
    expect(shots()).toEqual([]);
  });

  it('looks for a batch a timed-out send may yet make for half an hour, then takes it as lost, and never sends it again', async () => {
    waitingForDesign();
    queueDue('screenshots', ITEM);
    fs.mkdirSync(fake, { recursive: true });
    fs.writeFileSync(path.join(fake, 'timeout-next'), '');
    await sendDue(later(1));
    // Not made yet: the API can make it minutes later.
    for (const f of fs.readdirSync(fake).filter((x) => x.endsWith('.requests.jsonl'))) fs.renameSync(path.join(fake, f), path.join(fake, `${f}.unmade`));
    const shots = (): unknown[] => dueRequests().filter((d) => d.due.purpose === 'screenshots');
    expect((await sendDue(later(12))).join('\n')).toMatch(/screenshots for Beta 1 not sent: its send timed out .* looked for again/);
    expect(shots()).toHaveLength(1);
    expect(allRecords().filter((r) => r.purpose === 'screenshots')).toEqual([]);
    expect((await sendDue(later(35))).join('\n')).toMatch(/screenshots for Beta 1 not sent: .*it is not sent twice/);
    expect(shots()).toEqual([]);
    expect(allRecords().filter((r) => r.purpose === 'screenshots')).toEqual([]);
  });
});

describe('a design stage waiting on batches', () => {
  it('waits for both screenshot batches, then for the design batch, and moves on only once its answers are written', async () => {
    const item = waitingForDesign();
    const plan = screenshotPlan(item, 0);
    const first = (await sendBatch('screenshots', ITEM, plan.slice(0, 2), AT)).record!;
    const second = (await sendBatch('screenshots', ITEM, plan.slice(2), AT)).record!;
    expect(list(getItem(ITEM), 'batches')).toEqual([first.id, second.id]);

    await collectBatches(later(10));
    expect(dueRequests()).toEqual([]);
    answer(first.id, OK);
    await collectBatches(later(20));
    expect(readRecord(first.id).state).toBe('in');
    expect(dueRequests()).toEqual([]);
    expect(prop(getItem(ITEM), 'status')).toBe('waiting-batch');

    answer(second.id, OK);
    const lines = await collectBatches(later(30));
    expect(lines).toContain(`design for ${ITEM} is due`);
    // The answers went where the table says: seen.md, and the step's line in ## Walkthrough.
    expect(readText(seenFile())).toContain(H1);
    expect(getItem(ITEM).text).toContain('## Walkthrough');

    await sendDue(later(31));
    const design = allRecords().find((r) => r.purpose === 'design')!;
    expect(design.requests[0]).toMatchObject({ model: 'claude-opus-5-6', steps: 'A1' });
    expect(list(getItem(ITEM), 'batches')).toContain(design.id);
    await collectBatches(later(45));
    await sendDue(later(46));
    expect(getItem(ITEM).props).toMatchObject({ status: 'waiting-batch', stage: 'design' });
    expect(prop(getItem(ITEM), 'design_answered')).toBe('');

    answer(design.id, 'CLEAN: Nothing in the changed step breaks a rule.\n');
    await collectBatches(later(55));
    const done = getItem(ITEM);
    expect(done.props).toMatchObject({ status: 'for-you', stage: 'design', stage_state: 'done' });
    expect(prop(done, 'design_answered')).toBe('');
    expect(list(done, 'batches')).toEqual([]);
    expect(done.text).toMatch(/\*Design review, .*: 1 changed steps, 0 defects, 0 suggestions\.\*/);
    // Each answer's cost went to the per-item share.
    const ledger = readText(path.join(w.state, 'credit.jsonl')).trim().split('\n').map((l) => JSON.parse(l));
    expect(ledger.map((x) => x.share)).toEqual(['items', 'items', 'items']);
  });

  it("doesn't take an answered design batch for the recheck: a retried send leaves it off the item, and one left on it doesn't stop the recheck (12/23)", async () => {
    const plan = screenshotPlan(waitingForDesign({ waiting_since: '2026-12-10T11:59:00' }), 0);
    const first = (await sendBatch('design', ITEM, plan, AT, 'due-design.json')).record!;
    writeRecordAs(first.id, 'in');
    // The item went on to its design fix, then a send whose bookkeeping had failed is tried again.
    withLock(() => writeItem(getItem(ITEM), { status: 'active', stage: 'design-fix', batches: [], waiting: '', waiting_since: '' }));
    await sendBatch('design', ITEM, plan, later(10), 'due-design.json');
    expect(list(getItem(ITEM), 'batches')).toEqual([]);
    // The same retry once the item waits again, for its recheck.
    withLock(() => writeItem(getItem(ITEM), { status: 'waiting-batch', stage: 'design', stage_state: 'done', design_fix_rounds: 1, waiting: 'waits for the design recheck', waiting_since: '2026-12-10T12:20:00' }));
    await sendBatch('design', ITEM, plan, later(21), 'due-design.json');
    expect(list(getItem(ITEM), 'batches')).toEqual([]);
    // An item that already has it still gets its recheck, and goes to Mason with the new answer.
    withLock(() => writeItem(getItem(ITEM), { batches: [first.id] }));
    expect(await collectBatches(later(30))).toContain(`design for ${ITEM} is due`);
    await sendDue(later(31));
    const recheck = allRecords().find((r) => r.purpose === 'design' && r.id !== first.id)!;
    answer(recheck.id, 'CLEAN: Nothing in the changed step breaks a rule.\n');
    await collectBatches(later(45));
    expect(getItem(ITEM).props).toMatchObject({ status: 'for-you', stage: 'design', stage_state: 'done' });
  });

  it('sends a design with defects to its fix round', async () => {
    waitingForDesign();
    await collectBatches(later(1));
    await sendDue(later(2));
    const design = allRecords().find((r) => r.purpose === 'design')!;
    // It's told what the layout script found, which a viewport's contact sheet can't show (run 0654's scenario 18).
    expect(fs.readFileSync(design.file, 'utf8')).toContain('A1: layout script at desktop: overflow: .card is wider than the screen');
    answer(design.id, 'DEFECT: DR1 | A1 | 390 | The card runs off the right edge.\n');
    await collectBatches(later(15));
    expect(getItem(ITEM).props).toMatchObject({ status: 'active', stage: 'design-fix', stage_state: 'pending' });
  });

  it('keeps the slot it waited in for its design fixes, and gives it back at For you (Mason, 12/22)', async () => {
    const answered = async (text: string, from: number): Promise<Item> => {
      waitingForDesign({ slot: 'a', holds: ['slot:a'] });
      await collectBatches(later(from));
      await sendDue(later(from + 1));
      const design = allRecords().filter((r) => r.purpose === 'design' && r.state === 'open').at(-1)!;
      answer(design.id, text);
      await collectBatches(later(from + 15));
      return getItem(ITEM);
    };
    expect((await answered('DEFECT: DR1 | A1 | 390 | The card runs off the right edge.\n', 1)).props).toMatchObject({ stage: 'design-fix', slot: 'a', holds: ['slot:a'] });
    const done = await answered('CLEAN: Nothing in the changed step breaks a rule.\n', 60);
    expect(done.props.status).toBe('for-you');
    expect([prop(done, 'slot'), list(done, 'holds')]).toEqual(['', []]);
  });

  it('resends a batch not back in 24 hours once, then goes on without it and says so', async () => {
    const item = waitingForDesign();
    const first = (await sendBatch('screenshots', ITEM, screenshotPlan(item, 0), AT)).record!;
    await collectBatches(later(23 * 60));
    expect(readRecord(first.id).state).toBe('open');
    const lines = await collectBatches(later(25 * 60));
    const resent = allRecords().find((r) => r.resendOf === first.id)!;
    expect(lines).toContain(`${first.id} wasn't back in 24 hours: resent as ${resent.id}`);
    expect(readRecord(first.id).state).toBe('resent');
    expect(fs.readFileSync(resent.file, 'utf8')).toBe(fs.readFileSync(first.file, 'utf8'));
    expect(getItem(ITEM).props).toMatchObject({ batches: [resent.id], batch_resends: 1 });

    await collectBatches(later(50 * 60));
    expect(readRecord(resent.id).state).toBe('lost');
    const after = getItem(ITEM);
    expect(list(after, 'skipped_checks')).toContain('screenshots');
    expect(after.text).toContain("The screenshots check was skipped: the batch didn't come back after a resend.");
  });
});

describe('a request that cannot go', () => {
  it('is made for an item with no plan doc from its finding, or its own note (12/16: five bug fixes stuck at design)', async () => {
    const body = path.join(w.root, 'bug.md');
    fs.writeFileSync(body, 'The sessions list answers 400 for an instructor.');
    const finding = withLock(() => recordFinding(parseArgs(['--kind', 'friction', '--source', 'explore', '--page', '/', '--element', 'button:Add', '--title', 'Sessions fail', '--body-file', body])));
    waitingForDesign({ doc: '', phase: '', finding: `[[${finding}]]` });
    await collectBatches(later(1));
    expect((await sendDue(later(2))).join('\n')).toMatch(/sent msgbatch_fake_\d+: design for Beta 1/);
    const sent = (): string => fs.readFileSync(allRecords().filter((r) => r.purpose === 'design').pop()!.file, 'utf8');
    expect(sent()).toContain('The sessions list answers 400 for an instructor.');
    expect(sent()).toContain('phase none (it has no plan doc');

    waitingForDesign({ doc: '', phase: '', finding: '' });
    await collectBatches(later(3));
    await sendDue(later(4));
    expect(allRecords().filter((r) => r.purpose === 'design')).toHaveLength(2);
    expect(sent()).toContain('**Touches:** repos: app');
    expect(sent()).not.toContain('fileClass');
  });

  it('stays due and says why once, holds up no other request, and goes once its cause is put right', async () => {
    waitingForDesign();
    const sheet = path.join(w.vault, 'media', ITEM, 'run-1', 'A1-sheet.png');
    fs.renameSync(sheet, `${sheet}.away`);
    const other = writeItemNote(w, 'Beta 2', { status: 'active', stage: 'merge', stage_state: 'done' }, 'Active');
    fs.writeFileSync(other, fs.readFileSync(other, 'utf8').replace(/## Opportunities for improvement\s*\n[^#]*/, '## Opportunities for improvement\n\n- **O1** A sticky header.\n\n'));
    queueDue('design', ITEM);
    queueDue('sorting', 'Beta 2');
    const note = (): string => getItem(ITEM).text.replace(/^---[^]*?\n---/, '');
    const before = note();
    const lines = await sendDue(later(2));
    expect(lines.join('\n')).toMatch(/design for Beta 1 not sent: ENOENT/);
    expect(allRecords().map((r) => r.purpose)).toEqual(['sorting']);
    for (const m of [4, 13, 24]) await sendDue(later(m));
    expect(dueRequests()).toHaveLength(1);
    expect(dueRequests()[0].due).toMatchObject({ purpose: 'design', problem: expect.stringMatching(/ENOENT/) });
    expect(new Date(dueRequests()[0].due.problem_since!)).toEqual(later(2));
    expect(prop(getItem(ITEM), 'waiting')).toMatch(/^the design request can't be sent: ENOENT/);
    expect(note()).toBe(before);

    fs.renameSync(`${sheet}.away`, sheet);
    await sendDue(later(35));
    expect(dueRequests()).toEqual([]);
    expect(allRecords().map((r) => r.purpose).sort()).toEqual(['design', 'sorting']);
  });

  it("keeps a batch whose answer can't be read open, with why, and still reads the others", async () => {
    const item = waitingForDesign();
    const plan = screenshotPlan(item, 0);
    const bad = (await sendBatch('screenshots', ITEM, plan.slice(0, 1), AT)).record!;
    const good = (await sendBatch('screenshots', ITEM, plan.slice(1), AT)).record!;
    fs.writeFileSync(path.join(fake, `${bad.id}.results.jsonl`), 'not json\n');
    answer(good.id, OK);
    const lines = await collectBatches(later(10));
    expect(lines.join('\n')).toContain(`${bad.id} can't be collected:`);
    expect(readRecord(bad.id)).toMatchObject({ state: 'open', problem: expect.stringMatching(/JSON/) });
    expect(readRecord(good.id).state).toBe('in');
    answer(bad.id, OK);
    await collectBatches(later(20));
    expect(readRecord(bad.id).state).toBe('in');
    expect(readRecord(bad.id).problem).toBeUndefined();
  });
});

describe('with the credit spent (P6)', () => {
  it("skips design: the item goes to Mason without it, and its note says why", async () => {
    waitingForDesign();
    fs.writeFileSync(path.join(w.state, 'credit.jsonl'), JSON.stringify({ at: '2026-12-05T10:00:00', share: 'items', usd: 100, what: 'test', item: '' }) + '\n');
    await collectBatches(later(1));
    const lines = await sendDue(later(2));
    expect(lines.join('\n')).toMatch(/design for Beta 1 not sent: the month's 100 USD is spent/);
    expect(allRecords()).toEqual([]);
    const it = getItem(ITEM);
    expect(it.props).toMatchObject({ status: 'for-you', stage_state: 'done' });
    expect(list(it, 'skipped_checks')).toEqual(['design']);
    expect(it.text).toMatch(/## Design\s+\*\*Skipped:\*\* the month's 100 USD is spent; it renews 2027-01-01\./);
  });

  it('skips triage: the item goes on from break it, its findings left open for Mason', async () => {
    writeItemNote(w, ITEM, { status: 'waiting-batch', stage: 'breakit', stage_state: 'done', user_surface: 1, waiting: 'waits for triage of 1 finding(s)' }, 'Active');
    const body = path.join(w.root, 'friction.md');
    fs.writeFileSync(body, 'The Add button gives no sign it worked.');
    const finding = withLock(() => recordFinding(parseArgs(['--kind', 'friction', '--source', 'explore', '--page', '/', '--element', 'button:Add', '--title', 'Add says nothing', '--body-file', body])));
    queueDue('triage', ITEM, { findings: [finding] });
    fs.writeFileSync(path.join(w.state, 'credit.jsonl'), JSON.stringify({ at: '2026-12-05T10:00:00', share: 'items', usd: 100, what: 'test', item: '' }) + '\n');
    const lines = await sendDue(later(2));
    expect(lines.join('\n')).toMatch(/triage for Beta 1 not sent: the month's 100 USD is spent/);
    const it = getItem(ITEM);
    // Run 0240's scenario 1 stayed waiting-batch here for good: a skipped triage sends nothing to wait on.
    expect(it.props).toMatchObject({ status: 'active', stage: 'walkthrough', stage_state: 'pending' });
    expect(list(it, 'skipped_checks')).toContain('breakit');
    expect(getFinding(finding).props).toMatchObject({ status: 'open' });
  });
});
