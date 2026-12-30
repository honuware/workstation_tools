// node --no-warnings --experimental-strip-types --test packet/tests/platform.test.mts
// Plan 6d.3 and 6d.4's kit-side checks, the parts that need no browser: the theme, studio phrases,
// identical text, time zone and language, the Tab-through's judging, the ARIA diff, text at 200%,
// inline styles, the night's top three findings, and the commands. (packet/tests/platform-pages.test.mts
// runs each check against the self-test pages.)
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  judgeTextStyles, normalizeColour, normalizeFamily, normalizeSize, normalizeWeight, parseTheme, themeFromRoles, themeFromSiteInfo,
} from '../checks/theme.mts';
import type { TextSample } from '../checks/theme.mts';
import { DEFAULT_PHRASES_FILE, findPhrases, htmlToText, parsePhrases, phraseFindings, phrasePattern, readPhrases } from '../checks/phrases.mts';
import { judgeEmail } from '../checks/email.mts';
import { formatIdentical, identicalLines, identicalText, textLines } from '../checks/identical-text.mts';
import { compareLocaleRuns, compareLocaleText, extractDatesAndTimes, scanDateText } from '../checks/locale.mts';
import { ariaFinding, diffAria, judgeTabThrough } from '../checks/keyboard.mts';
import type { ControlsReport, FocusState } from '../checks/keyboard.mts';
import { newAtZoom } from '../checks/text-size.mts';
import { inlineStyleFindings } from '../checks/inline-style.mts';
import { formatTopFindings, nightDates, parseFindingNote, screenshotOf, topFindings } from '../checks/top-findings.mts';
import { run as runCli } from '../checks/cli.mts';
import { platformFromEnvironment } from '../checks/env.mts';
import { distinctFindings, stepLine } from '../checks/summary.mts';
import type { StepChecks } from '../checks/summary.mts';
import { applyExpected } from '../checks/findings.mts';
import { SECOND_STUDIO_THEME } from '../self-test/site.mts';

const scratch = () => mkdtempSync(join(tmpdir(), 'platform-'));

// ---------------------------------------------------------------- the theme

test('theme values are normalised: families, weights, sizes and colours', () => {
  assert.equal(normalizeFamily('"Zebra Sans", Arial, sans-serif'), 'zebra sans');
  assert.equal(normalizeWeight('bold'), 700);
  assert.equal(normalizeWeight('600'), 600);
  assert.equal(normalizeSize('1.5rem'), 24);
  assert.equal(normalizeSize('14px'), 14);
  assert.equal(normalizeColour('#1F2A44'), 'rgb(31, 42, 68)');
  assert.equal(normalizeColour('#fff'), 'rgb(255, 255, 255)');
  assert.equal(normalizeColour('rgba(31, 42, 68, 0.5)'), 'rgb(31, 42, 68)');
  assert.equal(normalizeColour('rgba(0, 0, 0, 0)'), null);
  assert.equal(normalizeColour('not a colour'), null);
});

test('a roles file and the public site info are both read as a theme', () => {
  const roles = themeFromRoles(SECOND_STUDIO_THEME);
  assert.deepEqual(roles.families, ['zebra sans', 'zebra serif']);
  assert.deepEqual(roles.weights, [400, 700]);
  assert.ok(roles.sizes.includes(24) && roles.sizes.includes(16));
  assert.ok(roles.colours.includes('rgb(31, 42, 68)'));
  assert.match(roles.roleOf['family:zebra sans'], /body, link/);

  // GET /api/site_info: the `theme` map of CSS custom properties, some referring to each other.
  const info = themeFromSiteInfo({
    display_name: 'Zebra Lotus Wellness',
    theme: {
      '--font-body': '"Zebra Sans", Arial, sans-serif', '--font-heading': 'Zebra Serif, serif',
      '--weight-regular': '300', '--weight-bold': '800', '--weight-heading': 'var(--weight-bold)',
      '--text-base': '1rem', '--text-xl': '1.75rem',
      '--theme-ink': '#0a3d62', '--theme-text': 'var(--theme-ink)', '--theme-radius': '8px',
    },
  });
  assert.deepEqual(info.families, ['zebra sans', 'zebra serif']);
  assert.deepEqual(info.weights, [300, 800]);
  assert.deepEqual(info.sizes, [16, 28]);
  assert.deepEqual(info.colours, ['rgb(10, 61, 98)']);
  assert.deepEqual(parseTheme({ theme: { '--font-body': 'X' } }).families, ['x']);
  assert.deepEqual(parseTheme(SECOND_STUDIO_THEME).families, roles.families);
});

const sample = (over: Partial<TextSample> & { rules?: Partial<TextSample['rules']> }): TextSample => ({
  selector: 'p', text: 'Hello', family: '"Zebra Sans", Arial', weight: '400', size: '16px', colour: 'rgb(31, 42, 68)',
  ...over, rules: { family: 'body { font-family: var(--font-body) } in a <style> block', weight: 'body { font-weight: 400 } in a <style> block', size: 'body { font-size: 16px } in a <style> block', colour: 'body { color: #1f2a44 } in a <style> block', ...over.rules },
});

test('text that differs from the theme is reported with its element and the rule that set it; text that matches is not', () => {
  const theme = themeFromRoles(SECOND_STUDIO_THEME);
  assert.deepEqual(judgeTextStyles([sample({}), sample({ selector: 'h1', family: '"Zebra Serif", Georgia', weight: '700', size: '32px' })], theme), []);

  const found = judgeTextStyles([
    sample({ selector: 'p.legacy-note', weight: '600', rules: { weight: '.legacy-note { font-weight: 600 } in a <style> block' } }),
    sample({ selector: 'h2.old-font', family: 'Roboto, Arial', rules: { family: 'h2.old-font { font-family: Roboto, Arial, sans-serif } in a <style> block' } }),
    sample({ selector: 'p.big', size: '19px' }),
    sample({ selector: 'p.brand-red', colour: 'rgb(237, 28, 38)', rules: { colour: '.brand-red { color: #ed1c26 } in a <style> block' } }),
    sample({ selector: 'p.other', weight: '600', rules: { weight: '.legacy-note { font-weight: 600 } in a <style> block' } }),
  ], theme);
  const by = (kind: string) => found.filter((f) => f.kind === kind);
  assert.equal(by('theme-font-weight').length, 1);   // the two weight-600 elements share one rule: one finding
  assert.match(by('theme-font-weight')[0].detail, /font-weight 600 isn't in the theme \(400, 700\).*p\.legacy-note.*and 1 more.*\.legacy-note \{ font-weight: 600 \} in a <style> block/);
  assert.match(by('theme-font-family')[0].detail, /roboto.*h2\.old-font.*h2\.old-font \{ font-family: Roboto/);
  assert.match(by('theme-font-size')[0].detail, /19px/);
  assert.match(by('theme-colour')[0].detail, /rgb\(237, 28, 38\).*\.brand-red \{ color: #ed1c26 \}/);
  assert.ok(found.every((f) => f.source === 'platform' && f.severity === 'error'));
  // A colour the browser gives text by default can be allowed on purpose.
  assert.deepEqual(judgeTextStyles([sample({ colour: 'rgb(0, 0, 0)' })], theme, { alsoColours: ['#000'] }), []);
});

// ---------------------------------------------------------------- studio phrases

test('the studio phrase list is read from the house rules, and matches the way the rules say', () => {
  const phrases = readPhrases();
  assert.ok(phrases.includes('Knotty Yoga'), DEFAULT_PHRASES_FILE);
  assert.deepEqual(parsePhrases('# note\n\nOne Two\n  Three  \n'), ['One Two', 'Three']);
  for (const text of ['Knotty Yoga', 'knottyyoga', 'KNOTTY_YOGA', 'Knotty-Yoga', 'Welcome to knotty\nyoga!']) {
    assert.equal(findPhrases(text, ['Knotty Yoga']).length, 1, text);
  }
  assert.equal(findPhrases('Zebra Lotus Wellness', phrases).length, 0);
  const hit = findPhrases('Hello. Welcome to Knotty Yoga, where Knotty Yoga is home.', ['Knotty Yoga'])[0];
  assert.equal(hit.count, 2);
  assert.match(hit.excerpt, /Welcome to Knotty Yoga/);
  assert.ok(phrasePattern('2545 152nd Ave').test('Find us at 2545 152nd Ave.'));
  const findings = phraseFindings('the page', 'Welcome to Knotty Yoga', phrases);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, 'studio-phrase');
});

test('an email with a studio phrase in its subject, HTML or text is a finding; a clean one is not', () => {
  const phrases = ['Knotty Yoga'];
  const clean = judgeEmail({ ID: '1', Subject: 'Welcome', HTML: '<p>Hello from Zebra Lotus Wellness</p>', Text: 'Hello' }, [], phrases);
  assert.deepEqual(clean.findings, []);
  const html = judgeEmail({ ID: '2', Subject: 'Welcome', HTML: '<style>.a{}</style><p>Thanks for joining <b>Knotty</b> Yoga</p>', Text: '' }, [], phrases);
  assert.equal(html.findings.length, 1);
  assert.match(html.findings[0].detail, /email "Welcome" has "Knotty Yoga"/);
  assert.equal(judgeEmail({ ID: '3', Subject: 'From Knotty Yoga', HTML: '', Text: '' }, [], phrases).findings.length, 1);
  assert.equal(judgeEmail({ ID: '4', Subject: 'x', HTML: '', Text: 'see knottyyoga.com' }, [], phrases).findings.length, 1);
  assert.equal(judgeEmail({ ID: '5', Subject: 'x', HTML: '<p>Knotty Yoga</p>', Text: '' }, []).findings.length, 0);   // no list, no check
  assert.equal(htmlToText('<style>p{}</style><p>A &amp; B&nbsp;C</p>'), 'A & B C');
});

// ---------------------------------------------------------------- the same text for both studios

test('text identical in both studios\' runs is listed per page', () => {
  assert.deepEqual(textLines('Sign in\n\n  Sign   in \n12:00\nBook'), ['Sign in', 'Book']);
  assert.deepEqual(identicalLines('Sign in\nWelcome to Knotty Yoga\nBook', 'Sign in\nWelcome to Zebra Lotus\nBook'), ['Sign in', 'Book']);

  const a = scratch();
  const b = scratch();
  try {
    for (const [folder, welcome] of [[a, 'Welcome to Knotty Yoga'], [b, 'Welcome to Zebra Lotus Wellness']]) {
      mkdirSync(join(folder, 'captures', 'A1'), { recursive: true });
      writeFileSync(join(folder, 'captures', 'A1', 'text.txt'), `${welcome}\nSign in\nWe teach everyone at our studio\n`);
      mkdirSync(join(folder, 'captures', 'A2'), { recursive: true });
      writeFileSync(join(folder, 'captures', 'A2', 'text.txt'), `Cart\n${welcome}\n`);
      writeFileSync(join(folder, 'walkthrough.json'), JSON.stringify({ steps: [{ id: 'A1', text: 'Open the home page.' }, { id: 'A2', text: 'Open the cart.' }] }));
    }
    mkdirSync(join(a, 'captures', 'Z9'), { recursive: true });   // a step only the first run has
    writeFileSync(join(a, 'captures', 'Z9', 'text.txt'), 'Only here');
    const pages = identicalText(a, b);
    assert.deepEqual(pages.map((p) => p.stepKey), ['A1', 'A2']);
    assert.deepEqual(pages[0].lines, ['Sign in', 'We teach everyone at our studio']);
    assert.deepEqual(pages[1].lines, ['Cart']);
    assert.match(formatIdentical(pages), /## A1: Open the home page\.\n- Sign in\n- We teach everyone at our studio/);

    const lines: string[] = [];
    assert.equal(runCli(['identical-text', a, b], (l) => lines.push(l)), 0);
    assert.match(lines.join('\n'), /3 identical lines on 2 pages/);
    assert.equal(runCli(['identical-text', a], () => undefined), 2);
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- time zone and language

test('dates and times are normalised across formats and locales', () => {
  const us = extractDatesAndTimes('Starts December 10, 2026 at 6:00 PM. Also Thu, Dec 17 at 7 AM and 12/25/2026', 'en-US');
  assert.deepEqual([...us.dates].sort(), ['--12-17', '2026-12-10', '2026-12-25']);
  assert.deepEqual([...us.times].sort(), ['07:00', '18:00']);
  const gb = extractDatesAndTimes('Starts 10 December 2026 at 18:00. Also 17 Dec at 07:00 and 25/12/2026', 'en-GB');
  assert.deepEqual([...gb.dates].sort(), [...us.dates].sort());
  assert.deepEqual([...gb.times].sort(), [...us.times].sort());
  assert.deepEqual([...extractDatesAndTimes('6:00 PM and 2026-12-10').times], ['18:00']);   // Chrome's narrow no-break space
  assert.deepEqual([...extractDatesAndTimes('12:30 AM').times], ['00:30']);
  assert.equal(extractDatesAndTimes('Version 1.2.3 and room 4').times.size, 0);
});

test('a time or date that moves with the viewer is a finding; the same class in two formats is not', () => {
  assert.deepEqual(compareLocaleText('Starts December 10, 2026 at 6:00 PM', 'Starts 10 December 2026 at 18:00'), []);
  const moved = compareLocaleText('Starts December 10, 2026 at 6:00 PM', 'Starts 11 December 2026 at 15:00', { page: 'B1' });
  assert.deepEqual(moved.map((f) => f.kind), ['time-moved', 'date-moved']);
  assert.match(moved[0].detail, /B1: the times shown differ.*only in the first 18:00; only in the second 15:00/);
  assert.match(moved[1].detail, /2026-12-10.*2026-12-11/);
});

test('text that shows a broken date, or a date order the locale cannot have, is a finding', () => {
  assert.deepEqual(scanDateText('Starts 10 December 2026 at 18:00', 'en-GB'), []);
  assert.equal(scanDateText('Starts Invalid Date', 'en-GB')[0].kind, 'broken-date');
  assert.equal(scanDateText('Total NaN', 'en-US')[0].kind, 'broken-date');
  assert.equal(scanDateText('Expires 12/25/2026', 'en-GB')[0].kind, 'date-order');
  assert.deepEqual(scanDateText('Expires 12/25/2026', 'en-US'), []);
  assert.equal(scanDateText('Expires 25/12/2026', 'en-US')[0].kind, 'date-order');
});

test('locale-compare reads two runs and exits 1 when a page disagrees', () => {
  const a = scratch();
  const b = scratch();
  try {
    for (const [folder, text] of [[a, 'Starts December 10, 2026 at 6:00 PM'], [b, 'Starts 11 December 2026 at 15:00']]) {
      mkdirSync(join(folder, 'captures', 'B1'), { recursive: true });
      writeFileSync(join(folder, 'captures', 'B1', 'text.txt'), text);
    }
    assert.equal(compareLocaleRuns(a, b).length, 1);
    const lines: string[] = [];
    assert.equal(runCli(['locale-compare', a, b], (l) => lines.push(l)), 1);
    assert.match(lines.join('\n'), /B1: time-moved/);
    writeFileSync(join(b, 'captures', 'B1', 'text.txt'), 'Starts 10 December 2026 at 18:00');
    assert.equal(runCli(['locale-compare', a, b], () => undefined), 0);
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- keyboard, ARIA, text at 200%, inline styles

const focus = (key: string, selector = `button${key}`): FocusState => ({ key, selector, label: selector, signature: `after${key}`, focusVisible: true, outlineShown: false });
const report = (n: number, over: Partial<ControlsReport> = {}): ControlsReport => ({
  focusable: Array.from({ length: n }, (_, i) => ({ key: String(i), selector: `button${i}`, label: `B${i}` })),
  unreachable: [], before: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i), `before${i}`])), modal: false, ...over,
});

test('a Tab-through that reaches every control with focus showing reports nothing', () => {
  assert.deepEqual(judgeTabThrough(report(3), { visited: [focus('0'), focus('1'), focus('2')], trapAt: null }), []);
});

test('the Tab-through reports a control Tab misses, one that is not focusable, one with no visible focus, and a trap', () => {
  const missed = judgeTabThrough(report(3), { visited: [focus('0'), focus('1')], trapAt: null });
  assert.deepEqual(missed.map((f) => f.kind), ['not-reached']);
  assert.match(missed[0].detail, /Tab never reaches button2 \("B2"\)/);

  const fake = judgeTabThrough(report(1, { unreachable: [{ selector: 'div.fake', label: 'Pay', why: 'is a button with no tabindex' }] }), { visited: [focus('0')], trapAt: null });
  assert.equal(fake[0].kind, 'not-focusable');
  assert.equal(fake[0].severity, 'error');
  const minusOne = judgeTabThrough(report(1, { unreachable: [{ selector: 'button.x', label: 'X', why: 'has tabindex="-1"' }] }), { visited: [focus('0')], trapAt: null });
  assert.equal(minusOne[0].severity, 'warning');

  const same: FocusState = { ...focus('0'), signature: 'before0' };
  const flat = judgeTabThrough(report(1), { visited: [same], trapAt: null });
  assert.deepEqual(flat.map((f) => f.kind), ['focus-not-visible']);
  assert.deepEqual(judgeTabThrough(report(1), { visited: [{ ...same, outlineShown: true }], trapAt: null }), []);

  const trapped = judgeTabThrough(report(3), { visited: [focus('0'), focus('1')], trapAt: focus('1') });
  assert.deepEqual(trapped.map((f) => f.kind), ['keyboard-trap', 'not-reached']);
  assert.match(trapped[0].detail, /Tab can't leave button1/);
  assert.ok([...missed, ...fake, ...flat, ...trapped].every((f) => f.source === 'keyboard'));
});

test('an ARIA snapshot that differs from the baseline is a warning that says what was added and removed', () => {
  const base = '- heading "Your pass" [level=1]\n- button "Save"\n';
  assert.deepEqual(diffAria(base, base), { added: [], removed: [] });
  assert.equal(ariaFinding(diffAria(base, base)), null);
  const diff = diffAria(base, '- heading "Your pass" [level=1]\n- button "Buy now"\n- img "A photo"\n');
  assert.deepEqual(diff.added, ['- button "Buy now"', '- img "A photo"']);
  assert.deepEqual(diff.removed, ['- button "Save"']);
  const finding = ariaFinding(diff)!;
  assert.equal(finding.severity, 'warning');
  assert.match(finding.detail, /2 added \(`- button "Buy now"`, `- img "A photo"`\), 1 removed \(`- button "Save"`\)/);
  assert.deepEqual(diffAria('- a\n- a\n', '- a\n'), { added: [], removed: ['- a'] });   // repeats count
});

test('only what is new at 200% is reported', () => {
  const had = { source: 'text200', kind: 'overlap', severity: 'warning', selector: 'a.b', detail: 'x' } as const;
  const fresh = { source: 'text200', kind: 'text-clipped', severity: 'warning', selector: 'button.c', detail: 'y' } as const;
  assert.deepEqual(newAtZoom([had], [had, fresh]), [fresh]);
  assert.deepEqual(newAtZoom([had], [had]), []);
});

test('an inline style is a finding that names the element and its style, once however often a list repeats it', () => {
  const found = inlineStyleFindings([
    { selector: 'div#spaced', style: 'margin-top: 8px', text: 'Spaced' },
    { selector: 'div#spaced', style: 'margin-top: 8px', text: 'Spaced' },
    { selector: 'li.row', style: 'width: 40%', text: '' },
  ]);
  assert.equal(found.length, 2);
  assert.equal(found[0].kind, 'inline-style');
  assert.match(found[0].detail, /div#spaced \("Spaced"\) has style="margin-top: 8px"/);
});

test('the new findings are counted in the step\'s line and can be expected', () => {
  const checks: StepChecks = {
    captures: [], emails: [], slowPhone: [], live: [], unused: [],
    platform: [
      { source: 'platform', kind: 'inline-style', severity: 'error', selector: 'div', detail: 'a' },
      { source: 'platform', kind: 'studio-phrase', severity: 'error', selector: 'the page', detail: 'b' },
      { source: 'keyboard', kind: 'keyboard-trap', severity: 'error', selector: 'input', detail: 'c' },
      { source: 'text200', kind: 'text-clipped', severity: 'warning', selector: 'button', detail: 'd' },
      { source: 'locale', kind: 'time-moved', severity: 'error', detail: 'e' },
    ],
  };
  assert.equal(distinctFindings(checks).length, 5);
  assert.match(stepLine(checks), /Findings: platform 2 \(inline-style, studio-phrase\); keyboard 1 \(keyboard-trap\); text at 200% 1 \(text-clipped\); time zone and language 1 \(time-moved\)\./);
  const marked = applyExpected(checks.platform!, { platform: ['inline-style'], keyboard: [/trap/] });
  assert.equal(marked.findings.filter((f) => f.expected).length, 2);
  assert.deepEqual(marked.unused, []);
});

// ---------------------------------------------------------------- the environment

test('the environment turns the checks on: a theme file, the second studio, keyboard, 200%, time zone and language', () => {
  const dir = scratch();
  try {
    const file = join(dir, 'theme.json');
    writeFileSync(file, JSON.stringify(SECOND_STUDIO_THEME));
    assert.deepEqual(platformFromEnvironment({}), {});
    const out: any = platformFromEnvironment({ WALK_THEME: file, WALK_SECOND_STUDIO: '1', WALK_KEYBOARD: '1', WALK_TEXT200: '1', WALK_TIMEZONE: 'Pacific/Auckland', WALK_LOCALE: 'en-GB' });
    assert.deepEqual(out.contextOptions, { timezoneId: 'Pacific/Auckland', locale: 'en-GB' });
    assert.equal(out.platform.inlineStyle, true);
    assert.ok(out.platform.phrases.includes('Knotty Yoga'));
    assert.deepEqual(out.platform.theme.families, ['zebra sans', 'zebra serif']);
    assert.equal(out.platform.keyboard, true);
    assert.equal(out.platform.text200, true);
    assert.equal(out.platform.locale, 'en-GB');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- the night's top three

const note = (date: string, kind: string, title: string, extra: Record<string, string> = {}, body = `# ${title}\n\n## What happened\nx\n`) => {
  const props = { fileClass: 'Finding', kind, found_date: date, page: '/page', status: 'open', reproduced: 'reproduced', ...extra };
  const text = `---\n${Object.entries(props).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}`;
  return parseFindingNote(`2026-12-${date.split('/')[1].padStart(2, '0')} ${kind} ${title}`, text, extra.mtime ? Number(extra.mtime) : undefined);
};

test('the top three are picked by kind, then newest, from the night\'s open findings, each with its screenshot', () => {
  const night = '12/10/2026';
  assert.deepEqual(nightDates(night), ['12/10/2026', '12/11/2026']);
  assert.deepEqual(nightDates('12/31/2026'), ['12/31/2026', '1/1/2027']);
  const notes = [
    note('12/11/2026', 'design', 'Design one', { mtime: '9' }),
    note('12/10/2026', 'bug', 'Old bug', { mtime: '1' }, '# Old bug\n![[media/Beta/old.png]]\n'),
    note('12/11/2026', 'bug', 'New bug', { mtime: '5' }, '# New bug\nsee ![[media/Beta/new.png|400]]\n'),
    note('12/11/2026', 'friction', 'A friction', { mtime: '4' }),
    note('12/11/2026', 'security', 'A security hole', { mtime: '2', screenshot: '[[media/Beta/sec.png]]' }),
    note('12/11/2026', 'dead end', 'A dead end', { mtime: '3' }),
    note('12/11/2026', 'bug', 'Fixed already', { mtime: '8', status: 'fixed' }),
    note('12/11/2026', 'bug', 'Dropped', { mtime: '8', status: 'dropped' }),
    note('12/11/2026', 'bug', 'Did not reproduce', { mtime: '8', reproduced: 'not reproduced' }),
    note('12/9/2026', 'security', 'Last week\'s', { mtime: '99' }),
    note('12/12/2026', 'security', 'Tomorrow night\'s', { mtime: '99' }),
  ];
  const top = topFindings(notes, { night });
  assert.deepEqual(top.map((t) => t.title), ['A security hole', 'New bug', 'Old bug']);
  assert.deepEqual(top.map((t) => t.screenshot), ['media/Beta/sec.png', 'media/Beta/new.png', 'media/Beta/old.png']);
  assert.deepEqual(topFindings(notes, { night, count: 5 }).map((t) => t.title), ['A security hole', 'New bug', 'Old bug', 'A friction', 'A dead end']);
  assert.equal(formatTopFindings(top)[0], '1. security: A security hole (/page) ![[media/Beta/sec.png]]');
  assert.deepEqual(formatTopFindings([]), ['No new findings overnight.']);
});

test('a finding with no screenshot is listed without one, and the vault says whether a screenshot is there', () => {
  const plain = note('12/10/2026', 'bug', 'No picture');
  assert.equal(screenshotOf(plain), null);
  assert.match(formatTopFindings(topFindings([plain], { night: '12/10/2026' }))[0], /\(no screenshot\)$/);
  const vault = scratch();
  try {
    mkdirSync(join(vault, 'media'), { recursive: true });
    writeFileSync(join(vault, 'media', 'here.png'), 'x');
    const withShots = [
      note('12/10/2026', 'security', 'Here', { mtime: '2' }, '# Here\n![[media/here.png]]'),
      note('12/10/2026', 'security', 'Gone', { mtime: '1' }, '# Gone\n![[media/gone.png]]'),
    ];
    const top = topFindings(withShots, { night: '12/10/2026', vault });
    assert.deepEqual(top.map((t) => t.screenshotExists), [true, false]);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('top-findings reads the Findings folder, using each note\'s file time for "newest"', () => {
  const dir = scratch();
  try {
    const write = (name: string, kind: string, date: string, seconds: number) => {
      const file = join(dir, `${name}.md`);
      writeFileSync(file, `---\nkind: ${kind}\nfound_date: ${date}\nstatus: open\npage: /p\n---\n# ${name}\n`);
      utimesSync(file, seconds, seconds);
    };
    write('Older bug', 'bug', '12/10/2026', 1000);
    write('Newer bug', 'bug', '12/10/2026', 2000);
    write('Friction', 'friction', '12/10/2026', 3000);
    const lines: string[] = [];
    assert.equal(runCli(['top-findings', dir, '--night', '12/10/2026', '--count', '2'], (l) => lines.push(l)), 0);
    assert.deepEqual(lines.slice(0, 2).map((l) => JSON.parse(l).title), ['Newer bug', 'Older bug']);
    assert.match(lines[2], /^# 2 of the night's findings$/);
    assert.equal(runCli(['top-findings', dir], () => undefined), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
