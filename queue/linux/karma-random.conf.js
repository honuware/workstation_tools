// Karma in random order (plan 6b.5, night check "tests in random order"): the repo's own
// karma.conf.js with Jasmine's random order forced on and a printed seed. KARMA_SEED fixes the
// seed to replay a failure; otherwise one is drawn. Used with `ng test --karma-config=...`
// inside the Angular Linux gate (the project is copied to /work, this file is mounted at /tools).
const base = require('/work/karma.conf.js');

module.exports = function (config) {
  base(config);
  const seed = process.env.KARMA_SEED || String(Math.floor(Math.random() * 100000));
  console.log('Randomized with seed ' + seed);
  config.set({
    basePath: '/work',
    client: { jasmine: { random: true, seed: seed }, clearContext: false },
    reporters: ['progress'],
    // The Angular builder registers this launcher for its own config; with --karma-config it must be here.
    customLaunchers: { ChromeHeadlessNoSandbox: { base: 'ChromeHeadless', flags: ['--no-sandbox'] } },
  });
};
