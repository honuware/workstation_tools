// Fonts, weights, sizes and colours only from the theme (plan 6d.4, D19.5.2), the page half.
//
// Under the second studio's Site Theme, every visible text element's computed font family, weight,
// size and colour must be one the theme defines. A text element still in another studio's font, in
// a weight the theme doesn't have, or in a colour outside its palette is a finding that names the
// element and the CSS rule that set the value. The source half is stylelint
// (`stylelint-declaration-strict-value`, `npm run lint:styles`).
//
// The expected theme is an input. Two forms are read:
//   - a roles file, written by hand or by the seed data's author:
//       { "roles": { "body": { "family": "Zebra Sans", "weight": 400, "size": "16px", "colour": "#2b2b2b" },
//                    "heading": { "family": "Zebra Serif", "weight": [600, 700], "size": ["24px", "40px"], "colour": "#0a3d62" } },
//         "extraColours": ["#ffffff"] }
//     Each role's family, weight, size and colour may be one value or a list.
//   - the `theme` map of the server's public GET /api/site_info (CSS custom property -> value:
//     `--font-body`, `--weight-semibold`, `--text-base`, `--theme-ink` and so on), or the whole
//     response (the map is its `theme` key). Only the tokens the studio set are in it, so the
//     defaults for the rest (`_tokens.scss`) aren't allowed unless passed as `extraColours`.
import type { Finding } from './findings.mts';

export interface Theme {
  /** First family names, lower case, unquoted. */
  families: string[];
  weights: number[];
  /** px */
  sizes: number[];
  /** `rgb(r, g, b)` */
  colours: string[];
  /** Which role each allowed value came from, for the message ("heading, display"). */
  roleOf: Record<string, string>;
}

// ---------------------------------------------------------------- normalising

export function normalizeFamily(value: string): string {
  const first = value.split(',')[0] ?? '';
  return first.trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
}

export function normalizeWeight(value: string | number): number | null {
  if (typeof value === 'number') return value;
  const v = String(value).trim().toLowerCase();
  if (v === 'normal') return 400;
  if (v === 'bold') return 700;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function normalizeSize(value: string | number): number | null {
  if (typeof value === 'number') return value;
  const m = /^(-?[\d.]+)\s*(px|rem|em)?$/i.exec(String(value).trim());
  if (!m) return null;
  const n = Number(m[1]);
  return /rem|em/i.test(m[2] ?? '') ? n * 16 : n;
}

const NAMED: Record<string, string> = { white: 'rgb(255, 255, 255)', black: 'rgb(0, 0, 0)' };

/** `#abc`, `#aabbcc`, `#aabbccdd`, `rgb()` and `rgba()` as `rgb(r, g, b)`; null when it isn't a colour (or is fully transparent). */
export function normalizeColour(value: string): string | null {
  const v = String(value).trim().toLowerCase();
  if (NAMED[v]) return NAMED[v];
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return `rgb(${[...m[1]].map((c) => parseInt(c + c, 16)).join(', ')})`;
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(v);
  if (m) return `rgb(${[0, 2, 4].map((i) => parseInt(m![1].slice(i, i + 2), 16)).join(', ')})`;
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(v);
  if (m) {
    if (m[4] !== undefined && Number.parseFloat(m[4]) === 0) return null;
    return `rgb(${m[1]}, ${m[2]}, ${m[3]})`;
  }
  return null;
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

// ---------------------------------------------------------------- the input

/** A roles file as a Theme. */
export function themeFromRoles(json: { roles?: Record<string, Record<string, unknown>>; extraColours?: string[] }): Theme {
  const theme: Theme = { families: [], weights: [], sizes: [], colours: [], roleOf: {} };
  const add = <T,>(list: T[], value: T | null, key: string, role: string) => {
    if (value === null || (typeof value === 'number' && Number.isNaN(value))) return;
    if (!list.includes(value)) list.push(value);
    theme.roleOf[key] = theme.roleOf[key] ? `${theme.roleOf[key]}, ${role}` : role;
  };
  for (const [role, spec] of Object.entries(json.roles ?? {})) {
    for (const f of asList(spec.family)) add(theme.families, normalizeFamily(String(f)), `family:${normalizeFamily(String(f))}`, role);
    for (const w of asList(spec.weight)) { const n = normalizeWeight(w as string | number); add(theme.weights, n, `weight:${n}`, role); }
    for (const s of asList(spec.size)) { const n = normalizeSize(s as string | number); add(theme.sizes, n, `size:${n}`, role); }
    for (const c of asList(spec.colour ?? spec.color)) { const n = normalizeColour(String(c)); add(theme.colours, n, `colour:${n}`, role); }
  }
  for (const c of json.extraColours ?? []) add(theme.colours, normalizeColour(c), `colour:${normalizeColour(c)}`, 'extra');
  return theme;
}

/** Resolves `var(--x)` through the same map (a few levels), or returns the value as it is. */
function resolveVar(value: string, map: Record<string, string>, depth = 0): string | null {
  const m = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(value.trim());
  if (!m) return value;
  if (depth > 5) return null;
  const next = map[m[1]];
  if (next === undefined) return m[2] ? resolveVar(m[2], map, depth + 1) : null;
  return resolveVar(next, map, depth + 1);
}

/** The `theme` map of /api/site_info (or the whole response) as a Theme. */
export function themeFromSiteInfo(json: Record<string, any>, extraColours: string[] = []): Theme {
  const map: Record<string, string> = json.theme && typeof json.theme === 'object' ? json.theme : json;
  const roles: Record<string, Record<string, unknown>> = {};
  for (const [name, raw] of Object.entries(map)) {
    if (!name.startsWith('--') || typeof raw !== 'string') continue;
    const value = resolveVar(raw, map);
    if (value === null) continue;
    const role = name.slice(2);
    if (/^font-/.test(role)) roles[role] = { family: value };
    else if (/^weight-/.test(role)) roles[role] = { weight: value };
    else if (/^text-/.test(role)) roles[role] = { size: value };
    else if (/^(theme|palette)-/.test(role) && normalizeColour(value)) roles[role] = { colour: value };
  }
  return themeFromRoles({ roles, extraColours });
}

/** Either form. */
export function parseTheme(json: Record<string, any>): Theme {
  if (json.roles) return themeFromRoles(json as any);
  return themeFromSiteInfo(json, json.extraColours);
}

// ---------------------------------------------------------------- in the page

export interface TextSample {
  selector: string;
  text: string;
  family: string;
  weight: string;
  size: string;
  colour: string;
  /** The rule that set each of them: `.legacy-note { font-family: Roboto } in a <style> block`. */
  rules: { family: string; weight: string; size: string; colour: string };
}

/**
 * In the page: each distinct visible text element (one that has text of its own), with its computed
 * font family, weight, size and colour, and the rule that set each. Self-contained.
 */
export function textSamples(): TextSample[] {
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
  const hidden = (element: Element): boolean => {
    for (let c: Element | null = element; c; c = c.parentElement) {
      const s = getComputedStyle(c);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return true;
    }
    const r = element.getBoundingClientRect();
    return r.width === 0 || r.height === 0;
  };
  const origin = (sheet: CSSStyleSheet): string => (sheet.href ? sheet.href.replace(/^https?:\/\/[^/]+/, '') : 'a <style> block');
  const findRule = (element: Element, property: string): string => {
    for (let current: Element | null = element; current; current = current.parentElement) {
      const inline = (current as HTMLElement).style?.getPropertyValue(property);
      const via = current === element ? '' : ` (inherited from ${describe(current)})`;
      if (inline) return `${describe(current)} style="${property}: ${inline}"${via}`;
      let best = '';
      const walk = (rules: CSSRuleList, sheet: CSSStyleSheet) => {
        for (const rule of Array.from(rules)) {
          const styled = rule as CSSStyleRule;
          if (styled.selectorText !== undefined && styled.style) {
            let hit = false;
            try { hit = current!.matches(styled.selectorText); } catch { hit = false; }
            const value = styled.style.getPropertyValue(property);
            if (hit && value) best = `${styled.selectorText} { ${property}: ${value} } in ${origin(sheet)}${via}`;
          } else if ((rule as CSSGroupingRule).cssRules) {
            const media = (rule as CSSMediaRule).media;
            if (!media || window.matchMedia(media.mediaText).matches) walk((rule as CSSGroupingRule).cssRules, sheet);
          }
        }
      };
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try { rules = sheet.cssRules; } catch { continue; }
        walk(rules, sheet);
      }
      if (best) return best;
    }
    return 'the browser\'s own default';
  };

  const out: TextSample[] = [];
  const seen = new Set<string>();
  for (const element of Array.from(document.body.querySelectorAll('*'))) {
    if (out.length >= 600) break;
    if (/^(script|style|noscript|template|svg|path|option)$/i.test(element.tagName)) continue;
    if (element.closest('#__walk, #__walkDot, #__walkMarks, mat-icon, .material-icons, svg')) continue;
    const own = Array.from(element.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
    if (!own || hidden(element)) continue;
    const style = getComputedStyle(element);
    const family = style.fontFamily;
    if (/icon|symbols/i.test(family.split(',')[0])) continue;
    const selector = describe(element);
    const key = `${selector}|${family}|${style.fontWeight}|${style.fontSize}|${style.color}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      selector, text: own.slice(0, 30), family, weight: style.fontWeight, size: style.fontSize, colour: style.color,
      rules: { family: findRule(element, 'font-family'), weight: findRule(element, 'font-weight'), size: findRule(element, 'font-size'), colour: findRule(element, 'color') },
    });
  }
  return out;
}

// ---------------------------------------------------------------- judging

const SIZE_TOLERANCE_PX = 0.5;

type Property = 'family' | 'weight' | 'size' | 'colour';

interface Group { property: Property; shown: string; rule: string; elements: TextSample[] }

/** The samples that differ from the theme: grouped by property, value and rule, each naming its element and rule. */
export function judgeTextStyles(samples: TextSample[], theme: Theme, options: { alsoColours?: string[] } = {}): Finding[] {
  const groups = new Map<string, Group>();
  const note = (property: Property, shown: string, sample: TextSample) => {
    const rule = sample.rules[property];
    const key = `${property}|${shown}|${rule}`;
    const g = groups.get(key) ?? { property, shown, rule, elements: [] };
    g.elements.push(sample);
    groups.set(key, g);
  };
  const extra = (options.alsoColours ?? []).map((c) => normalizeColour(c)).filter((c): c is string => !!c);
  for (const s of samples) {
    const family = normalizeFamily(s.family);
    if (theme.families.length && !theme.families.includes(family)) note('family', family, s);
    const weight = normalizeWeight(s.weight);
    if (theme.weights.length && weight !== null && !theme.weights.includes(weight)) note('weight', String(weight), s);
    const size = normalizeSize(s.size);
    if (theme.sizes.length && size !== null && !theme.sizes.some((t) => Math.abs(t - size) <= SIZE_TOLERANCE_PX)) note('size', `${size}px`, s);
    const colour = normalizeColour(s.colour);
    if (theme.colours.length && colour !== null && !theme.colours.includes(colour) && !extra.includes(colour)) note('colour', colour, s);
  }
  const NAMES: Record<Property, [string, string]> = {
    family: ['theme-font-family', 'font-family'], weight: ['theme-font-weight', 'font-weight'],
    size: ['theme-font-size', 'font-size'], colour: ['theme-colour', 'colour'],
  };
  const allowedText = (property: Property): string => {
    const list = property === 'family' ? theme.families : property === 'weight' ? theme.weights : property === 'size' ? theme.sizes.map((n) => `${n}px`) : theme.colours;
    const shown = list.slice(0, 8).map(String).join(', ');
    return list.length > 8 ? `${shown}, ...` : shown;
  };
  const out: Finding[] = [];
  for (const g of groups.values()) {
    const [kind, label] = NAMES[g.property];
    const first = g.elements[0];
    const more = g.elements.length > 1 ? ` and ${g.elements.length - 1} more` : '';
    out.push({
      source: 'platform', kind, severity: 'error', selector: first.selector,
      detail: `${label} ${g.shown} isn't in the theme (${allowedText(g.property)}): ${first.selector} "${first.text}"${more}, set by ${g.rule}`,
    });
  }
  return out;
}

export async function runThemeCheck(page: any, theme: Theme, options: { alsoColours?: string[] } = {}): Promise<Finding[]> {
  const samples: TextSample[] = await page.evaluate(textSamples);
  return judgeTextStyles(samples, theme, options);
}
