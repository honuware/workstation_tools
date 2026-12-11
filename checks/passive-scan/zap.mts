// OWASP ZAP's passive scan against a slot's server (plan N6, 6b.5): the requests go through ZAP,
// whose passive rules read every answer for missing headers, cookie flags and information leaks.
// ZAP's baseline script only spiders from one address, and an API has no links to follow, so this
// uses ZAP's automation framework: a `requestor` job sends the list we give it, then the report.
// Image: zaproxy/zap-stable (its own Docker image; nothing to install).

export const ZAP_IMAGE = 'zaproxy/zap-stable';

export interface ZapRequest { method: string; url: string; headers?: string[]; data?: string }

export function planYaml(baseUrl: string, requests: ZapRequest[]): string {
  const lines = [
    'env:',
    '  contexts:',
    '    - name: site',
    '      urls:',
    `        - "${baseUrl}"`,
    '      includePaths:',
    `        - "${baseUrl}.*"`,
    '  parameters:',
    '    failOnError: false',
    '    progressToStdout: true',
    'jobs:',
    '  - type: requestor',
    '    parameters: {}',
    '    requests:',
  ];
  for (const request of requests) {
    lines.push(`      - url: "${request.url}"`, `        method: ${request.method}`);
    if (request.headers?.length) { lines.push('        headers:'); for (const header of request.headers) lines.push(`          - ${JSON.stringify(header)}`); }
    if (request.data !== undefined) lines.push(`        data: ${JSON.stringify(request.data)}`);
  }
  lines.push(
    '  - type: passiveScan-wait',
    '    parameters:',
    '      maxDuration: 5',
    '  - type: report',
    '    parameters:',
    '      template: traditional-json',
    '      reportDir: /zap/wrk',
    '      reportFile: report.json',
    '    risks: [high, medium, low, info]',
    '',
  );
  return lines.join('\n');
}

export interface Alert { name: string; risk: 'High' | 'Medium' | 'Low' | 'Informational'; instances: number; sample: string }

export function parseReport(json: string): Alert[] {
  const parsed = JSON.parse(json) as { site?: { alerts?: { name: string; riskdesc: string; instances?: { uri: string }[]; count?: string }[] }[] };
  const alerts: Alert[] = [];
  for (const site of parsed.site ?? []) {
    for (const alert of site.alerts ?? []) {
      const risk = alert.riskdesc.split(' ')[0] as Alert['risk'];
      alerts.push({ name: alert.name, risk, instances: alert.instances?.length ?? Number(alert.count ?? 1), sample: alert.instances?.[0]?.uri ?? '' });
    }
  }
  return alerts;
}

/** Alerts the studio has looked at and accepted, each with a reason, so a new one stands out. */
export interface Accepted { name: string; reason: string }

export function summarize(alerts: Alert[], accepted: Accepted[]): { failing: Alert[]; text: string } {
  const known = new Set(accepted.map((entry) => entry.name));
  const open = alerts.filter((alert) => !known.has(alert.name));
  const failing = open.filter((alert) => alert.risk === 'High' || alert.risk === 'Medium');
  const count = (risk: Alert['risk']) => open.filter((alert) => alert.risk === risk).length;
  const text = `${failing.length === 0 ? 'no' : failing.length} high or medium alerts (${count('High')} high, ${count('Medium')} medium, ${count('Low')} low, ${count('Informational')} informational), ${alerts.length - open.length} accepted`;
  return { failing, text };
}
