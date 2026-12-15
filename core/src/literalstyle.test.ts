// What `wst check no-literal-styles` calls a literal: theme tokens pass, values written out don't.
import { describe, expect, it } from 'vitest';
import { LITERAL_STYLE } from './checks.ts';

describe('no-literal-styles', () => {
  it.each(['font-size: var(--text-sm);', 'font-size:var(--text-sm);', 'font-weight:  var(--weight-semibold);', 'line-height: inherit;', 'font-size: $small;', 'color: var(--theme-text);', 'margin: 4px;'])('allows %s', (line) => {
    expect(LITERAL_STYLE.test('+  ' + line)).toBe(false);
  });

  it.each(['font-size: 14px;', 'font-size:14px;', 'font-weight: 600;', 'line-height: 1.2;', "font-family: 'Arial';", 'color: #ff0000;', 'color: rgb(1, 2, 3);', '<p style="margin: 0">', '[style.width]="w"'])('refuses %s', (line) => {
    expect(LITERAL_STYLE.test('+  ' + line)).toBe(true);
  });
});
