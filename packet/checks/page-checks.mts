// Checks that run in the page (plan 6b.4: phone-only checks, boxes for the model review).
//
// Every function handed to page.evaluate here is self-contained: no imports, nothing from
// outside its own body. Playwright ships it as source text, which (after type stripping) is
// plain JavaScript.
import type { Finding } from './findings.mts';

/** Added to every page before it loads: sums layout shift, as Chrome's Core Web Vitals do. */
export const LAYOUT_SHIFT_SCRIPT = `
(() => {
  window.__cls = 0; window.__clsSupported = false;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) { if (!entry.hadRecentInput) window.__cls += entry.value; }
    }).observe({ type: 'layout-shift', buffered: true });
    window.__clsSupported = true;
  } catch (e) { /* WebKit has no layout-shift entries */ }
})();`;

export const SHIFT_WARN = 0.1;
export const SHIFT_ERROR = 0.25;

/** The page's layout shift so far, as a finding when it is over the "good" line (0.1). */
export async function layoutShiftFinding(page: any): Promise<Finding | null> {
  const { cls, supported } = await page.evaluate(() => ({ cls: (window as any).__cls as number, supported: (window as any).__clsSupported as boolean }));
  if (!supported || cls <= SHIFT_WARN) return null;
  return {
    source: 'phone', kind: 'layout-shift', severity: cls > SHIFT_ERROR ? 'error' : 'warning',
    detail: `the page shifted by ${cls.toFixed(3)} while loading (over ${SHIFT_WARN} is poor)`,
  };
}

export interface CoveredButton { selector: string; label: string; coveredBy: string }

/** In the page: buttons and links whose centre another element covers (the sticky bar, a toast). */
export function coveredButtons(): CoveredButton[] {
  const describe = (element: Element): string => {
    const parts: string[] = [];
    for (let current: Element | null = element; current && parts.length < 3 && current !== document.body; current = current.parentElement) {
      let part = current.tagName.toLowerCase();
      if (current.id) part += `#${current.id}`;
      else {
        const classes = Array.from(current.classList).filter((n) => !/^(ng-|cdk-|mdc-)/.test(n)).slice(0, 2);
        if (classes.length) part += '.' + classes.join('.');
      }
      parts.unshift(part);
    }
    return parts.join(' > ');
  };
  const visible = (element: Element): boolean => {
    for (let c: Element | null = element; c; c = c.parentElement) {
      const s = getComputedStyle(c);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0 || c.getAttribute('aria-hidden') === 'true') return false;
    }
    const r = element.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const found: CoveredButton[] = [];
  for (const element of Array.from(document.querySelectorAll('button, a[href], [role="button"], input[type="submit"], input[type="button"]'))) {
    if (!visible(element) || getComputedStyle(element).pointerEvents === 'none') continue;
    const r = element.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;  // off screen: nothing covers it yet
    const top = document.elementFromPoint(x, y);
    if (!top || element === top || element.contains(top) || top.contains(element)) continue;
    const label = top.closest('label');
    if (label && label.contains(element)) continue;
    found.push({
      selector: describe(element),
      label: (element.textContent || element.getAttribute('aria-label') || '').trim().slice(0, 30),
      coveredBy: describe(top),
    });
  }
  return found;
}

export async function coveredFindings(page: any): Promise<Finding[]> {
  const covered: CoveredButton[] = await page.evaluate(coveredButtons);
  return covered.map((c) => ({
    source: 'phone', kind: 'covered-button', severity: 'error', selector: c.selector,
    detail: `"${c.label}" has its centre under ${c.coveredBy}`,
  }));
}

/** In the page: the words a visitor can read on the buttons, links, headings and field labels. */
export function visibleLabels(): string[] {
  const out = new Set<string>();
  const visible = (element: Element): boolean => {
    for (let c: Element | null = element; c; c = c.parentElement) {
      const s = getComputedStyle(c);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    const r = element.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  for (const element of Array.from(document.querySelectorAll('button, a[href], [role="button"], h1, h2, h3, label, [role="tab"], [role="menuitem"]'))) {
    if (!visible(element) || element.closest('mat-icon, .material-icons')) continue;
    const text = (element.textContent || '').replace(/\s+/g, ' ').trim();
    if (text && !/^[a-z_]+$/.test(text) && text.length < 80) out.add(text);
  }
  return Array.from(out);
}

/** What the desktop shows that this phone doesn't: the labels present there and missing here. */
export function desktopOnlyLabels(desktop: string[], phone: string[]): string[] {
  const here = new Set(phone.map((t) => t.toLowerCase()));
  return desktop.filter((t) => !here.has(t.toLowerCase()));
}

export function desktopOnlyFinding(labels: string[]): Finding | null {
  if (!labels.length) return null;
  const shown = labels.slice(0, 8).map((l) => `"${l}"`).join(', ');
  return {
    source: 'phone', kind: 'desktop-only', severity: 'info',
    detail: `${labels.length} label${labels.length === 1 ? '' : 's'} on the desktop page not visible here: ${shown}${labels.length > 8 ? ', ...' : ''}`,
  };
}

export interface KeyboardResult { applicable: boolean; fieldVisible: boolean; actionVisible: boolean | null; field: string; action: string }

/** In the page: after the first text field is focused and scrolled into view, are it and the main action visible? */
export function keyboardState(): KeyboardResult {
  const visibleBox = (element: Element): boolean => {
    for (let c: Element | null = element; c; c = c.parentElement) {
      const s = getComputedStyle(c);
      if (s.display === 'none' || s.visibility === 'hidden') return false;
    }
    const r = element.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const inView = (element: Element): boolean => {
    const r = element.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1) return false;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (top === element || element.contains(top) || top.contains(element));
  };
  const describe = (element: Element) => `${element.tagName.toLowerCase()}${element.id ? '#' + element.id : ''}`;
  const field = document.activeElement;
  if (!field || !(field instanceof HTMLElement) || !/^(INPUT|TEXTAREA|SELECT)$/.test(field.tagName)) {
    return { applicable: false, fieldVisible: true, actionVisible: null, field: '', action: '' };
  }
  const actions = Array.from(document.querySelectorAll(
    '[data-primary-action], button[type="submit"], input[type="submit"], app-sticky-action-bar button, .mat-mdc-unelevated-button, .mat-mdc-raised-button'))
    .filter(visibleBox);
  const action = actions[0] ?? null;
  return {
    applicable: true,
    fieldVisible: inView(field),
    actionVisible: action ? inView(action) : null,
    field: describe(field),
    action: action ? describe(action) : '',
  };
}

/**
 * The half-height keyboard check: cut the window to half its height (an open keyboard does
 * that), focus the first text field, and see whether the field and the main action can
 * still be seen. The window is put back afterwards.
 */
export async function keyboardFindings(page: any, width: number, height: number): Promise<Finding[]> {
  const findings: Finding[] = [];
  await page.setViewportSize({ width, height: Math.floor(height / 2) });
  try {
    const field = page.locator('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]), textarea').first();
    if (await field.count() === 0 || !(await field.isVisible().catch(() => false))) return findings;
    await field.focus();
    await field.evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(150);
    const state: KeyboardResult = await page.evaluate(keyboardState);
    if (!state.applicable) return findings;
    if (!state.fieldVisible) {
      findings.push({ source: 'phone', kind: 'keyboard-field-hidden', severity: 'error', selector: state.field, detail: 'with the window at half height the focused field is cut off or covered' });
    }
    if (state.actionVisible === false) {
      findings.push({ source: 'phone', kind: 'keyboard-action-hidden', severity: 'warning', selector: state.action, detail: 'with the window at half height the main action is out of sight or covered' });
    }
  } finally {
    await page.setViewportSize({ width, height });
  }
  return findings;
}

export interface Mark { n: number; tag: string; label: string; x: number; y: number; width: number; height: number }

/** In the page: numbered boxes over each visible button, link and field (Set-of-Marks). Returns what each number is. */
export function drawMarks(): Mark[] {
  const marks: Mark[] = [];
  const layer = document.createElement('div');
  layer.id = '__walkMarks';
  layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none';
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const visible = (element: Element): boolean => {
    for (let c: Element | null = element; c; c = c.parentElement) {
      const s = getComputedStyle(c);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    const r = element.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const nodes = Array.from(document.querySelectorAll(
    'button, a[href], input:not([type=hidden]), select, textarea, [role="button"], [role="tab"], [role="menuitem"], mat-select, mat-checkbox, mat-slide-toggle'));
  for (const element of nodes) {
    if (!visible(element) || element.closest('#__walk') || element.parentElement?.closest('button, a[href], [role="button"]')) continue;
    const r = element.getBoundingClientRect();
    const n = marks.length + 1;
    const box = document.createElement('div');
    box.style.cssText = `position:absolute;left:${r.left + scrollX}px;top:${r.top + scrollY}px;width:${r.width}px;height:${r.height}px;`
      + 'border:2px solid #e11d48;box-sizing:border-box;';
    const tag = document.createElement('span');
    tag.textContent = String(n);
    tag.style.cssText = 'position:absolute;left:-2px;top:-2px;background:#e11d48;color:#fff;font:700 11px/1 Arial,sans-serif;padding:2px 4px;';
    box.appendChild(tag);
    layer.appendChild(box);
    const label = (element.getAttribute('aria-label') || element.textContent || (element as HTMLInputElement).placeholder || element.getAttribute('name') || '').replace(/\s+/g, ' ').trim().slice(0, 50);
    marks.push({ n, tag: element.tagName.toLowerCase(), label, x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), width: Math.round(r.width), height: Math.round(r.height) });
  }
  document.body.appendChild(layer);
  return marks;
}

export function removeMarks(): void {
  document.getElementById('__walkMarks')?.remove();
}

/** In the page: everything a visitor can read (innerText, as drawn). */
export function pageText(): string {
  return document.body.innerText;
}

/** In the page: the `--touch-target-min` token, or 44. */
export function touchTargetMin(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--touch-target-min').trim();
  const probe = document.createElement('div');
  probe.style.cssText = `position:absolute;visibility:hidden;width:${raw || '44px'}`;
  document.body.appendChild(probe);
  const px = probe.getBoundingClientRect().width;
  probe.remove();
  return px > 0 ? px : 44;
}
