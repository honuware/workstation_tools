// Time zone and language (plan 6d.3, D19.1.3): the walkthrough once more in another time zone and
// the `en-GB` locale (Playwright's `timezoneId` and `locale`, passed to every window and capture
// as `contextOptions`). Dates and class times must read correctly.
//
// Two checks, both on the pages' text:
//   - in the run: text that shows a date or time went wrong ("Invalid Date", "NaN", "undefined"), and
//     a numeric date that can't be in the run's locale (a month of 25 under en-US's day-second order,
//     or under en-GB's month-second order);
//   - across two runs of the same walkthrough (the normal one and this one): the dates and times each
//     page shows, normalised (`Dec 10, 2026` and `10 December 2026` are the same date; `6:00 PM` and
//     `18:00` the same time), must be the same. Class times are the studio's, so they don't move with
//     the viewer's time zone, and a date doesn't change with the viewer's language. A time or date
//     in one run and not the other is a finding; it names both.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from './findings.mts';
import { readRunText } from './identical-text.mts';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const monthNumber = (word: string): number | null => {
  const w = word.toLowerCase().replace(/\.$/, '');
  if (w === 'sept') return 9;
  const i = MONTHS.findIndex((m) => m === w || (w.length >= 3 && m.startsWith(w)));
  return i >= 0 ? i + 1 : null;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** NBSP and the narrow no-break space (U+202F, which Chrome puts before AM and PM) as plain spaces. */
export const plainSpaces = (text: string) => text.replace(/[   ]/g, ' ');

export interface DatesAndTimes { dates: Set<string>; times: Set<string> }

/** The dates (`2026-12-10`, or `--12-10` without a year) and times (`18:00`) in a page's text. */
export function extractDatesAndTimes(rawText: string, locale = 'en-US'): DatesAndTimes {
  const text = plainSpaces(rawText);
  const dates = new Set<string>();
  const times = new Set<string>();
  const dayFirst = !/^en-US$/i.test(locale);
  const monthWords = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
  const year = (y: string | undefined) => (y ? (y.length === 2 ? `20${y}` : y) : '');
  const add = (m: number | null, d: number, y: string | undefined) => {
    if (m === null || m < 1 || m > 12 || d < 1 || d > 31) return;
    dates.add(y ? `${year(y)}-${pad(m)}-${pad(d)}` : `--${pad(m)}-${pad(d)}`);
  };
  let rest = text;
  const take = (pattern: RegExp, use: (m: RegExpMatchArray) => void) => {
    for (const m of rest.matchAll(pattern)) use(m);
    rest = rest.replace(pattern, ' ');
  };
  take(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => add(Number(m[2]), Number(m[3]), m[1]));
  take(new RegExp(`\\b${monthWords}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, 'gi'), (m) => add(monthNumber(m[1]), Number(m[2]), m[3]));
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${monthWords}(?:,?\\s+(\\d{4}))?\\b`, 'gi'), (m) => add(monthNumber(m[2]), Number(m[1]), m[3]));
  take(/\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g, (m) => (dayFirst ? add(Number(m[2]), Number(m[1]), m[3]) : add(Number(m[1]), Number(m[2]), m[3])));

  const addTime = (h: number, min: number, meridiem: string | undefined) => {
    let hour = h;
    if (meridiem) {
      const pm = /^p/i.test(meridiem);
      if (h < 1 || h > 12) return;
      hour = (h % 12) + (pm ? 12 : 0);
    }
    if (hour > 23 || min > 59) return;
    times.add(`${pad(hour)}:${pad(min)}`);
  };
  for (const m of text.matchAll(/(?<![\d:.])(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp]\.?[Mm]\.?)?(?![\d:])/g)) addTime(Number(m[1]), Number(m[2]), m[3]);
  for (const m of text.matchAll(/(?<![\d:.])(\d{1,2})\s*([AaPp]\.?[Mm]\.?)(?![A-Za-z])/g)) addTime(Number(m[1]), 0, m[2]);
  return { dates, times };
}

/** Text that shows a date or time went wrong, or a numeric date the run's locale can't have. */
export function scanDateText(rawText: string, locale = 'en-US'): Finding[] {
  const text = plainSpaces(rawText);
  const out: Finding[] = [];
  const bad = /Invalid Date|Invalid time|\bNaN\b|\bundefined\b|\[object Object\]/.exec(text);
  if (bad) {
    const at = bad.index;
    out.push({ source: 'locale', kind: 'broken-date', severity: 'error', detail: `the page reads "${text.slice(Math.max(0, at - 25), at + bad[0].length + 25).replace(/\s+/g, ' ').trim()}"` });
  }
  const dayFirst = !/^en-US$/i.test(locale);
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g)) {
    const month = Number(dayFirst ? m[2] : m[1]);
    if (month > 12) {
      out.push({ source: 'locale', kind: 'date-order', severity: 'error', detail: `"${m[0]}" can't be a date in ${locale} (${dayFirst ? 'day first' : 'month first'}): the page shows the other order` });
      break;
    }
  }
  return out;
}

const list = (values: string[]) => values.slice(0, 6).join(', ') + (values.length > 6 ? ', ...' : '');

/** The dates and times one run shows that the other doesn't. */
export function compareLocaleText(base: string, other: string, options: { baseLocale?: string; otherLocale?: string; page?: string } = {}): Finding[] {
  const a = extractDatesAndTimes(base, options.baseLocale ?? 'en-US');
  const b = extractDatesAndTimes(other, options.otherLocale ?? 'en-GB');
  const where = options.page ? `${options.page}: ` : '';
  const out: Finding[] = [];
  const diff = (kind: string, label: string, x: Set<string>, y: Set<string>) => {
    const onlyBase = [...x].filter((v) => !y.has(v)).sort();
    const onlyOther = [...y].filter((v) => !x.has(v)).sort();
    if (onlyBase.length || onlyOther.length) {
      out.push({
        source: 'locale', kind, severity: 'error', selector: options.page,
        detail: `${where}${label} differ between the runs: only in the first ${onlyBase.length ? list(onlyBase) : 'none'}; only in the second ${onlyOther.length ? list(onlyOther) : 'none'}`,
      });
    }
  };
  diff('time-moved', 'the times shown', a.times, b.times);
  diff('date-moved', 'the dates shown', a.dates, b.dates);
  return out;
}

export interface PageLocaleFindings { stepKey: string; findings: Finding[] }

/** Every page both runs have: the comparison, and each run's own scan of the second. */
export function compareLocaleRuns(runBase: string, runOther: string, options: { baseLocale?: string; otherLocale?: string } = {}): PageLocaleFindings[] {
  const a = readRunText(runBase);
  const b = readRunText(runOther);
  const out: PageLocaleFindings[] = [];
  for (const [stepKey, textA] of a) {
    const textB = b.get(stepKey);
    if (textB === undefined) continue;
    out.push({ stepKey, findings: [...compareLocaleText(textA, textB, { ...options, page: stepKey }), ...scanDateText(textB, options.otherLocale ?? 'en-GB')] });
  }
  return out;
}

export async function runLocaleScan(page: any, locale: string): Promise<Finding[]> {
  const text: string = await page.evaluate(() => document.body.innerText);
  return scanDateText(text, locale);
}

export function readWalkthrough(runFolder: string): any {
  const file = join(runFolder, 'walkthrough.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}
