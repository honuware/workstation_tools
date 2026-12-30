// The route census's list (plan 6d.2): every route has a row in the permission matrix, so the rows
// are the complete list of routes and methods. They're read from the two files that register them:
// honuware's `route_census_test.cpp` (the framework's routes) and the app's
// `app_permission_matrix_test.cpp`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reposFolder } from '../../core/src/owner.ts';

/** `access` is the matrix row's who-may-call-it name: `kPublicAccess`, `kSignedInAccess`, `kStaffAccess`, `kAdminAccess`, or another. */
export interface Route { method: string; rule: string; access?: string }

export const matrixFiles = (): string[] => [
  join(reposFolder(), 'server_components', 'components', 'testing', 'endpoints', 'route_census_test.cpp'),
  join(reposFolder(), 'knottyyoga', 'server', 'knottyyoga_server', 'src', 'endpoints', 'app_permission_matrix_test.cpp'),
];

const ROW = /\b(?:Row|ProbedRow|OwnedRow)\(\s*"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*"([^"]+)"(?:\s*,\s*(k\w+Access))?/g;

export function parseRoutes(source: string): Route[] {
  const seen = new Set<string>();
  const routes: Route[] = [];
  for (const match of source.matchAll(ROW)) {
    const key = `${match[1]} ${match[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({ method: match[1], rule: match[2], access: match[3] });
  }
  return routes;
}

export function loadRoutes(files: string[] = matrixFiles()): Route[] {
  const seen = new Set<string>();
  const routes: Route[] = [];
  for (const file of files) {
    for (const route of parseRoutes(readFileSync(file, 'utf8'))) {
      const key = `${route.method} ${route.rule}`;
      if (!seen.has(key)) { seen.add(key); routes.push(route); }
    }
  }
  return routes;
}

/** The rule with each tag replaced by a value that parses: `<int>` a number, `<string>` and `<path>` text. */
export function concreteUrl(rule: string, values: { int?: string; string?: string } = {}): string {
  return rule.replace(/<int>/g, values.int ?? '1').replace(/<(?:string|path)>/g, values.string ?? 'x');
}

export function hasTag(rule: string): boolean {
  return /<(?:int|string|path)>/.test(rule);
}
