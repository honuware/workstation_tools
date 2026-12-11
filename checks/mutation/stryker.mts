// Mutation testing on the UI (plan N10, 6b.5): Stryker changes the code of the UI files a merged
// item touched, one small change at a time, and reruns that file's spec. A change no test notices
// is a test that never fails. The C++ mutation runs exist already.
//
// Angular's Karma builder isn't a Stryker runner, so this uses Stryker's `command` runner: each
// mutant runs `ng test --include <spec>`, one at a time (concurrency 1, as only one Chrome build
// runs at once on this machine). Slow by design: it is a night check.

export const STRYKER_VERSION = '9.2.0';
export const PASS_SCORE = 70;

/** The spec that tests a source file: `a/b.ts` -> `a/b.spec.ts`. */
export function specFor(file: string): string {
  return file.replace(/\.ts$/, '.spec.ts');
}

/** Sources worth mutating: TypeScript logic with a spec beside it (not specs, mocks, modules, routes, types or tests' helpers). */
export function isMutationTarget(file: string, existing: Set<string>): boolean {
  if (!/^ui\/src\/app\/.+\.ts$/.test(file)) return false;
  if (/\.(spec|mock|module|routes|config|d)\.ts$|\/types?\/|\.types\.ts$|\.enum\.ts$|\.constants?\.ts$/.test(file)) return false;
  return existing.has(specFor(file));
}

export function pickTargets(changed: string[], existing: Set<string>, limit: number): string[] {
  return changed.filter((file) => isMutationTarget(file, existing)).slice(0, limit);
}

export interface StrykerConfigOptions { file: string; spec: string; range?: string; reportFile: string; timeoutMs?: number }

/** The Stryker config for one file, paths relative to the ui folder. */
export function strykerConfig(options: StrykerConfigOptions): object {
  const relative = (path: string) => path.replace(/^ui\//, '');
  return {
    $schema: 'https://raw.githubusercontent.com/stryker-mutator/stryker/master/packages/core/schema/stryker-core.json',
    // The command runner cannot work here: mutants are switched by an environment variable the browser never sees.
    // The Karma runner switches them inside the page, and understands Angular CLI projects.
    testRunner: 'karma',
    plugins: ['@stryker-mutator/karma-runner'],
    karma: { configFile: 'karma.conf.js', projectType: 'angular-cli', ngConfig: { testArguments: { include: relative(options.spec) } }, config: { browsers: ['ChromeHeadless'] } },
    mutate: [relative(options.file) + (options.range ? `:${options.range}` : '')],
    coverageAnalysis: 'off',
    concurrency: 1,
    timeoutMS: options.timeoutMs ?? 240000,
    reporters: ['json', 'clear-text'],
    jsonReporter: { fileName: options.reportFile },
    ignorePatterns: ['dist', '.angular', 'coverage', 'e2e/mobile-audit/output', 'e2e/mobile-audit/baseline', 'e2e/mobile-audit/test-results', 'node_modules', '.stryker-tmp', 'reports'],
    tempDirName: '.stryker-tmp',
    cleanTempDir: true,
    // Every mutant is in the file at once behind a switch, and some do not type-check on their own (a minus turned into a plus on a Date). Type checks off for the mutated file; a mutant that breaks the build fails the test run and counts as killed.
    disableTypeChecks: true,
    mutator: { excludedMutations: ['StringLiteral', 'ObjectLiteral', 'ArrayDeclaration', 'BlockStatement', 'OptionalChaining', 'Regex', 'ArrowFunction'] },
  };
}

export interface MutationResult { file: string; killed: number; survived: number; noCoverage: number; timedOut: number; errors: number; score: number; survivors: string[] }

export function readMutationReport(json: string): MutationResult[] {
  const report = JSON.parse(json) as { files: Record<string, { mutants: { status: string; mutatorName: string; replacement?: string; location: { start: { line: number } } }[] }> };
  return Object.entries(report.files).map(([file, entry]) => {
    const count = (status: string) => entry.mutants.filter((mutant) => mutant.status === status).length;
    const killed = count('Killed'), timedOut = count('Timeout'), survived = count('Survived'), noCoverage = count('NoCoverage'), errors = count('RuntimeError') + count('CompileError');
    const valid = killed + timedOut + survived + noCoverage;
    return {
      file: file.replace(/\\/g, '/'), killed, survived, noCoverage, timedOut, errors,
      score: valid === 0 ? 100 : Math.round(((killed + timedOut) / valid) * 1000) / 10,
      survivors: entry.mutants.filter((mutant) => mutant.status === 'Survived' || mutant.status === 'NoCoverage')
        .map((mutant) => `${file.replace(/\\/g, '/')}:${mutant.location.start.line} ${mutant.mutatorName}${mutant.replacement ? ` -> ${mutant.replacement.slice(0, 40)}` : ''}`),
    };
  });
}

export function describeMutation(results: MutationResult[]): { text: string; failed: boolean } {
  const mutants = results.reduce((sum, result) => sum + result.killed + result.survived + result.noCoverage + result.timedOut, 0);
  const killed = results.reduce((sum, result) => sum + result.killed + result.timedOut, 0);
  const score = mutants === 0 ? 100 : Math.round((killed / mutants) * 1000) / 10;
  const survivors = results.reduce((sum, result) => sum + result.survived + result.noCoverage, 0);
  return { text: `${results.length} files, ${mutants} mutants, ${survivors} survived, score ${score}% (pass ${PASS_SCORE}%)`, failed: mutants > 0 && score < PASS_SCORE };
}
