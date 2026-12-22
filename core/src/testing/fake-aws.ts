// A stand-in for the AWS CLI (WST_AWS), for cloud.test.ts: one pretend account per profile, kept in
// the JSON file FAKE_AWS_STATE, and every call appended to FAKE_AWS_LOG. It answers the calls
// cloud.ts makes, in the CLI's own shapes, and fails the way the CLI does
// ("An error occurred (Code) when calling the X operation: ...", exit 254).
import crypto from 'node:crypto';
import fs from 'node:fs';

export interface FakeInstance {
  id: string; host: string; state: string; lifecycle: 'spot' | ''; zone: string; request: Record<string, any>; tags: { Key: string; Value: string }[];
}
export interface FakeAccount {
  roles: string[]; attached: Record<string, string[]>; instanceProfiles: Record<string, string[]>;
  vpcs: { id: string; isDefault: boolean }[]; subnets: { id: string; vpc: string; zone: string }[];
  groups: { id: string; name: string; vpc: string; ingress: any[]; egress: any[] }[];
  keys: { name: string; fingerprint: string }[];
  instances: FakeInstance[];
  spotRequests: { id: string; host: string; state: string; instance: string }[];
  /** Zones where spot has no room ('*' for all). */
  spotRefused: string[];
  /** How many run-instances calls fail first because the new instance profile isn't seen yet. */
  profileLag: number;
  next: number;
}
export interface FakeState {
  /** profile -> account ID; a profile missing here isn't configured. */
  profiles: Record<string, string>;
  accounts: Record<string, FakeAccount>;
  image: string;
  spotHistory: { AvailabilityZone: string; SpotPrice: string; Timestamp: string }[];
  onDemand: string;
}

export function freshAccount(): FakeAccount {
  return {
    roles: [], attached: {}, instanceProfiles: {},
    vpcs: [{ id: 'vpc-default', isDefault: true }],
    subnets: ['a', 'b', 'c', 'd'].map((z) => ({ id: `subnet-${z}`, vpc: 'vpc-default', zone: `us-west-2${z}` })),
    groups: [], keys: [], instances: [], spotRequests: [], spotRefused: [], profileLag: 0, next: 1,
  };
}

export function freshState(): FakeState {
  return {
    profiles: { 'wst-cloud': '222222222222', 'knottyyoga-deploy': '111111111111' },
    accounts: { '222222222222': freshAccount(), '111111111111': freshAccount() },
    image: 'ami-0ubuntu2404',
    spotHistory: [
      { AvailabilityZone: 'us-west-2a', SpotPrice: '0.2600', Timestamp: '2026-12-21T10:00:00Z' },
      { AvailabilityZone: 'us-west-2a', SpotPrice: '0.2400', Timestamp: '2026-12-21T09:00:00Z' },
      { AvailabilityZone: 'us-west-2b', SpotPrice: '0.3100', Timestamp: '2026-12-21T10:00:00Z' },
    ],
    onDemand: '0.7140000000',
  };
}

function main(): void {
  const stateFile = process.env.FAKE_AWS_STATE!;
  const state: FakeState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const argv = process.argv.slice(2);
  const opt = (name: string): string => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : '';
  };
  const opts = (name: string): string[] => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return [];
    const out: string[] = [];
    for (let j = i + 1; j < argv.length && !argv[j].startsWith('--'); j++) out.push(argv[j]);
    return out;
  };
  const profile = opt('profile');
  fs.appendFileSync(process.env.FAKE_AWS_LOG!, JSON.stringify({ argv, profile, region: opt('region'), envKey: process.env.AWS_ACCESS_KEY_ID ?? '', envProfile: process.env.AWS_PROFILE ?? '' }) + '\n');
  const save = (): void => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  function answer(value: unknown): never {
    save();
    fs.writeSync(1, JSON.stringify(value, null, 2) + '\n');
    process.exit(0);
  }
  function fail(code: string, message: string, operation = 'X'): never {
    save();
    fs.writeSync(2, `\nAn error occurred (${code}) when calling the ${operation} operation: ${message}\n`);
    process.exit(254);
  }
  const fileArg = (value: string): string => fs.readFileSync(value.replace(/^fileb?:\/\//, ''), 'utf8');
  const filters = (): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const f of opts('filters')) {
      const m = f.match(/^Name=([^,]+),Values=(.*)$/);
      if (m) out[m[1]] = m[2].split(',');
    }
    return out;
  };

  const [service, command] = argv;
  if (service === 'configure' && command === 'list-profiles') {
    fs.writeSync(1, Object.keys(state.profiles).join('\n') + '\n');
    process.exit(0);
  }
  const accountId = state.profiles[profile];
  if (!accountId) {
    fs.writeSync(2, `\nThe config profile (${profile}) could not be found\n`);
    process.exit(255);
  }
  const a = state.accounts[accountId];
  const id = (prefix: string): string => `${prefix}-${String(a.next++).padStart(4, '0')}`;
  const key = `${service} ${command}`;

  switch (key) {
    case 'sts get-caller-identity':
      answer({ UserId: 'AIDAFAKE', Account: accountId, Arn: `arn:aws:iam::${accountId}:user/wst-cloud` });
      break;
    case 'iam get-role':
      if (!a.roles.includes(opt('role-name'))) fail('NoSuchEntity', `The role with name ${opt('role-name')} cannot be found.`, 'GetRole');
      answer({ Role: { RoleName: opt('role-name') } });
      break;
    case 'iam create-role':
      JSON.parse(fileArg(opt('assume-role-policy-document')));
      a.roles.push(opt('role-name'));
      answer({ Role: { RoleName: opt('role-name') } });
      break;
    case 'iam attach-role-policy':
      a.attached[opt('role-name')] = [...new Set([...(a.attached[opt('role-name')] ?? []), opt('policy-arn')])];
      answer({});
      break;
    case 'iam get-instance-profile': {
      const roles = a.instanceProfiles[opt('instance-profile-name')];
      if (!roles) fail('NoSuchEntity', 'Instance Profile cannot be found.', 'GetInstanceProfile');
      answer({ InstanceProfile: { InstanceProfileName: opt('instance-profile-name'), Roles: roles.map((r) => ({ RoleName: r })) } });
      break;
    }
    case 'iam create-instance-profile':
      a.instanceProfiles[opt('instance-profile-name')] = [];
      answer({});
      break;
    case 'iam add-role-to-instance-profile': {
      const roles = a.instanceProfiles[opt('instance-profile-name')];
      if (roles.length) fail('LimitExceeded', 'Cannot exceed quota for InstanceSessionsPerInstanceProfile: 1', 'AddRoleToInstanceProfile');
      roles.push(opt('role-name'));
      answer({});
      break;
    }
    case 'ec2 describe-vpcs':
      answer({ Vpcs: a.vpcs.filter((v) => v.isDefault).map((v) => ({ VpcId: v.id, IsDefault: true })) });
      break;
    case 'ec2 describe-subnets': {
      const vpc = filters()['vpc-id']?.[0];
      answer({ Subnets: a.subnets.filter((s) => s.vpc === vpc).map((s) => ({ SubnetId: s.id, AvailabilityZone: s.zone, DefaultForAz: true })) });
      break;
    }
    case 'ec2 describe-security-groups': {
      const f = filters();
      answer({ SecurityGroups: a.groups.filter((g) => g.name === f['group-name']?.[0] && g.vpc === f['vpc-id']?.[0]).map((g) => ({ GroupId: g.id, GroupName: g.name, IpPermissions: g.ingress, IpPermissionsEgress: g.egress })) });
      break;
    }
    case 'ec2 create-security-group': {
      const g = { id: id('sg'), name: opt('group-name'), vpc: opt('vpc-id'), ingress: [], egress: [{ IpProtocol: '-1', IpRanges: [{ CidrIp: '0.0.0.0/0' }] }] };
      a.groups.push(g);
      answer({ GroupId: g.id });
      break;
    }
    case 'ec2 revoke-security-group-ingress': {
      const g = a.groups.find((x) => x.id === opt('group-id'))!;
      JSON.parse(fileArg(opt('ip-permissions')));
      g.ingress = [];
      answer({ Return: true });
      break;
    }
    case 'ec2 authorize-security-group-egress': {
      const g = a.groups.find((x) => x.id === opt('group-id'))!;
      g.egress.push(...JSON.parse(fileArg(opt('ip-permissions'))));
      answer({ Return: true });
      break;
    }
    case 'ec2 describe-key-pairs': {
      const k = a.keys.find((x) => x.name === opt('key-names'));
      if (!k) fail('InvalidKeyPair.NotFound', `The key pair '${opt('key-names')}' does not exist`, 'DescribeKeyPairs');
      answer({ KeyPairs: [{ KeyName: k.name, KeyFingerprint: k.fingerprint, KeyType: 'ed25519' }] });
      break;
    }
    case 'ec2 import-key-pair': {
      const line = fileArg(opt('public-key-material')).trim();
      const blob = Buffer.from(line.split(/\s+/)[1], 'base64');
      a.keys.push({ name: opt('key-name'), fingerprint: crypto.createHash('sha256').update(blob).digest('base64') });
      answer({ KeyName: opt('key-name') });
      break;
    }
    case 'ssm get-parameter':
      answer({ Parameter: { Name: opt('name'), Value: state.image } });
      break;
    case 'ec2 describe-images':
      answer({ Images: [{ ImageId: opt('image-ids'), RootDeviceName: '/dev/sda1', Name: 'ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-20261215' }] });
      break;
    case 'ec2 describe-spot-price-history':
      answer({ SpotPriceHistory: state.spotHistory });
      break;
    case 'pricing get-products':
      answer({ PriceList: [JSON.stringify({ product: {}, terms: { OnDemand: { 'X.Y': { priceDimensions: { 'X.Y.Z': { unit: 'Hrs', pricePerUnit: { USD: state.onDemand } } } } } } })] });
      break;
    case 'ec2 describe-instances': {
      const f = filters();
      const ids = opts('instance-ids');
      const shown = a.instances.filter((i) => (ids.length ? ids.includes(i.id) : (!f['tag-key'] || i.tags.some((t) => f['tag-key'].includes(t.Key))) && (!f['instance-state-name'] || f['instance-state-name'].includes(i.state))));
      answer({
        Reservations: shown.map((i) => ({
          Instances: [{ InstanceId: i.id, InstanceType: 'c7i.4xlarge', State: { Name: i.state }, Placement: { AvailabilityZone: i.zone }, Tags: i.tags, LaunchTime: '2026-12-21T10:00:00Z', ...(i.lifecycle ? { InstanceLifecycle: i.lifecycle } : {}) }],
        })),
      });
      break;
    }
    case 'ec2 describe-spot-instance-requests': {
      const states = filters().state ?? [];
      answer({ SpotInstanceRequests: a.spotRequests.filter((r) => !states.length || states.includes(r.state)).map((r) => ({ SpotInstanceRequestId: r.id, State: r.state, InstanceId: r.instance || undefined, Tags: [{ Key: 'wst:host', Value: r.host }] })) });
      break;
    }
    case 'ec2 run-instances': {
      const request = JSON.parse(fileArg(opt('cli-input-json')));
      if (a.profileLag > 0) {
        a.profileLag--;
        fail('InvalidParameterValue', 'Value (wst-cloud-slot) for parameter iamInstanceProfile.name is invalid. Invalid IAM Instance Profile name', 'RunInstances');
      }
      const subnet = a.subnets.find((s) => s.id === request.SubnetId)!;
      const spot = !!request.InstanceMarketOptions;
      if (spot && (a.spotRefused.includes('*') || a.spotRefused.includes(subnet.zone))) fail('InsufficientInstanceCapacity', 'There is no Spot capacity available that matches your request.', 'RunInstances');
      const tags = request.TagSpecifications.find((t: any) => t.ResourceType === 'instance').Tags;
      const host = tags.find((t: any) => t.Key === 'wst:host').Value;
      const instance: FakeInstance = { id: id('i'), host, state: 'pending', lifecycle: spot ? 'spot' : '', zone: subnet.zone, request, tags };
      a.instances.push(instance);
      if (spot) a.spotRequests.push({ id: id('sir'), host, state: 'active', instance: instance.id });
      answer({ Instances: [{ InstanceId: instance.id, Placement: { AvailabilityZone: subnet.zone } }] });
      break;
    }
    case 'ec2 create-tags': {
      const i = a.instances.find((x) => x.id === opt('resources'))!;
      for (const t of opts('tags')) {
        const m = t.match(/^Key=([^,]+),Value=(.*)$/)!;
        i.tags = [...i.tags.filter((x) => x.Key !== m[1]), { Key: m[1], Value: m[2] }];
        if (m[1] === 'wst:host') i.host = m[2];
      }
      answer({});
      break;
    }
    case 'ec2 start-instances':
    case 'ec2 stop-instances': {
      const ids = opts('instance-ids');
      for (const i of a.instances) if (ids.includes(i.id)) i.state = command === 'start-instances' ? 'running' : 'stopped';
      answer({ [command === 'start-instances' ? 'StartingInstances' : 'StoppingInstances']: ids.map((x) => ({ InstanceId: x })) });
      break;
    }
    default:
      fail('InvalidAction', `The stand-in doesn't know ${key}.`);
  }
}

if (process.argv[1] && import.meta.filename && process.argv[1].endsWith('fake-aws.ts')) main();
