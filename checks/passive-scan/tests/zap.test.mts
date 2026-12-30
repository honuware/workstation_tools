import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReport, planYaml, summarize } from '../zap.mts';

test('the plan lists every request, with its headers and body, then waits for the passive scan and writes the report', () => {
  const yaml = planYaml('http://host.docker.internal:18280', [
    { method: 'GET', url: 'http://host.docker.internal:18280/api/health' },
    { method: 'POST', url: 'http://host.docker.internal:18280/api/login', headers: ['Content-Type: application/json'], data: '{"email":"a"}' },
  ]);
  assert.match(yaml, /includePaths:\n {8}- "http:\/\/host\.docker\.internal:18280\.\*"/);
  assert.match(yaml, /- url: "http:\/\/host\.docker\.internal:18280\/api\/health"\n {8}method: GET\n/);
  assert.match(yaml, /headers:\n {10}- "Content-Type: application\/json"\n {8}data: "\{\\"email\\":\\"a\\"\}"/);
  assert.ok(yaml.indexOf('type: requestor') < yaml.indexOf('type: passiveScan-wait'));
  assert.ok(yaml.indexOf('type: passiveScan-wait') < yaml.indexOf('type: report'));
});

const report = JSON.stringify({ site: [{ alerts: [
  { name: 'Missing Anti-clickjacking Header', riskdesc: 'Medium (Medium)', instances: [{ uri: 'http://x/api/a' }, { uri: 'http://x/api/b' }] },
  { name: 'Server Leaks Version Information', riskdesc: 'Low (High)', instances: [{ uri: 'http://x/api/a' }] },
  { name: 'Cookie Without Secure Flag', riskdesc: 'High (Medium)', instances: [{ uri: 'http://x/api/login' }] },
] }] });

test('alerts are read with their risk and instance count', () => {
  const alerts = parseReport(report);
  assert.deepEqual(alerts.map((a) => [a.risk, a.instances]), [['Medium', 2], ['Low', 1], ['High', 1]]);
});

test('high and medium alerts fail unless accepted with a reason', () => {
  const alerts = parseReport(report);
  const open = summarize(alerts, []);
  assert.equal(open.failing.length, 2);
  assert.match(open.text, /^2 high or medium alerts \(1 high, 1 medium, 1 low, 0 informational\), 0 accepted$/);
  const accepted = summarize(alerts, [{ name: 'Missing Anti-clickjacking Header', reason: 'the API sends JSON, never a page' }]);
  assert.equal(accepted.failing.length, 1);
  assert.match(accepted.text, /1 accepted$/);
});

test('an empty report is no alerts', () => {
  assert.deepEqual(parseReport('{}'), []);
  assert.match(summarize([], []).text, /^no high or medium alerts/);
});
