// A stand-in for the AWS CLI (WST_AWS). It records each call (WST_FAKE_AWS_LOG, one JSON line of
// arguments), and `ec2 start-instances --instance-ids <id>` "starts" the host whose note has that
// instance: its `<root>.down` file goes, so the ssh stand-in answers again. WST_FAKE_AWS_FAIL makes
// the start fail with that message, as AWS does when, say, spot has no capacity.
import fs from 'node:fs';
import path from 'node:path';
import { loadHosts } from '../hosts.ts';

function main(argv: string[]): void {
  if (process.env.WST_FAKE_AWS_LOG) fs.appendFileSync(process.env.WST_FAKE_AWS_LOG, JSON.stringify(argv) + '\n');
  if (process.env.WST_FAKE_AWS_FAIL && argv[1] === 'start-instances') {
    process.stderr.write(`An error occurred (InsufficientInstanceCapacity) when calling the StartInstances operation: ${process.env.WST_FAKE_AWS_FAIL}\n`);
    process.exit(254);
  }
  const value = (name: string): string => argv[argv.indexOf(name) + 1] ?? '';
  if (argv[0] === 'ec2' && argv[1] === 'start-instances') {
    const id = value('--instance-ids');
    const host = loadHosts().find((h) => h.instance === id);
    if (!host) {
      process.stderr.write(`An error occurred (InvalidInstanceID.NotFound): The instance ID '${id}' does not exist\n`);
      process.exit(254);
    }
    fs.rmSync(`${host.root}.down`, { force: true });
    process.stdout.write(JSON.stringify({ StartingInstances: [{ InstanceId: id, CurrentState: { Name: 'pending' }, PreviousState: { Name: 'stopped' } }] }) + '\n');
    return;
  }
  // cloud.ts checkAccount, before a start: the cloud account (WST_FAKE_AWS_ACCOUNT), and only the wst-cloud profile.
  if (argv[0] === 'sts' && argv[1] === 'get-caller-identity') {
    process.stdout.write(JSON.stringify({ Account: process.env.WST_FAKE_AWS_ACCOUNT || '222222222222', Arn: 'arn:aws:iam::222222222222:user/wst-cloud' }) + '\n');
    return;
  }
  if (argv[0] === 'configure' && argv[1] === 'list-profiles') {
    process.stdout.write('wst-cloud\n');
    return;
  }
  process.stderr.write(`fake-host-aws: no stand-in for ${argv.slice(0, 2).join(' ')}\n`);
  process.exit(252);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main(process.argv.slice(2));
