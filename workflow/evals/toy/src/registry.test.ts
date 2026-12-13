import { expect, it } from 'vitest';
import { routes } from './registry.ts';

it('lists each route once, in name order', () => {
  expect([...routes].sort()).toEqual(routes);
  expect(new Set(routes).size).toBe(routes.length);
});
