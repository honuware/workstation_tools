// No styling in the HTML (plan 6d.4, D19.5.1), the page half: after each step, every element with
// an inline `style` is listed. Those Angular Material and the CDK set themselves (overlays,
// ripples, the progress bar's transform) are allowed by name; anything else is a finding. The
// source half is the house rule that refuses `style=`, `[style.x]`, `<style>` and `styles:`.
//
// Allowed by name means by the element's own tag or class names, not by its ancestors: a `div`
// with `style="margin-top: 8px"` inside a `mat-card` is a finding. (A `mat-card` that itself
// carries an author's inline style isn't, since the page can't tell Material's styles from the
// author's on a host element: the source rule catches that one.) The one ancestor that counts is
// `.cdk-overlay-container`, whose panels the CDK positions with inline styles.
import type { Finding } from './findings.mts';

export interface InlineStyleAllow {
  /** A CSS selector for the elements that may carry an inline style. */
  selector: string;
  /** Why: the plan wants each entry to say. */
  reason: string;
}

export interface InlineStyleElement { selector: string; style: string; text: string }

/**
 * In the page: the elements with a non-empty `style` attribute that aren't Material's, the CDK's,
 * the kit's own (the caption, the mouse dot, the numbered boxes) or on `allow`. Self-contained:
 * Playwright ships it as source text.
 */
export function inlineStyleElements(allow: string[]): InlineStyleElement[] {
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
  const isLibrary = (element: Element): boolean => {
    const tag = element.tagName.toLowerCase();
    if (/^(mat|cdk)-/.test(tag)) return true;
    if (Array.from(element.classList).some((n) => /^(mat-|mdc-|cdk-|mat_)/.test(n))) return true;
    if (element.closest('.cdk-overlay-container')) return true;
    if (element.id === '__walk' || element.id === '__walkDot' || element.closest('#__walkMarks')) return true;
    return false;
  };
  const found: InlineStyleElement[] = [];
  for (const element of Array.from(document.querySelectorAll('[style]'))) {
    const style = (element.getAttribute('style') || '').trim();
    if (!style || isLibrary(element)) continue;
    if (allow.some((s) => { try { return element.matches(s); } catch { return false; } })) continue;
    found.push({ selector: describe(element), style: style.slice(0, 160), text: (element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30) });
  }
  return found;
}

/** The findings for what the page reported: one for each element and style, however many times a list repeats it. */
export function inlineStyleFindings(elements: InlineStyleElement[]): Finding[] {
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const e of elements) {
    const key = `${e.selector}|${e.style}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      source: 'platform', kind: 'inline-style', severity: 'error', selector: e.selector,
      detail: `${e.selector}${e.text ? ` ("${e.text}")` : ''} has style="${e.style}": styling belongs in the component's SCSS, from the theme's tokens`,
    });
  }
  return out;
}

export async function runInlineStyleCheck(page: any, allow: InlineStyleAllow[] = []): Promise<Finding[]> {
  const elements: InlineStyleElement[] = await page.evaluate(inlineStyleElements, allow.map((a) => a.selector));
  return inlineStyleFindings(elements);
}
