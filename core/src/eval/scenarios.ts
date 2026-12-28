// Every workflow scenario (Phase 9.2: D17's table, 1 to 20; the review website's, 21 to 24; the ci stage on GitHub, 25), in order.
import type { Scenario } from './scenario.ts';
import { s25 } from './ci.ts';
import { s11, s12 } from './dispatch.ts';
import { s14, s15, s16, s17, s18, s19, s20 } from './findings.ts';
import { s21, s22, s23, s24 } from './review.ts';
import { s03, s09, s13 } from './safety.ts';
import { s01, s02, s04, s05, s06, s07, s08, s10 } from './stages.ts';

export type { Scenario } from './scenario.ts';

export const SCENARIOS: Scenario[] = [s01, s02, s03, s04, s05, s06, s07, s08, s09, s10, s11, s12, s13, s14, s15, s16, s17, s18, s19, s20, s21, s22, s23, s24, s25].sort((a, b) => a.id.localeCompare(b.id));
