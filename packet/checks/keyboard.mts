// Keyboard and screen reader (plan 6d.3, D19.1.1).
//
//   - A Tab-through: the Tab key is pressed from the top of the page until it has been round
//     once. Every control must be reached, each must show focus (its outline, shadow, colours or
//     state layer change, or it has an outline), and Tab must never get stuck. A control that
//     looks pressable (a button or link role, an onclick, a pointer cursor) but can't be focused
//     is reported as not reachable. With a modal dialog open only the dialog's controls count,
//     and Tab going round inside it is right.
//   - An ARIA snapshot of the page (Playwright's `ariaSnapshot`): what a screen reader is told.
//     Compared with the same step's snapshot in the baselines; a difference is a warning that lists
//     the lines added and removed, so a change nobody meant doesn't pass unnoticed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Finding } from './findings.mts';

export interface ControlsReport {
  /** Controls Tab should reach, each tagged `data-walk-k` in the page. */
  focusable: { key: string; selector: string; label: string }[];
  /** Controls that look pressable and can't be reached by Tab. */
  unreachable: { selector: string; label: string; why: string }[];
  /** The focus signature of each focusable control, before anything has focus. */
  before: Record<string, string>;
  modal: boolean;
}

/** In the page: finds the controls, tags the focusable ones, and takes each one's unfocused look. Self-contained. */
export function collectControls(): ControlsReport {
  const describe = (element: Element): string => {
    const parts: string[] = [];
    for (let current: Element | null = element; current && parts.length < 3 && current !== document.body; current = current.parentElement) {
      let part = current.tagName.toLowerCase();
      if (current.id) part += `#${current.id}`;
      else {
        const classes = Array.from(current.classList).filter((n) => !/^(ng-|cdk-|mdc-|mat-)/.test(n)).slice(0, 2);
        if (classes.length) part += '.' + classes.join('.');
      }
      parts.unshift(part);
    }
    return parts.join(' > ');
  };
  const visible = (element: Element): boolean => {
    for (let c: Element | null = element; c; c = c.parentElement) {
      const s = getComputedStyle(c);
      if (s.display === 'none' || s.visibility === 'hidden' || c.hasAttribute('inert')) return false;
    }
    const r = element.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const label = (element: Element): string => (element.getAttribute('aria-label') || element.textContent || (element as HTMLInputElement).placeholder || element.getAttribute('name') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const signature = (element: Element): string => {
    const part = (e: Element, pseudo: string | null): string => {
      const s = getComputedStyle(e, pseudo);
      return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.backgroundColor, s.borderTopColor, s.borderBottomColor, s.color, s.textDecorationLine, s.opacity, s.content].join('~');
    };
    const bits = [part(element, null), part(element, '::before'), part(element, '::after')];
    for (const child of Array.from(element.querySelectorAll('*')).slice(0, 12)) bits.push(part(child, null), part(child, '::before'));
    return bits.join('|');
  };

  const modal = document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"], .cdk-overlay-container [role="dialog"]');
  const scope: ParentNode = modal ?? document;
  const nativeSelector = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex], [contenteditable=""], [contenteditable="true"], iframe';
  const focusable: ControlsReport['focusable'] = [];
  const before: Record<string, string> = {};
  const tabbable = new Set<Element>();
  for (const element of Array.from(scope.querySelectorAll(nativeSelector))) {
    if (element.closest('#__walk, #__walkDot, #__walkMarks')) continue;
    const disabled = (element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true';
    if (disabled || !visible(element) || (element as HTMLElement).tabIndex < 0) continue;
    tabbable.add(element);
    const key = String(focusable.length);
    element.setAttribute('data-walk-k', key);
    focusable.push({ key, selector: describe(element), label: label(element) });
    before[key] = signature(element);
  }

  const unreachable: ControlsReport['unreachable'] = [];
  const roles = '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="switch"], [role="option"], [role="combobox"], [onclick]';
  const hasTabbableInside = (element: Element) => Array.from(tabbable).some((t) => element.contains(t));
  const hasTabbableAbove = (element: Element) => Array.from(tabbable).some((t) => t.contains(element));
  for (const element of Array.from(scope.querySelectorAll('*'))) {
    if (tabbable.has(element) || element.closest('#__walk, #__walkDot, #__walkMarks, label, mat-form-field') || !(element instanceof HTMLElement)) continue;
    const disabled = (element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true' || element.closest('[disabled]');
    if (disabled || !visible(element) || hasTabbableInside(element) || hasTabbableAbove(element)) continue;
    const explicit = element.matches(roles);
    const nativeNegative = element.matches('a[href], button, input:not([type=hidden]), select, textarea') && element.tabIndex < 0;
    const pointer = !explicit && !nativeNegative && getComputedStyle(element).cursor === 'pointer'
      && (element.parentElement ? getComputedStyle(element.parentElement).cursor !== 'pointer' : true)
      && (element.textContent || '').trim().length > 0 && element.children.length === 0;
    if (!explicit && !nativeNegative && !pointer) continue;
    // Material marks the clickable surface of a list or option with tabindex -1 and moves focus itself.
    if (/^mat-(option|mdc-option)|^mdc-list-item/.test(Array.from(element.classList).join(' ')) && element.closest('[role="listbox"], [role="menu"]')) continue;
    unreachable.push({
      selector: describe(element), label: label(element),
      why: nativeNegative ? 'has tabindex="-1"' : explicit ? `is a ${element.getAttribute('role') || 'clickable element'} with no tabindex` : 'shows a pointer cursor but is not a button or link',
    });
  }
  return { focusable, unreachable: unreachable.slice(0, 20), before, modal: !!modal };
}

export interface FocusState { key: string; selector: string; label: string; signature: string; focusVisible: boolean; outlineShown: boolean }

/** In the page: the element that has focus now. `key` is '' when nothing (the body) has it. */
export function activeControl(): FocusState {
  const element = document.activeElement;
  if (!element || element === document.body || !element.hasAttribute('data-walk-k')) {
    return { key: element?.getAttribute?.('data-walk-k') ?? '', selector: element ? element.tagName.toLowerCase() : '', label: '', signature: '', focusVisible: false, outlineShown: false };
  }
  const part = (e: Element, pseudo: string | null): string => {
    const s = getComputedStyle(e, pseudo);
    return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.backgroundColor, s.borderTopColor, s.borderBottomColor, s.color, s.textDecorationLine, s.opacity, s.content].join('~');
  };
  const bits = [part(element, null), part(element, '::before'), part(element, '::after')];
  for (const child of Array.from(element.querySelectorAll('*')).slice(0, 12)) bits.push(part(child, null), part(child, '::before'));
  const own = getComputedStyle(element);
  const outlineShown = own.outlineStyle !== 'none' && parseFloat(own.outlineWidth) > 0 && !/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)/.test(own.outlineColor);
  const parts: string[] = [];
  for (let c: Element | null = element; c && parts.length < 3 && c !== document.body; c = c.parentElement) {
    let p = c.tagName.toLowerCase();
    if (c.id) p += `#${c.id}`;
    else { const classes = Array.from(c.classList).filter((n) => !/^(ng-|cdk-|mdc-|mat-)/.test(n)).slice(0, 2); if (classes.length) p += '.' + classes.join('.'); }
    parts.unshift(p);
  }
  return {
    key: element.getAttribute('data-walk-k') ?? '', selector: parts.join(' > '), label: (element.getAttribute('aria-label') || element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
    signature: bits.join('|'), focusVisible: element.matches(':focus-visible'), outlineShown,
  };
}

export interface TabWalk { visited: FocusState[]; trapAt: FocusState | null }

/** Presses Tab from the top of the page until it has been round (or stuck). */
export async function tabThrough(page: any, report: ControlsReport): Promise<TabWalk> {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur?.(); window.scrollTo(0, 0); });
  const visited: FocusState[] = [];
  const seen = new Set<string>();
  let previous = '';
  const limit = report.focusable.length + 3;
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(40);
    const state: FocusState = await page.evaluate(activeControl);
    if (!state.key) { previous = ''; continue; }   // the body, or something outside the controls: on to the next
    const trapped = (state.key === previous && report.focusable.length > 1)
      || (seen.has(state.key) && !report.modal && seen.size < report.focusable.length);
    if (trapped) return { visited, trapAt: state };
    if (seen.has(state.key)) break;                // round once: done (a dialog goes round inside itself)
    seen.add(state.key);
    visited.push(state);
    previous = state.key;
  }
  return { visited, trapAt: null };
}

/** Pure: the findings for a Tab-through. */
export function judgeTabThrough(report: ControlsReport, walk: TabWalk): Finding[] {
  const out: Finding[] = [];
  if (walk.trapAt) {
    out.push({
      source: 'keyboard', kind: 'keyboard-trap', severity: 'error', selector: walk.trapAt.selector,
      detail: `Tab can't leave ${walk.trapAt.selector}${walk.trapAt.label ? ` ("${walk.trapAt.label}")` : ''}: focus comes straight back to it`,
    });
  }
  const reached = new Set(walk.visited.map((v) => v.key));
  if (!walk.trapAt) {
    for (const c of report.focusable.filter((f) => !reached.has(f.key)).slice(0, 10)) {
      out.push({ source: 'keyboard', kind: 'not-reached', severity: 'error', selector: c.selector, detail: `Tab never reaches ${c.selector}${c.label ? ` ("${c.label}")` : ''}` });
    }
  } else {
    const rest = report.focusable.length - reached.size;
    if (rest > 0) out.push({ source: 'keyboard', kind: 'not-reached', severity: 'error', selector: walk.trapAt.selector, detail: `${rest} control${rest === 1 ? '' : 's'} after the trap can't be reached by Tab` });
  }
  for (const u of report.unreachable) {
    out.push({ source: 'keyboard', kind: 'not-focusable', severity: u.why.startsWith('has tabindex') ? 'warning' : 'error', selector: u.selector, detail: `${u.selector}${u.label ? ` ("${u.label}")` : ''} ${u.why}: a keyboard can't use it` });
  }
  for (const v of walk.visited) {
    const changed = report.before[v.key] !== v.signature;
    if (!changed && !v.outlineShown) {
      out.push({ source: 'keyboard', kind: 'focus-not-visible', severity: 'error', selector: v.selector, detail: `${v.selector}${v.label ? ` ("${v.label}")` : ''} looks the same with focus as without it` });
    }
  }
  return out;
}

export async function runKeyboardCheck(page: any): Promise<Finding[]> {
  const report: ControlsReport = await page.evaluate(collectControls);
  const walk = await tabThrough(page, report);
  return judgeTabThrough(report, walk);
}

// ---------------------------------------------------------------- the ARIA snapshot

export interface AriaDiff { added: string[]; removed: string[] }

/** Lines in one snapshot and not the other, counting repeats (order isn't compared). */
export function diffAria(base: string, now: string): AriaDiff {
  const count = (text: string) => {
    const m = new Map<string, number>();
    for (const l of text.split(/\r?\n/).map((x) => x.replace(/\s+$/, '')).filter(Boolean)) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const a = count(base);
  const b = count(now);
  const added: string[] = [];
  const removed: string[] = [];
  for (const [line, n] of b) for (let i = 0; i < n - (a.get(line) ?? 0); i++) added.push(line.trim());
  for (const [line, n] of a) for (let i = 0; i < n - (b.get(line) ?? 0); i++) removed.push(line.trim());
  return { added, removed };
}

export function ariaFinding(diff: AriaDiff): Finding | null {
  if (!diff.added.length && !diff.removed.length) return null;
  const show = (lines: string[]) => lines.slice(0, 3).map((l) => `\`${l}\``).join(', ') + (lines.length > 3 ? ', ...' : '');
  return {
    source: 'keyboard', kind: 'aria-changed', severity: 'warning',
    detail: `what a screen reader is told changed from the baseline: ${diff.added.length} added${diff.added.length ? ` (${show(diff.added)})` : ''}, ${diff.removed.length} removed${diff.removed.length ? ` (${show(diff.removed)})` : ''}`,
  };
}

export function ariaBaselinePath(root: string, repo: string, walkthrough: string, stepKey: string): string {
  return join(root, repo, walkthrough, stepKey, 'aria.yml');
}

/** Takes the snapshot, writes it to `file`, and compares it with the baseline at `baseline` when there is one. */
export async function runAriaCheck(page: any, file: string, baseline?: string): Promise<{ baseline: 'new' | 'same' | 'changed'; finding: Finding | null }> {
  const snapshot: string = await page.locator('body').ariaSnapshot();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, snapshot);
  if (!baseline || !existsSync(baseline)) return { baseline: 'new', finding: null };
  const diff = diffAria(readFileSync(baseline, 'utf8'), snapshot);
  const finding = ariaFinding(diff);
  return { baseline: finding ? 'changed' : 'same', finding };
}
