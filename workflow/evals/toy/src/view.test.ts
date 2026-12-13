import { expect, it } from 'vitest';
import { itemsHtml, readValue } from './view.js';

it('shows each value as a list item', () => {
  expect(itemsHtml([3, 7])).toBe('<li>3</li><li>7</li>');
});

it('reads a number from the box, and nothing else', () => {
  expect(readValue(' 7 ')).toBe(7);
  expect(readValue('seven')).toBeNull();
  expect(readValue('')).toBeNull();
});
