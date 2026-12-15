// Markdown that Obsidian can show: what the kernel escapes, and what a closer refuses.
import { describe, expect, it } from 'vitest';
import { escapeTags, markdownProblems } from './markdown.ts';

describe('escapeTags', () => {
  it("escapes a raw tag in prose (Mason's first review note, 12/15)", () => {
    expect(escapeTags('- Decision: "endpoint POST /api/purchase_pay_card/<id>".\r\nnext </p>\n')).toBe('- Decision: "endpoint POST /api/purchase_pay_card/\\<id>".\r\nnext \\</p>\n');
  });

  it.each(['use `/api/<id>` here', 'two ticks ``a ` <id>`` here', 'already \\<id>', 'see <https://example.com>', 'a<br>b', '3 < 4 and x <5', '```html\n<p>\n```', '---\nreason: <id>\n---\ntext'])('leaves %j', (text) => {
    expect(escapeTags(text)).toBe(text);
  });

  it('changes nothing the second time', () => {
    const once = escapeTags('vector<int> and <b>');
    expect(escapeTags(once)).toBe(once);
  });
});

describe('markdownProblems', () => {
  it.each([
    ['POST /api/x/<id>', /a raw <id> is an HTML tag/],
    ['text\n```\ncode', /line 2: a code block is opened and never closed/],
    ['%% hidden', /never closed, which hides the rest/],
    ['##Heading', /a heading needs a space/],
    ['- [] do it', /a checkbox is/],
    ['see [[Beta 12.4a', /not closed/],
    ['from $a to b$ now', /formula/],
    ['| a | b |\n|---|---|\n| x|y | z |', /3 cells, its header 2/],
  ])('refuses %j', (text, why) => {
    expect(markdownProblems(text).join('\n')).toMatch(why);
  });

  it.each(['## Fine\n- [ ] do it\n- [x] done', 'It costs $87.74 today, then $160.00.', '![[media/a.png]] and [[b]]', '| a | b |\n|---|---|\n| x\\|y | z |', '> ```\n> <p>\n> ```', '%% note %%'])('allows %j', (text) => {
    expect(markdownProblems(text)).toEqual([]);
  });

  it("leaves out what was there before: it isn't the stage's", () => {
    expect(markdownProblems('old <id>\nnew <p>', 'old <id>')).toEqual([expect.stringMatching(/^line 2: /)]);
  });
});
