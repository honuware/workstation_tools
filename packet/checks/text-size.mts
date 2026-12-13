// Text at 200% (plan 6d.3, D19.1.2; WCAG's resize-text rule): the page at 390 px with its root
// font size doubled. Labels and buttons that clip, overlap or run off the page when someone uses
// large text on their phone.
//
// The repo's layout checks (overlap, cramped text, overflow, clipped text) run at the normal size and
// again at 200%, and only what is new at 200% is reported: a fault the page already has at 100% is
// the layout checks' finding, not this one. Three more checks are this file's own, because the
// layout checks skip them: a box with a fixed height and hidden overflow that cuts text off, a
// button, link or label that ends in an ellipsis when it didn't, and a page that scrolls sideways.
import type { Finding } from './findings.mts';
import { runLayoutChecks } from './repo-modules.mts';

export const TEXT_ZOOM_STYLE = 'html { font-size: 200% !important; }';
export const TEXT_ZOOM_WIDTH = 390;
export const TEXT_ZOOM_HEIGHT = 844;

export interface TextCut { kind: 'text-cut-vertical' | 'text-ellipsis' | 'page-scrolls-sideways'; selector: string; detail: string }

/**
 * In the page: whether it scrolls sideways, and the element that reaches furthest right. Self-contained.
 * The kit's own minimum layout check at every capture, for a repo with no `layout-checks.ts`
 * (run 0737's scenario 18: a 900 px line on a phone went unmeasured).
 */
export function sidewaysScroll(): { scrollWidth: number; clientWidth: number; widest: string } | null {
  const root = document.documentElement;
  if (root.scrollWidth <= root.clientWidth + 1) return null;
  let widest: Element | null = null;
  let right = root.clientWidth;
  for (const element of Array.from(document.body.querySelectorAll('*'))) {
    if (element.closest('#__walk, #__walkDot, #__walkMarks')) continue;
    const r = element.getBoundingClientRect().right + window.scrollX;
    if (r > right + 1) {
      right = r;
      widest = element;
    }
  }
  const name = widest ? widest.tagName.toLowerCase() + (widest.id ? `#${widest.id}` : '') : 'html';
  return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, widest: name };
}

/** The finding for a page that scrolls sideways, or none. */
export async function sidewaysFinding(page: any): Promise<Finding[]> {
  const s: { scrollWidth: number; clientWidth: number; widest: string } | null = await page.evaluate(sidewaysScroll);
  return s ? [{ source: 'layout', kind: 'page-scrolls-sideways', severity: 'error', selector: s.widest, detail: `the page is ${s.scrollWidth}px wide in a ${s.clientWidth}px window; ${s.widest} runs off the right edge` }] : [];
}

/** In the page: what the 200% checks that are this file's own see right now. Self-contained. */
export function textCuts(): TextCut[] {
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
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    const r = element.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const out: TextCut[] = [];
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) {
    out.push({ kind: 'page-scrolls-sideways', selector: 'html', detail: `the page is ${root.scrollWidth}px wide in a ${root.clientWidth}px window` });
  }
  for (const element of Array.from(document.body.querySelectorAll('*'))) {
    if (!(element instanceof HTMLElement) || element.closest('#__walk, #__walkDot, #__walkMarks') || !visible(element)) continue;
    const style = getComputedStyle(element);
    const text = (element.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const clipsY = /^(hidden|clip)$/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
    if (clipsY && element.clientHeight > 0 && style.display !== 'inline' && !/^(html|body)$/i.test(element.tagName)) {
      out.push({ kind: 'text-cut-vertical', selector: describe(element), detail: `its text needs ${element.scrollHeight}px of height and the box is ${element.clientHeight}px: "${text.slice(0, 40)}"` });
    }
    const label = element.matches('button, a, label, [role="button"], [role="tab"], [role="menuitem"]');
    if (label && style.textOverflow === 'ellipsis' && element.scrollWidth > element.clientWidth + 1) {
      out.push({ kind: 'text-ellipsis', selector: describe(element), detail: `ends in an ellipsis: "${text.slice(0, 40)}"` });
    }
  }
  return out;
}

const keyOf = (f: { kind: string; selector?: string }) => `${f.kind}|${f.selector ?? ''}`;

/** What is wrong at 200% and wasn't at the normal size. */
export function newAtZoom(before: Finding[], after: Finding[]): Finding[] {
  const had = new Set(before.map(keyOf));
  return after.filter((f) => !had.has(keyOf(f)));
}

export interface TextZoomOptions {
  /** The repo's layout-checks source (loadLayoutChecksSource), or null to run only this file's checks. */
  layoutSource: string | null;
}

/** On a page already open at 390 px: the 200% findings. Leaves the page zoomed (it's a copy). */
export async function runTextZoomCheck(page: any, options: TextZoomOptions): Promise<Finding[]> {
  const measure = async (): Promise<Finding[]> => {
    const found: Finding[] = [];
    if (options.layoutSource) {
      const layout = await runLayoutChecks(page, options.layoutSource, { minTapTarget: 44, minInputFontPx: 16, checkInputFont: false, ignore: [] });
      found.push(...layout.findings.filter((f) => f.kind !== 'tap-target'));
    }
    const cuts: TextCut[] = await page.evaluate(textCuts);
    found.push(...cuts.map((c): Finding => ({ source: 'text200', kind: c.kind, severity: 'warning', selector: c.selector, detail: c.detail })));
    return found;
  };
  const before = await measure();
  await page.addStyleTag({ content: TEXT_ZOOM_STYLE });
  await page.waitForTimeout(350);
  const after = await measure();
  return newAtZoom(before, after).map((f) => ({
    ...f, source: 'text200', severity: f.severity === 'error' ? 'error' : 'warning', detail: `at 200% text: ${f.detail}`,
  }));
}
