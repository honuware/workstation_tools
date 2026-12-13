import { describe, expect, it } from 'vitest';
import { SortedList } from './list.ts';

describe('SortedList', () => {
  it('keeps values in order', () => {
    const list = new SortedList([7, 3, 12]);
    expect(list.toArray()).toEqual([3, 7, 12]);
  });

  it('adds a value only once', () => {
    const list = new SortedList([3]);
    list.add(3);
    expect(list.size).toBe(1);
  });

  it('removes a value', () => {
    const list = new SortedList([3, 7, 12]);
    list.remove(7);
    expect(list.toArray()).toEqual([3, 12]);
  });

  it('finds the first value, and not a missing one', () => {
    const list = new SortedList([3, 7, 12]);
    expect(list.find(3)).toBe(0);
    expect(list.find(5)).toBe(-1);
  });
});
