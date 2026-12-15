// The design recheck's section: what is still open is marked, and what is new is listed, never only counted.
import { describe, expect, it } from 'vitest';
import { designSection, parseDesignAnswer } from './batch.ts';

const at = new Date('2026-12-15T14:01:00');
const first = designSection(parseDesignAnswer('DEFECT: DR6 | all | wide | The content is not centred.\nDEFECT: DR45 | A3, B1 | all | No message.\nSUGGESTION: A1 | all | Shorter. | general: no'), 6, at, null);

describe('the design recheck', () => {
  it('adds a defect the first review did not have, numbered on, above the suggestions (the pilot, 12/15)', () => {
    const out = designSection(parseDesignAnswer('DEFECT: DR24 | all | phones | Buttons under 44 px.\nDEFECT: DR28 | all | all | Two spellings.'), 6, at, first);
    expect(out[1]).toMatch(/^\*Recheck, .*: none open, 2 new\.\*$/);
    const d3 = out.indexOf('- **D3.** DR24 · all · phones: Buttons under 44 px. *(New in the recheck.)*');
    expect(d3).toBeGreaterThan(0);
    expect(out.slice(d3 + 1, d3 + 4)).toEqual(['- **D4.** DR28 · all · all: Two spellings. *(New in the recheck.)*', '', '### Suggestions']);
    expect(out.join('\n')).not.toContain('Still open');
  });

  it('marks one that is still there, though the steps are not written the same', () => {
    const out = designSection(parseDesignAnswer('DEFECT: DR45 | A3 | phones | Still no message.'), 6, at, first);
    expect(out[1]).toMatch(/: 1 defect still open\.\*$/);
    expect(out[out.findIndex((l) => l.startsWith('- **D2.**')) + 1]).toBe('  - Still open after the fix.');
    expect(out.some((l) => l.includes('New in the recheck'))).toBe(false);
  });

  it('says none open, and takes a first new defect where there were none', () => {
    const clean = parseDesignAnswer('CLEAN: The steps keep to the rules.');
    expect(designSection(clean, 6, at, first)[1]).toMatch(/: none open\.\*$/);
    const none = designSection(clean, 6, at, null);
    const out = designSection(parseDesignAnswer('DEFECT: DR6 | A1 | wide | Off centre.'), 6, at, none);
    expect(out.join('\n')).toMatch(/### Defects\n- \*\*D1\.\*\* DR6 · A1 · wide: Off centre\. \*\(New in the recheck\.\)\*\n\n### Suggestions/);
  });
});
