// The cloud slots' hosts on AWS (agentic plan Phase 12.3, D9.3; OQ-44). Four commands the owner runs in a
// normal console (or Claude runs for him):
//   wst cloudProvision [--hosts N]   makes what N hosts need (default 8), finding what exists by its tags
//   wst cloudStatus                  what there is, and what it costs a day
//   wst cloudSetup --host cloud-K    sets one host up over ssh (cloud/setup.sh), and pushes it the code
//   wst cloudStop [--host cloud-K]   stops the hosts (never terminates them: their disks are kept)
// Every AWS call goes through the profile wst-cloud, a separate account. The profiles owner.config
// keeps from every session (production's) and the default profile are refused by name, and wst-cloud itself is refused if
// it reaches the production account. WST_AWS, WST_SSH and WST_SSH_KEYGEN name stand-ins for the tests
// (a .mjs, .js or .ts runs with node), as WST_CLAUDE does for claude.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadGates, resolveGates, runsInCloud } from './gatedefs.ts';
import { cloudReposProblem } from './config.ts';
import { parseSlots, programFor, sshAliasArgs, sshProgram, withSessionManagerPlugin, ownerSentFile } from './hosts.ts';
import { listRepos } from './items.ts';
import { coDevLibraries, libraryOf } from './libraries.ts';
import { loadOwner } from './owner.ts';
import { requirePack } from './packs.ts';
import { flag, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { localStamp, now, stateDir, toolsDir, workVault } from './paths.ts';
import { asNumber, asString, readNote, readText, setNoteProperties, sleep, withLock, writeText } from './vault.ts';

export const CLOUD_PROFILE = 'wst-cloud';
export const REGION = 'us-west-2';
export const INSTANCE_TYPE = 'c7i.4xlarge';
/**
 * The sizes --type may name. c7i.2xlarge (8 vCPUs, 16 GB) is for trying a host while the account's
 * vCPU quota is still AWS's starting 8; a slot is meant to run on the default.
 */
export const INSTANCE_TYPES = [INSTANCE_TYPE, 'c7i.2xlarge'];
/** The size this command uses: INSTANCE_TYPE unless cloudProvision's --type names another. */
let instanceType = INSTANCE_TYPE;

function typeFrom(args: Args): void {
  const given = args.type === undefined ? INSTANCE_TYPE : flag(args, 'type');
  if (!INSTANCE_TYPES.includes(given)) throw new Refusal(`--type takes ${INSTANCE_TYPES.join(' or ')}, not ${given}.`);
  instanceType = given;
}
export const DISK_GB = 150;
/** gp3 in us-west-2, USD a GB-month (D9.4). */
export const GP3_PER_GB_MONTH = 0.08;
export const ROLE = 'wst-cloud-slot';
export const SECURITY_GROUP = 'wst-cloud-slots';
export const KEY_NAME = 'wst-cloud';
export const HOST_TAG = 'wst:host';
export const AMI_PARAMETER = '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id';
const SSM_POLICY = 'arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore';
/** The knottyyoga slot letter of each host, cloud-1 to cloud-8: after local a to d and the merge slot e. */
export const CLOUD_LETTERS = 'fghijklm';
export const MAX_HOSTS = CLOUD_LETTERS.length;
/** The prices D9.4 fetched on 12/21/2026, used only when the price list can't be read. */
const FALLBACK_SPOT = 0.31;
const FALLBACK_ON_DEMAND = 0.71;
const CAP_USD = 200;
const CAP_UNTIL = '2027-01-03';
const IDLE_MINUTES = 30;
const ROOT = '/home/ubuntu';
/** AWS's answers that mean "no spot room here": try the next zone, then on-demand. */
const NO_ROOM = new Set(['InsufficientInstanceCapacity', 'InsufficientCapacity', 'SpotMaxPriceTooLow', 'MaxSpotInstanceCountExceeded', 'capacity-not-available', 'Unsupported']);

// ---------------------------------------------------------------- running programs

interface Program { program: string; prefix: string[] }
export interface Ran { code: number; stdout: string; stderr: string }

function run(p: Program, args: string[], o: { input?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; show?: boolean | 'stderr' } = {}): Ran {
  const r = spawnSync(p.program, [...p.prefix, ...args], {
    encoding: 'utf8', input: o.input ?? '', timeout: o.timeoutMs ?? 180_000, env: withSessionManagerPlugin(o.env ?? process.env), windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    // A long set-up shows its progress as it goes; WST_CLOUD_QUIET (the tests) keeps it.
    // 'stderr': the progress is there, and stdout is read.
    stdio: o.show && process.env.WST_CLOUD_QUIET !== '1' ? ['pipe', o.show === 'stderr' ? 'pipe' : 'inherit', 'inherit'] : 'pipe',
  });
  return { code: r.status ?? (r.error ? 127 : -1), stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
}

/** Waits that the tests shorten (WST_CLOUD_POLL_MS). */
function pause(ms: number): void {
  const override = process.env.WST_CLOUD_POLL_MS;
  sleep(override !== undefined ? Number(override) : ms);
}

// ---------------------------------------------------------------- AWS, through wst-cloud only

/** Refuses every profile but wst-cloud, naming the production and default ones. */
export function assertCloudProfile(profile: string): void {
  if (loadOwner().never_touch?.aws_profiles.includes(profile)) throw new Refusal(`${profile} is one of the profiles owner.config says nothing may touch (\`never_touch.aws_profiles\`): the cloud slots never use it. They use ${CLOUD_PROFILE}, a separate account. Nothing was done.`);
  if (profile === 'default' || profile === '') throw new Refusal(`The default AWS profile is never used for the cloud slots, so nothing can land in whichever account it points at. They use ${CLOUD_PROFILE}. Nothing was done.`);
  if (profile !== CLOUD_PROFILE) throw new Refusal(`The cloud slots use the AWS profile ${CLOUD_PROFILE} only, not ${profile}. Nothing was done.`);
}

/** The profile a command was given (--profile), refused unless it is wst-cloud. */
function profileFrom(args: Args): void {
  const named = args.profile === undefined ? CLOUD_PROFILE : flag(args, 'profile');
  assertCloudProfile(named === 'true' ? '' : named);
}

/** The environment without keys or profiles of its own, so only --profile picks the account. */
function awsEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, AWS_PAGER: '' };
  for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_DEFAULT_PROFILE']) delete env[k];
  return env;
}

const awsProgram = (): Program => programFor('WST_AWS', 'aws');

/** An AWS CLI call in the wst-cloud account. */
export function aws(args: string[], region = REGION): Ran {
  return run(awsProgram(), [...args, '--profile', CLOUD_PROFILE, '--region', region, '--output', 'json'], { env: awsEnv() });
}

/** AWS's error code and message from the CLI's stderr ("An error occurred (Code) when calling ..."). */
export function awsError(r: Ran): { code: string; message: string } {
  const m = r.stderr.match(/An error occurred \(([^)]+)\)[^:]*:\s*(.*)/);
  if (m) return { code: m[1], message: m[2].trim() };
  const last = r.stderr.trim().split(/\r?\n/).filter(Boolean).pop();
  return { code: '', message: last || `exit ${r.code}` };
}

// AWS's JSON answers are loosely typed; the fields read are named where they're used.
type Json = any;

function awsJson(args: string[], what: string, region = REGION): Json {
  const r = aws(args, region);
  if (r.code !== 0) throw new Refusal(`${what}: ${awsError(r).message}`);
  return r.stdout.trim() ? JSON.parse(r.stdout) : {};
}

/** A JSON file for an AWS argument (file://), beside the kernel's state: quoting JSON on a Windows command line is a trap. */
function jsonArg(name: string, value: unknown): string {
  const file = path.join(stateDir(), 'cloud', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
  return `file://${file}`;
}

/**
 * The wst-cloud account's ID, after checking it isn't an account the owner keeps from here: the one call made with each
 * profile of `never_touch.aws_profiles` that exists on this machine is `sts get-caller-identity`, to compare. An
 * owner.config without that list says nothing about which profile is production, so then every other profile is compared.
 */
export function checkAccount(): string {
  const mine = aws(['sts', 'get-caller-identity']);
  if (mine.code !== 0) throw new Refusal(`aws sts get-caller-identity --profile ${CLOUD_PROFILE} failed: ${awsError(mine).message}. Set the profile up first: the agentic plan, Phase 12, "Your steps for the cloud slots", step 4 (\`aws configure --profile ${CLOUD_PROFILE}\` in a normal console).`);
  const account = String(JSON.parse(mine.stdout).Account ?? '');
  if (!/^\d{12}$/.test(account)) throw new Refusal(`aws sts get-caller-identity --profile ${CLOUD_PROFILE} gave no account ID.`);
  const listed = run(awsProgram(), ['configure', 'list-profiles'], { env: awsEnv() });
  const profiles = listed.code === 0 ? listed.stdout.split(/\r?\n/).map((l) => l.trim()) : [];
  const kept = loadOwner().never_touch?.aws_profiles ?? profiles.filter((p) => p && p !== CLOUD_PROFILE && p !== 'default');
  for (const other of kept.filter((p) => profiles.includes(p))) {
    const prod = run(awsProgram(), ['sts', 'get-caller-identity', '--profile', other, '--output', 'json'], { env: awsEnv() });
    if (prod.code === 0 && String(JSON.parse(prod.stdout).Account ?? '') === account) {
      throw new Refusal(`The profile ${CLOUD_PROFILE} reaches account ${account}, which is the production account (${other} reaches it too). Nothing was done. ${CLOUD_PROFILE} needs the separate account's keys: run \`aws configure --profile ${CLOUD_PROFILE}\` in a normal console with the wst-cloud user's access key.`);
    }
  }
  return account;
}

// ---------------------------------------------------------------- prices

export interface Prices { spotLow: number; spotHigh: number; onDemand: number; notes: string[] }

/** The newest spot price in each zone: the lowest and highest of those. Null for no history. */
export function parseSpot(history: { AvailabilityZone?: string; SpotPrice?: string; Timestamp?: string }[]): { low: number; high: number } | null {
  const newest = new Map<string, { at: string; price: number }>();
  for (const h of history) {
    const zone = h.AvailabilityZone ?? '';
    const price = Number(h.SpotPrice);
    if (!zone || !Number.isFinite(price)) continue;
    const seen = newest.get(zone);
    if (!seen || (h.Timestamp ?? '') > seen.at) newest.set(zone, { at: h.Timestamp ?? '', price });
  }
  const prices = [...newest.values()].map((v) => v.price);
  return prices.length ? { low: Math.min(...prices), high: Math.max(...prices) } : null;
}

/** The on-demand hourly price from `pricing get-products`' PriceList (each entry a JSON string). */
export function parseOnDemand(priceList: string[]): number | null {
  for (const entry of priceList) {
    const product = typeof entry === 'string' ? JSON.parse(entry) : entry;
    for (const term of Object.values(product?.terms?.OnDemand ?? {}) as Json[]) {
      for (const dim of Object.values(term?.priceDimensions ?? {}) as Json[]) {
        const usd = Number(dim?.pricePerUnit?.USD);
        if (Number.isFinite(usd) && usd > 0) return usd;
      }
    }
  }
  return null;
}

export function readPrices(): Prices {
  const notes: string[] = [];
  let spot: { low: number; high: number } | null = null;
  const history = aws(['ec2', 'describe-spot-price-history', '--instance-types', instanceType, '--product-descriptions', 'Linux/UNIX', '--start-time', now().toISOString()]);
  if (history.code === 0) spot = parseSpot(JSON.parse(history.stdout).SpotPriceHistory ?? []);
  if (!spot) {
    notes.push(`The spot price history couldn't be read (${history.code ? awsError(history).message : 'none given'}); using ${FALLBACK_SPOT} USD an hour, D9.4's figure of 12/21.`);
    spot = { low: FALLBACK_SPOT, high: FALLBACK_SPOT };
  }
  let onDemand: number | null = null;
  const filters = [['instanceType', instanceType], ['regionCode', REGION], ['operatingSystem', 'Linux'], ['tenancy', 'Shared'], ['preInstalledSw', 'NA'], ['capacitystatus', 'Used']]
    .map(([field, value]) => `Type=TERM_MATCH,Field=${field},Value=${value}`);
  const list = aws(['pricing', 'get-products', '--service-code', 'AmazonEC2', '--filters', ...filters, '--max-results', '10'], 'us-east-1');
  if (list.code === 0) onDemand = parseOnDemand(JSON.parse(list.stdout).PriceList ?? []);
  if (!onDemand) {
    notes.push(`The on-demand price couldn't be read (${list.code ? awsError(list).message : 'none given'}); using ${FALLBACK_ON_DEMAND} USD an hour, D9.4's figure of 12/21.`);
    onDemand = FALLBACK_ON_DEMAND;
  }
  return { spotLow: spot.low, spotHigh: spot.high, onDemand, notes };
}

export const diskPerMonth = (): number => Math.round(DISK_GB * GP3_PER_GB_MONTH * 100) / 100;

/** What the hosts cost a day if they all ran all day: the instances at their prices, and the disks, which cost whether they run or not. */
export function perDay(pricesPerHour: number[]): { instances: number; disks: number; total: number } {
  const instances = pricesPerHour.reduce((a, p) => a + p * 24, 0);
  const disks = (pricesPerHour.length * diskPerMonth() * 12) / 365;
  return { instances, disks, total: instances + disks };
}

const usd = (n: number, places = 2): string => n.toFixed(places);

function priceLines(prices: Prices, hosts: { price: number }[]): string[] {
  const day = perDay(hosts.map((h) => h.price));
  return [
    ...prices.notes,
    `Expected price of a ${instanceType} in ${REGION}: spot ${usd(prices.spotLow, 4)} to ${usd(prices.spotHigh, 4)} USD an hour across the zones (the host notes take the highest), on-demand ${usd(prices.onDemand, 4)}.`,
    `For ${hosts.length} host${hosts.length === 1 ? '' : 's'} running all day: ${usd(day.instances)} USD a day for the instances, plus ${usd(day.disks)} for the ${hosts.length} x ${DISK_GB} GB disks (kept while stopped): ${usd(day.total)} USD a day.`,
    `The cap is ${CAP_USD} USD to ${CAP_UNTIL}; each host powers itself off after ${IDLE_MINUTES} idle minutes, so a day costs less than that.`,
  ];
}

// ---------------------------------------------------------------- the account's pieces

function defaultNetwork(): { vpc: string; subnets: { id: string; zone: string }[] } {
  const vpcs = awsJson(['ec2', 'describe-vpcs', '--filters', 'Name=is-default,Values=true'], 'Finding the default VPC').Vpcs ?? [];
  if (!vpcs.length) throw new Refusal(`The wst-cloud account has no default VPC in ${REGION}. In the AWS console (browser): VPC, Your VPCs, Actions, Create default VPC; then run this again.`);
  const vpc = String(vpcs[0].VpcId);
  const subnets = (awsJson(['ec2', 'describe-subnets', '--filters', `Name=vpc-id,Values=${vpc}`, 'Name=default-for-az,Values=true'], 'Finding the default subnets').Subnets ?? [])
    .map((s: Json) => ({ id: String(s.SubnetId), zone: String(s.AvailabilityZone) }))
    .sort((a: { zone: string }, b: { zone: string }) => a.zone.localeCompare(b.zone));
  if (!subnets.length) throw new Refusal(`The default VPC ${vpc} has no default subnets.`);
  return { vpc, subnets };
}

const TRUST = { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'ec2.amazonaws.com' }, Action: 'sts:AssumeRole' }] };

/** The instance role and its profile. True when the profile is new (EC2 takes a few seconds to see it). */
function ensureRole(out: string[]): boolean {
  const role = aws(['iam', 'get-role', '--role-name', ROLE]);
  if (role.code !== 0) {
    if (awsError(role).code !== 'NoSuchEntity') throw new Refusal(`Reading the role ${ROLE}: ${awsError(role).message}`);
    awsJson(['iam', 'create-role', '--role-name', ROLE, '--assume-role-policy-document', jsonArg('trust.json', TRUST), '--description', 'wst cloud slots: Systems Manager only', '--tags', 'Key=wst:cloud,Value=slots'], `Creating the role ${ROLE}`);
    out.push(`Role ${ROLE}: created.`);
  } else out.push(`Role ${ROLE}: there.`);
  // Attaching a policy that is already attached changes nothing, so it's always asked.
  awsJson(['iam', 'attach-role-policy', '--role-name', ROLE, '--policy-arn', SSM_POLICY], `Attaching AmazonSSMManagedInstanceCore to ${ROLE}`);
  let fresh = false;
  const profile = aws(['iam', 'get-instance-profile', '--instance-profile-name', ROLE]);
  let roles: string[] = [];
  if (profile.code !== 0) {
    if (awsError(profile).code !== 'NoSuchEntity') throw new Refusal(`Reading the instance profile ${ROLE}: ${awsError(profile).message}`);
    awsJson(['iam', 'create-instance-profile', '--instance-profile-name', ROLE], `Creating the instance profile ${ROLE}`);
    fresh = true;
    out.push(`Instance profile ${ROLE}: created.`);
  } else {
    roles = (JSON.parse(profile.stdout).InstanceProfile?.Roles ?? []).map((r: Json) => String(r.RoleName));
    out.push(`Instance profile ${ROLE}: there.`);
  }
  if (!roles.includes(ROLE)) {
    awsJson(['iam', 'add-role-to-instance-profile', '--instance-profile-name', ROLE, '--role-name', ROLE], `Adding ${ROLE} to its instance profile`);
    fresh = true;
  }
  return fresh;
}

/** The security group: no inbound rules at all, everything outbound (Systems Manager needs only that). */
function ensureSecurityGroup(vpc: string, out: string[]): string {
  const found = awsJson(['ec2', 'describe-security-groups', '--filters', `Name=group-name,Values=${SECURITY_GROUP}`, `Name=vpc-id,Values=${vpc}`], `Finding the security group ${SECURITY_GROUP}`).SecurityGroups ?? [];
  let group: Json = found[0];
  if (!group) {
    const made = awsJson(['ec2', 'create-security-group', '--group-name', SECURITY_GROUP, '--description', 'wst cloud slots: no inbound, all outbound', '--vpc-id', vpc,
      '--tag-specifications', `ResourceType=security-group,Tags=[{Key=wst:cloud,Value=slots}]`], `Creating the security group ${SECURITY_GROUP}`);
    out.push(`Security group ${SECURITY_GROUP}: created (${made.GroupId}).`);
    group = { GroupId: made.GroupId, IpPermissions: [], IpPermissionsEgress: [{ IpProtocol: '-1', IpRanges: [{ CidrIp: '0.0.0.0/0' }] }] };
  } else out.push(`Security group ${SECURITY_GROUP}: there (${group.GroupId}).`);
  const id = String(group.GroupId);
  if ((group.IpPermissions ?? []).length) {
    awsJson(['ec2', 'revoke-security-group-ingress', '--group-id', id, '--ip-permissions', jsonArg('ingress.json', group.IpPermissions)], `Removing the inbound rules of ${SECURITY_GROUP}`);
    out.push(`Security group ${SECURITY_GROUP}: had ${group.IpPermissions.length} inbound rule(s); removed. The slots take no inbound connections.`);
  }
  const allOut = (group.IpPermissionsEgress ?? []).some((p: Json) => p.IpProtocol === '-1' && (p.IpRanges ?? []).some((r: Json) => r.CidrIp === '0.0.0.0/0'));
  if (!allOut) {
    awsJson(['ec2', 'authorize-security-group-egress', '--group-id', id, '--ip-permissions', jsonArg('egress.json', [{ IpProtocol: '-1', IpRanges: [{ CidrIp: '0.0.0.0/0' }] }])], `Allowing all outbound from ${SECURITY_GROUP}`);
    out.push(`Security group ${SECURITY_GROUP}: all outbound allowed.`);
  }
  return id;
}

export const sshDir = (): string => process.env.WST_SSH_DIR || path.join(os.homedir(), '.ssh');
export const keyFile = (): string => path.join(sshDir(), KEY_NAME);

/** AWS's fingerprint of an imported ed25519 key: the SHA-256 of the key's blob, in base64 (without the = padding, which AWS adds). */
export function publicKeyFingerprint(publicLine: string): string {
  const blob = Buffer.from(publicLine.trim().split(/\s+/)[1] ?? '', 'base64');
  return crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

/** The key pair: made here once (never printed), its public half imported as wst-cloud. */
function ensureKey(out: string[]): void {
  const file = keyFile();
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const made = run(programFor('WST_SSH_KEYGEN', 'ssh-keygen'), ['-q', '-t', 'ed25519', '-N', '', '-C', KEY_NAME, '-f', file]);
    if (made.code !== 0 || !fs.existsSync(`${file}.pub`)) throw new Refusal(`ssh-keygen couldn't make ${file}: ${made.stderr.trim().split(/\r?\n/).pop() ?? ''}`);
    out.push(`SSH key: made ${file} (ed25519; it stays on this machine).`);
  } else out.push(`SSH key: ${file} is there.`);
  if (!fs.existsSync(`${file}.pub`)) throw new Refusal(`${file} has no ${KEY_NAME}.pub beside it; move ${file} aside and run this again to make a new pair.`);
  const publicLine = readText(`${file}.pub`);
  const found = aws(['ec2', 'describe-key-pairs', '--key-names', KEY_NAME]);
  if (found.code !== 0) {
    if (awsError(found).code !== 'InvalidKeyPair.NotFound') throw new Refusal(`Reading the key pair ${KEY_NAME}: ${awsError(found).message}`);
    awsJson(['ec2', 'import-key-pair', '--key-name', KEY_NAME, '--public-key-material', `fileb://${file}.pub`, '--tag-specifications', 'ResourceType=key-pair,Tags=[{Key=wst:cloud,Value=slots}]'], `Importing the key pair ${KEY_NAME}`);
    out.push(`Key pair ${KEY_NAME}: imported.`);
    return;
  }
  const theirs = String(JSON.parse(found.stdout).KeyPairs?.[0]?.KeyFingerprint ?? '').replace(/=+$/, '');
  if (theirs && theirs !== publicKeyFingerprint(publicLine)) {
    throw new Refusal(`The key pair ${KEY_NAME} in AWS isn't the one in ${file}.pub, so the hosts would refuse this machine's key. If no host was made with it yet, delete the key pair ${KEY_NAME} in the EC2 console (browser) and run this again; otherwise put the matching ${file} back.`);
  }
  out.push(`Key pair ${KEY_NAME}: there, and it matches ${file}.pub.`);
}

function newestImage(): { id: string; rootDevice: string; name: string } {
  const id = String(awsJson(['ssm', 'get-parameter', '--name', AMI_PARAMETER], 'Reading the newest Ubuntu 24.04 image').Parameter?.Value ?? '');
  if (!/^ami-/.test(id)) throw new Refusal(`${AMI_PARAMETER} gave no image ID.`);
  const image = awsJson(['ec2', 'describe-images', '--image-ids', id], `Reading the image ${id}`).Images?.[0] ?? {};
  return { id, rootDevice: String(image.RootDeviceName ?? '/dev/sda1'), name: String(image.Name ?? id) };
}

// ---------------------------------------------------------------- instances

export interface CloudInstance { id: string; host: string; state: string; market: 'spot' | 'on-demand'; zone: string; type: string; launched: string }

const tagOf = (tags: Json[] | undefined, key: string): string => String((tags ?? []).find((t: Json) => t.Key === key)?.Value ?? '');

/** The instances tagged wst:host that aren't terminated, by host name. */
export function hostInstances(): CloudInstance[] {
  const answer = awsJson(['ec2', 'describe-instances', '--filters', `Name=tag-key,Values=${HOST_TAG}`, 'Name=instance-state-name,Values=pending,running,stopping,stopped'], 'Finding the hosts');
  const found: CloudInstance[] = [];
  for (const reservation of answer.Reservations ?? []) {
    for (const i of reservation.Instances ?? []) {
      found.push({
        id: String(i.InstanceId), host: tagOf(i.Tags, HOST_TAG), state: String(i.State?.Name ?? ''), market: i.InstanceLifecycle === 'spot' ? 'spot' : 'on-demand',
        zone: String(i.Placement?.AvailabilityZone ?? ''), type: String(i.InstanceType ?? ''), launched: String(i.LaunchTime ?? ''),
      });
    }
  }
  return found.sort((a, b) => hostNumber(a.host) - hostNumber(b.host));
}

/** Open or active spot requests made for a host, with the instance each has (if any). */
function hostSpotRequests(): { id: string; host: string; state: string; instance: string }[] {
  const answer = awsJson(['ec2', 'describe-spot-instance-requests', '--filters', `Name=tag-key,Values=${HOST_TAG}`, 'Name=state,Values=open,active,disabled'], 'Finding the spot requests');
  return (answer.SpotInstanceRequests ?? []).map((r: Json) => ({ id: String(r.SpotInstanceRequestId), host: tagOf(r.Tags, HOST_TAG), state: String(r.State ?? ''), instance: String(r.InstanceId ?? '') }));
}

export const hostName = (n: number): string => `cloud-${n}`;
export const hostAlias = (n: number): string => `wst-cloud-${n}`;
export const hostNumber = (name: string): number => Number(name.match(/^cloud-(\d+)$/)?.[1] ?? 0);

function hostTags(n: number): { Key: string; Value: string }[] {
  return [{ Key: HOST_TAG, Value: hostName(n) }, { Key: 'Name', Value: hostAlias(n) }];
}

/** The run-instances request for one host (passed whole with --cli-input-json). */
export function launchRequest(n: number, o: { image: string; rootDevice: string; subnet: string; group: string; spot: boolean }): Record<string, unknown> {
  const tags = hostTags(n);
  return {
    ImageId: o.image, InstanceType: instanceType, MinCount: 1, MaxCount: 1, KeyName: KEY_NAME,
    SubnetId: o.subnet, SecurityGroupIds: [o.group], IamInstanceProfile: { Name: ROLE },
    // The root disk outlives every stop (a spot interruption included, as its behaviour is "stop"); it
    // goes only when the instance is terminated, so a host the owner deletes leaves no disk to pay for.
    BlockDeviceMappings: [{ DeviceName: o.rootDevice, Ebs: { VolumeSize: DISK_GB, VolumeType: 'gp3', DeleteOnTermination: true } }],
    InstanceInitiatedShutdownBehavior: 'stop',
    MetadataOptions: { HttpTokens: 'required', HttpEndpoint: 'enabled' },
    ...(o.spot ? { InstanceMarketOptions: { MarketType: 'spot', SpotOptions: { SpotInstanceType: 'persistent', InstanceInterruptionBehavior: 'stop' } } } : {}),
    TagSpecifications: [
      { ResourceType: 'instance', Tags: tags },
      { ResourceType: 'volume', Tags: tags },
      ...(o.spot ? [{ ResourceType: 'spot-instances-request', Tags: tags }] : []),
    ],
  };
}

/** Starts one host: spot in each zone in turn (starting at the host's own, to spread them), then on-demand. */
function launch(n: number, ctx: { image: string; rootDevice: string; group: string; subnets: { id: string; zone: string }[] }, out: string[]): { id: string; market: 'spot' | 'on-demand'; zone: string } {
  const order = ctx.subnets.map((_, i) => ctx.subnets[(n - 1 + i) % ctx.subnets.length]);
  const refused: string[] = [];
  for (const spot of [true, false]) {
    for (const subnet of order) {
      for (let attempt = 0; ; attempt++) {
        const r = aws(['ec2', 'run-instances', '--cli-input-json', jsonArg(`run-${hostName(n)}.json`, launchRequest(n, { ...ctx, subnet: subnet.id, spot }))]);
        if (r.code === 0) {
          const i = JSON.parse(r.stdout).Instances?.[0] ?? {};
          const market = spot ? 'spot' : 'on-demand';
          if (!spot) out.push(`${hostName(n)}: spot capacity was refused in every zone (${[...new Set(refused)].join(', ')}), so it runs on-demand instead, at about three times the price.`);
          return { id: String(i.InstanceId), market, zone: String(i.Placement?.AvailabilityZone ?? subnet.zone) };
        }
        const e = awsError(r);
        // A new instance profile takes a few seconds to reach EC2.
        if (/iamInstanceProfile|Invalid IAM Instance Profile/i.test(e.message) && attempt < 8) {
          pause(10_000);
          continue;
        }
        if (NO_ROOM.has(e.code)) {
          refused.push(e.code);
          break;
        }
        throw new Refusal(`Starting ${hostName(n)} in ${subnet.zone}: ${e.message}`);
      }
    }
  }
  throw new Refusal(`${hostName(n)}: neither spot nor on-demand had room in any zone (${[...new Set(refused)].join(', ')}). Try again later, or ask for a higher quota (Phase 12, "Your steps", step 3).`);
}

// ---------------------------------------------------------------- ~/.ssh/config

export const SSH_BEGIN = '# BEGIN wst-cloud';
export const SSH_END = '# END wst-cloud';

export const sshPath = (file: string): string => {
  const slashed = file.replaceAll('\\', '/');
  return slashed.includes(' ') ? `"${slashed}"` : slashed;
};

/** The marked block: one Host per cloud host, reached through Systems Manager (no inbound port). */
export function sshConfigBlock(hosts: { n: number; instance: string }[], identity = keyFile()): string[] {
  const lines = [SSH_BEGIN, '# Written by `wst cloudProvision`, which replaces only the lines from BEGIN to END.'];
  for (const h of [...hosts].sort((a, b) => a.n - b.n)) {
    lines.push(
      `Host ${hostAlias(h.n)}`,
      `  HostName ${h.instance}`,
      '  User ubuntu',
      `  IdentityFile ${sshPath(identity)}`,
      '  IdentitiesOnly yes',
      `  ProxyCommand aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p --profile ${CLOUD_PROFILE} --region ${REGION}`,
      '  StrictHostKeyChecking accept-new',
      '  ServerAliveInterval 15',
    );
  }
  lines.push(SSH_END);
  return lines;
}

/** The config with the marked block replaced (or added at the end), every other line as it was. The block's own first and last lines are its marks. */
export function replaceMarkedBlock(text: string, block: string[]): string {
  const [first, last] = [block[0], block[block.length - 1]];
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.length ? text.split(/\r?\n/) : [];
  const start = lines.findIndex((l) => l.trim() === first);
  const end = start >= 0 ? lines.findIndex((l, i) => i > start && l.trim() === last) : -1;
  if (start >= 0 && end < 0) throw new Refusal(`${path.join(sshDir(), 'config')} has "${first}" but no "${last}" after it; put the END line back (or take the block out) and run this again.`);
  if (start >= 0) {
    lines.splice(start, end - start + 1, ...block);
    return lines.join(nl);
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return [...lines, ...(lines.length ? [''] : []), ...block, ''].join(nl);
}

function writeSshConfig(hosts: { n: number; instance: string }[], out: string[]): void {
  const file = path.join(sshDir(), 'config');
  const before = fs.existsSync(file) ? readText(file) : '';
  const after = replaceMarkedBlock(before, sshConfigBlock(hosts));
  if (after !== before) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, after);
    out.push(`${file}: the wst-cloud block now names ${hosts.length} host${hosts.length === 1 ? '' : 's'}.`);
  } else out.push(`${file}: the wst-cloud block is up to date.`);
}

// ---------------------------------------------------------------- the host notes

export const hostsFolder = (): string => path.join(workVault(), 'Hosts');
export const hostNotePath = (name: string): string => path.join(hostsFolder(), `${name}.md`);

/** `knottyyoga=f` (or `knottyyoga=f g, other=h`, or a list of those) -> repo -> letters: the kernel's own reading (hosts.ts). */
export { parseSlots };

/** The repos a new host gets a slot for: owner.config's, and the libraries they build on. */
function cloudRepos(): string[] {
  const { cloud_repos: named, file } = loadOwner();
  if (!named.length) throw new Refusal(`${file}: \`cloud_repos\` is missing, so there's no repo to give a cloud host a slot for.`);
  const problem = cloudReposProblem();
  if (problem) throw new Refusal(`${file}: ${problem}.`);
  return [...new Set([...named, ...named.map((r) => libraryOf(r)?.name ?? '').filter(Boolean)])];
}

export function hostNoteText(n: number, h: { instance: string; market: string; price: number }): string {
  return [
    '---',
    'fileClass: Host',
    `ssh: ${hostAlias(n)}`,
    `instance: ${h.instance}`,
    `region: ${REGION}`,
    `root: ${ROOT}`,
    `slots: ${cloudRepos().map((r) => `${r}=${CLOUD_LETTERS[n - 1]}`).join(', ')}`,
    `market: ${h.market}`,
    `price_per_hour: ${h.price}`,
    `disk_per_month: ${diskPerMonth()}`,
    `cap_usd: ${CAP_USD}`,
    `cap_until: ${CAP_UNTIL}`,
    'use: when-local-full',
    'auto_start: true',
    `idle_stop_minutes: ${IDLE_MINUTES}`,
    'set_up:',
    '---',
    `# ${hostName(n)}`,
    '',
    `A cloud slot host on AWS (agentic plan, Phase 12.3): a ${instanceType} ${h.market === 'spot' ? 'spot instance (persistent; it stops, not terminates, when AWS takes the room back)' : 'on-demand instance'} in ${REGION} with a ${DISK_GB} GB disk that is kept while it's stopped. It holds ${loadOwner().cloud_repos.join(' and ')}'s slot \`${CLOUD_LETTERS[n - 1]}\`.`,
    '',
    `- \`wst cloudProvision\` wrote this note; running it again updates only \`instance\`, \`market\` and \`price_per_hour\` when the instance changed. The other properties are yours to change (\`use\`, \`auto_start\`, the cap), and the kernel keeps its own here.`,
    `- \`wst cloudSetup --host ${hostName(n)}\` (a normal console) sets the machine up and fills in \`set_up\`.`,
    `- The cap (\`cap_usd\` to \`cap_until\`) is shared: the kernel adds up every host's spending.`,
    '',
  ].join('\n');
}

function writeHostNote(n: number, h: { instance: string; market: string; price: number }, out: string[]): void {
  const file = hostNotePath(hostName(n));
  withLock(() => {
    if (!fs.existsSync(file)) {
      writeText(file, hostNoteText(n, h));
      out.push(`Hosts\\${hostName(n)}.md: written (slot ${CLOUD_LETTERS[n - 1]}, for ${cloudRepos().join(' and ')}).`);
      return;
    }
    const note = readNote(file);
    if (asString(note.props.instance) === h.instance) {
      out.push(`Hosts\\${hostName(n)}.md: up to date.`);
      return;
    }
    setNoteProperties(file, { instance: h.instance, market: h.market, price_per_hour: h.price, set_up: '' });
    out.push(`Hosts\\${hostName(n)}.md: now names ${h.instance} (it needs \`wst cloudSetup --host ${hostName(n)}\` again).`);
  });
}

// ---------------------------------------------------------------- the commands

function hostCount(args: Args): number {
  const given = args.hosts === undefined ? String(MAX_HOSTS) : flag(args, 'hosts');
  const n = Number(given);
  if (!Number.isInteger(n) || n < 1 || n > MAX_HOSTS) throw new Refusal(`--hosts takes 1 to ${MAX_HOSTS} (the letters ${CLOUD_LETTERS.split('').join(', ')}), not ${given}.`);
  return n;
}

/** wst cloudProvision --hosts N: what N hosts need, made only where missing. */
export function cloudProvision(args: Args): string[] {
  profileFrom(args);
  typeFrom(args);
  const count = hostCount(args);
  // Asked first: the notes need them, and by then a host that costs money would be running.
  cloudRepos();
  const account = checkAccount();
  const out: string[] = [`Account ${account} (profile ${CLOUD_PROFILE}, ${REGION}), not the production one.`];
  const freshProfile = ensureRole(out);
  const network = defaultNetwork();
  const group = ensureSecurityGroup(network.vpc, out);
  ensureKey(out);
  const prices = readPrices();
  const existing = hostInstances();
  const requests = hostSpotRequests();
  let image: { id: string; rootDevice: string; name: string } | null = null;
  if (freshProfile) pause(10_000);

  const hosts: { n: number; instance: string; price: number }[] = [];
  const failed: string[] = [];
  for (let n = 1; n <= count; n++) {
    const name = hostName(n);
    const there = existing.filter((i) => i.host === name);
    if (there.length > 1) out.push(`${name}: ${there.length} instances carry its tag (${there.map((i) => i.id).join(', ')}); the first is used. Terminate the others in the EC2 console.`);
    let instance = there[0];
    if (!instance) {
      // A persistent spot request relaunches an instance itself, without the tags: it's this host's.
      const request = requests.find((r) => r.host === name && r.instance);
      if (request) {
        awsJson(['ec2', 'create-tags', '--resources', request.instance, '--tags', ...hostTags(n).map((t) => `Key=${t.Key},Value=${t.Value}`)], `Tagging ${request.instance}`);
        instance = { id: request.instance, host: name, state: 'relaunched', market: 'spot', zone: '', type: instanceType, launched: '' };
        out.push(`${name}: its spot request ${request.id} had relaunched ${request.instance}; tagged it.`);
      } else if (requests.some((r) => r.host === name && r.state === 'open')) {
        out.push(`${name}: its spot request is open, waiting for room; nothing new was started.`);
        continue;
      }
    }
    if (instance) {
      const price = instance.market === 'spot' ? prices.spotHigh : prices.onDemand;
      out.push(`${name}: ${instance.id} is there (${instance.state}, ${instance.market}${instance.zone ? `, ${instance.zone}` : ''}).`);
      writeHostNote(n, { instance: instance.id, market: instance.market, price }, out);
      hosts.push({ n, instance: instance.id, price });
      continue;
    }
    image ??= newestImage();
    let made: { id: string; market: 'spot' | 'on-demand'; zone: string };
    try {
      made = launch(n, { image: image.id, rootDevice: image.rootDevice, group, subnets: network.subnets }, out);
    } catch (e) {
      // One host that can't start doesn't stop the others; the run ends refused, naming it.
      failed.push(`${name}: not started. ${(e as Error).message}`);
      continue;
    }
    const price = made.market === 'spot' ? prices.spotHigh : prices.onDemand;
    out.push(`${name}: started ${made.id} (${made.market}, ${made.zone}, ${image.name}).`);
    writeHostNote(n, { instance: made.id, market: made.market, price }, out);
    hosts.push({ n, instance: made.id, price });
  }
  const beyond = existing.filter((i) => hostNumber(i.host) > count);
  if (beyond.length) out.push(`Also there, beyond --hosts ${count}, left alone: ${beyond.map((i) => `${i.host} ${i.id}`).join(', ')}.`);
  writeSshConfig([...hosts, ...beyond.map((i) => ({ n: hostNumber(i.host), instance: i.id, price: 0 }))], out);
  out.push(...priceLines(prices, hosts));
  if (failed.length) throw new Refusal([...out, ...failed, 'Run `wst cloudProvision` again to start the ones missing; what is there is kept.'].join('\n'));
  out.push(`Next, for each host: \`wst cloudSetup --host cloud-K\` in a normal console (about 30 to 60 minutes each the first time).`);
  return out;
}

/** wst cloudStatus: the hosts AWS has, their notes, and what they'd cost a day. */
export function cloudStatus(args: Args): string[] {
  profileFrom(args);
  const account = checkAccount();
  const out: string[] = [`Account ${account} (profile ${CLOUD_PROFILE}, ${REGION}).`];
  const instances = hostInstances();
  if (!instances.length) out.push('No hosts. `wst cloudProvision` makes them.');
  for (const i of instances) {
    const file = hostNotePath(i.host);
    const note = fs.existsSync(file) ? readNote(file) : null;
    const notes = !note ? 'no host note' : asString(note.props.instance) !== i.id ? `its note names ${asString(note.props.instance) || 'no instance'}` : asString(note.props.set_up) ? `set up ${asString(note.props.set_up)}` : 'not set up yet';
    const spent = note && note.props.spent_usd !== undefined && note.props.spent_usd !== null && note.props.spent_usd !== '' ? `, spent ${usd(asNumber(note.props.spent_usd))} USD` : '';
    out.push(`${i.host}: ${i.id} ${i.state}, ${i.market}, ${i.zone}; ${notes}${spent}.`);
  }
  for (const r of hostSpotRequests()) if (r.state === 'open') out.push(`${r.host}: spot request ${r.id} is open (waiting for room).`);
  const config = path.join(sshDir(), 'config');
  out.push(fs.existsSync(config) && readText(config).includes(SSH_BEGIN) ? `${config}: has the wst-cloud block.` : `${config}: no wst-cloud block; \`wst cloudProvision\` writes it.`);
  if (instances.length) {
    const prices = readPrices();
    const running = instances.filter((i) => i.state === 'running' || i.state === 'pending');
    out.push(`${running.length} of ${instances.length} running now.`);
    out.push(...priceLines(prices, instances.map((i) => ({ price: i.market === 'spot' ? prices.spotHigh : prices.onDemand }))));
  }
  return out;
}

/** wst cloudStop [--host cloud-K]: stops the running hosts. Their disks are kept; nothing is terminated. */
export function cloudStop(args: Args): string[] {
  profileFrom(args);
  const only = flag(args, 'host');
  if (only && !hostNumber(only)) throw new Refusal(`--host takes a host's name, cloud-1 to cloud-${MAX_HOSTS}, not ${only}.`);
  const account = checkAccount();
  const out: string[] = [`Account ${account} (profile ${CLOUD_PROFILE}, ${REGION}).`];
  const instances = hostInstances().filter((i) => !only || i.host === only);
  const running = instances.filter((i) => i.state === 'running' || i.state === 'pending');
  for (const i of instances.filter((x) => !running.includes(x))) out.push(`${i.host}: ${i.id} is already ${i.state}.`);
  if (running.length) {
    awsJson(['ec2', 'stop-instances', '--instance-ids', ...running.map((i) => i.id)], 'Stopping the hosts');
    for (const i of running) out.push(`${i.host}: stopping ${i.id}. Its disk is kept; the kernel or \`wst cloudSetup\` starts it again.`);
  } else if (!instances.length) out.push(only ? `${only}: no instance.` : 'No hosts.');
  return out;
}

// ---------------------------------------------------------------- set-up over ssh

export const shq = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** One command on the host over ssh, with the kernel's ssh options (hosts.ts; WST_SSH stands in for ssh in the tests). */
export function sshRun(alias: string, command: string, o: { input?: string; timeoutMs?: number; show?: boolean | 'stderr' } = {}): Ran {
  return run(sshProgram(), [...sshAliasArgs(alias), command], { input: o.input, timeoutMs: o.timeoutMs ?? 120_000, show: o.show });
}

/** The ssh git runs for a push: the stand-in in the tests; Windows' own OpenSSH here (Git's bundled ssh would do too, but this is the one the kernel uses). */
function gitSshEnv(): NodeJS.ProcessEnv {
  const p = programFor('WST_SSH', 'ssh');
  const windowsSsh = 'C:/Windows/System32/OpenSSH/ssh.exe';
  const parts = process.env.WST_SSH ? [p.program, ...p.prefix] : [process.platform === 'win32' && fs.existsSync(windowsSsh) ? windowsSsh : 'ssh'];
  return {
    ...withSessionManagerPlugin(),
    GIT_SSH_COMMAND: `${parts.map((a) => `"${a.replaceAll('\\', '/')}"`).join(' ')} -o BatchMode=yes -o ServerAliveInterval=15`,
    GIT_SSH_VARIANT: 'ssh',
  };
}

function instanceState(instance: string): string {
  const answer = awsJson(['ec2', 'describe-instances', '--instance-ids', instance], `Reading ${instance}`);
  return String(answer.Reservations?.[0]?.Instances?.[0]?.State?.Name ?? 'gone');
}

/** Makes sure the host answers over ssh, starting its instance when it's stopped. */
function ensureAnswering(alias: string, instance: string, out: string[]): void {
  if (sshRun(alias, 'true', { timeoutMs: 120_000 }).code === 0) return;
  let state = instanceState(instance);
  for (let i = 0; i < 40 && (state === 'stopping' || state === 'pending'); i++) {
    pause(15_000);
    state = instanceState(instance);
  }
  if (state === 'stopped') {
    awsJson(['ec2', 'start-instances', '--instance-ids', instance], `Starting ${instance}`);
    out.push(`${alias}: ${instance} was stopped; started it.`);
  } else if (state !== 'running') throw new Refusal(`${alias}: ${instance} is ${state}, not a host that can be set up. \`wst cloudProvision\` makes a new one.`);
  // The instance boots, then the Systems Manager agent registers: a few minutes.
  for (let i = 0; i < 40; i++) {
    pause(15_000);
    if (sshRun(alias, 'true', { timeoutMs: 120_000 }).code === 0) return;
  }
  throw new Refusal(`${alias} doesn't answer over ssh after 10 minutes. Check, in a normal console: \`ssh ${alias} true\`; the Session Manager plugin must be installed (Phase 12, "Your steps", step 5).`);
}

export const setupScriptPath = (): string => path.join(toolsDir(), 'cloud', 'setup.sh');

/** A repo's clone on the host: a slot's under wt/<short>/<letter>, a library's under repos/<name>. */
export const slotClone = (short: string, letter: string): string => `wt/${short}/${letter}`;
export const libraryClone = (name: string): string => `repos/${name}`;
/** These repos' own gates that only have a bat script, which no host can run: "cf-linux has only a bat script in communityfinder.md". */
function gatesNotForCloud(repos: Set<string>): string[] {
  try {
    const catalog = loadGates();
    return listRepos().filter((r) => repos.has(r.name) && r.gates)
      .flatMap((r) => resolveGates(catalog, r.gates.split(',').map((g) => g.trim()).filter(Boolean)))
      .map((g) => catalog.gates.get(g)!).filter((g) => !runsInCloud(g)).map((g) => `${g.name} has only a bat script in ${g.repo}.md`);
  } catch {
    return [];   // `wst check repos` says what's wrong with a note
  }
}

/** What setup.sh is told of owner.config's test database, so that a machine has the network and Postgres its gates are run with; nothing without one. */
export function databaseArgs(): string[] {
  const d = loadOwner().test_database;
  return d ? ['--network', shq(d.network), '--postgres', shq(d.container), '--postgres-host', shq(d.host), '--postgres-image', shq(d.image)] : [];
}

/** wst cloudSetup --host cloud-K: sets the machine up (cloud/setup.sh), pushes it the code, warms it. */
export function cloudSetup(args: Args): string[] {
  profileFrom(args);
  const name = flag(args, 'host');
  const n = hostNumber(name);
  if (!n && name && fs.existsSync(hostNotePath(name)) && asString(readNote(hostNotePath(name)).props.kind) === 'home') throw new Refusal(`${name} is a machine at home: \`wst hostSetup --host ${name}\` sets it up.`);
  if (!n || n > MAX_HOSTS) throw new Refusal(`wst cloudSetup takes --host cloud-1 to cloud-${MAX_HOSTS}, not ${name || 'nothing'}.`);
  const file = hostNotePath(name);
  if (!fs.existsSync(file)) throw new Refusal(`No host note ${file}: run \`wst cloudProvision\` first.`);
  const note = readNote(file);
  const alias = asString(note.props.ssh) || hostAlias(n);
  const instance = asString(note.props.instance);
  const root = (asString(note.props.root) || ROOT).replace(/\/+$/, '');
  if (!instance) throw new Refusal(`${file} names no instance: run \`wst cloudProvision\` first.`);
  const account = checkAccount();
  const out: string[] = [`Account ${account} (profile ${CLOUD_PROFILE}); setting up ${name} (${instance}) as ${alias}.`];
  ensureAnswering(alias, instance, out);
  return setUpMachine({ name, file, alias, root, command: `wst cloudSetup --host ${name}`, out });
}

/** The minutes the warm-up of so many slots may take. A cloud host has a slot or two; a machine at home's three or more each build once. */
export const warmMinutes = (slots: number, home: boolean): number => (home ? Math.max(150, 60 * slots) : 150);

/**
 * What setting up either kind of machine does once it answers: setup.sh there, the pushes, the warm-up, the note's
 * set_up. `home` (home.ts): a machine in the house, which never powers itself off. Its `check` runs once setup.sh is
 * there and before it changes anything.
 */
export function setUpMachine(m: { name: string; file: string; alias: string; root: string; command: string; out: string[]; home?: { check: () => void } }): string[] {
  // setup.sh is the pack's: it warms the slots by building the framework's programs.
  requirePack('honuware', 'Setting up a machine for slots');
  const { name, file, alias, root, out } = m;
  const shared = loadOwner().test_database;
  const note = readNote(file);
  const repos = listRepos();
  let slots: { folder: string; branch: string; clone: string }[] = [];
  const slotArgs = (): string[] => slots.flatMap((s) => ['--slot', shq(s.clone)]);
  const slotRepos = new Set<string>();
  for (const [repoName, letters] of parseSlots(note.props.slots)) {
    const repo = repos.find((r) => r.name === repoName);
    if (!repo) throw new Refusal(`${file}: slots names ${repoName}, which has no repo note.`);
    for (const letter of letters) {
      slots.push({ folder: repo.folder, branch: repo.main, clone: slotClone(repo.shortName, letter) });
      slotRepos.add(repo.name);
    }
  }
  if (!slots.length) throw new Refusal(`${file}: slots names no slot (it should read like \`<repo>=f\`).`);
  const libraries: typeof slots = [];
  const libraryArgs: string[] = [];
  // The libraries' main branches, besides the slots' own repos: for co-dev later, and their database files.
  for (const repo of coDevLibraries(repos)) {
    libraryArgs.push('--repo', shq(libraryClone(repo.name)));
    libraries.push({ folder: repo.folder, branch: repo.main, clone: libraryClone(repo.name) });
  }
  const identity = (key: string): string => {
    const r = spawnSync('git', ['-C', slots[0].folder, 'config', key], { encoding: 'utf8', windowsHide: true });
    return (r.stdout ?? '').trim();
  };
  const idle = asNumber(note.props.idle_stop_minutes, IDLE_MINUTES);

  const script = readText(setupScriptPath()).replace(/\r\n/g, '\n');
  const sent = sshRun(alias, 'mkdir -p ~/wst-setup && cat > ~/wst-setup/setup.sh', { input: script });
  if (sent.code !== 0) throw new Refusal(`Copying setup.sh to ${alias}: ${sent.stderr.trim().split(/\r?\n/).pop() ?? `exit ${sent.code}`}`);
  out.push(`${alias}: setup.sh copied.`);
  m.home?.check();

  // The same command whether the host is new or not: setup.sh sees which slots are there. When it has some and lacks
  // others, it makes only those and names them, and only those are pushed to and warmed: the rest may have items at
  // work in them. With nothing missing, the whole set-up runs again, unless something is at work there: then
  // setup.sh changes nothing and says what. A slot taken off the note and put back is such a case: the host still has it.
  const install = sshRun(alias, ['bash ~/wst-setup/setup.sh install', ...slotArgs(), ...libraryArgs, '--git-name', shq(identity('user.name')), '--git-email', shq(identity('user.email')), ...(m.home ? ['--home'] : ['--idle-minutes', String(idle)]), ...databaseArgs()].join(' '), { timeoutMs: 90 * 60_000, show: 'stderr' });
  if (install.code !== 0) throw new Refusal(`${alias}: setup.sh install failed (exit ${install.code}). It can be run again: \`${m.command}\`.${install.stderr ? `\n${install.stderr.trim().split(/\r?\n/).slice(-20).join('\n')}` : ''}`);
  const careful = gatesNotForCloud(slotRepos).map((g) => `Careful: ${g}, so an item in a ${m.home ? `slot on ${name}` : 'cloud slot'} can't run it. Give its "#### ${g.split(' ')[0]}" a second, \`\`\`sh block (cloud\\README.md, "Adding another app's slot").`);
  const atWork = install.stdout.match(/^at work: (.+?)\r?$/m)?.[1];
  if (atWork) {
    if (!asString(note.props.set_up)) throw new Refusal(`${alias}: its first set-up never finished, and ${atWork} is running there, so nothing was changed. Run \`${m.command}\` again when it has ended.`);
    out.push(`${alias}: already set up, with ${slots.map((s) => s.clone).join(', ')} there and warm: nothing to add. There is ${atWork} at work there, so nothing was changed. To do the whole set-up again, run this when it has ended.`);
    return [...out, ...careful];
  }
  const added = new Set([...install.stdout.matchAll(/^adding (\S+)\r?$/gm)].map((m) => m[1]));
  // A first set-up that stopped part-way is finished for every slot.
  const adding = added.size > 0 && !!asString(note.props.set_up);
  if (adding) {
    out.push(`${alias}: already set up; adding ${[...added].join(', ')}, and leaving ${slots.filter((s) => !added.has(s.clone)).map((s) => s.clone).join(', ')} alone.`);
    slots = slots.filter((s) => added.has(s.clone));
  } else out.push(`${alias}: installed (Docker, Node 22, git, ffmpeg, Claude Code, ${shared ? `${shared.network}, ${shared.image}, ` : ''}the clones, workstation_tools, LayoutLens${m.home ? '; it stays on, with no idle power-off' : `, the ${idle}-minute idle power-off`}).`);

  const pushes = [...slots, ...libraries];
  for (const p of pushes) {
    const url = `ssh://${alias}${root}/${p.clone}`;
    const r = spawnSync('git', ['-C', p.folder, 'push', url, `refs/heads/${p.branch}:refs/heads/${p.branch}`], { encoding: 'utf8', env: gitSshEnv(), windowsHide: true, timeout: 30 * 60_000 });
    if (r.status !== 0) throw new Refusal(`Pushing ${p.branch} of ${p.folder} to ${url}: ${(r.stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' ')}`);
    out.push(`${alias}: pushed ${path.basename(p.folder)} ${p.branch} to ${root}/${p.clone}.`);
  }

  const warm = sshRun(alias, ['bash ~/wst-setup/setup.sh warm', ...slotArgs(), ...databaseArgs()].join(' '), { timeoutMs: warmMinutes(slots.length, !!m.home) * 60_000, show: true });
  if (warm.code !== 0) throw new Refusal(`${alias}: setup.sh warm failed (exit ${warm.code}). It can be run again: \`${m.command}\`.${warm.stdout ? `\n${warm.stdout.trim().split(/\r?\n/).slice(-20).join('\n')}` : ''}`);
  out.push(`${alias}: warmed (the build image, a first Linux build, the UI's packages and Playwright's browsers).`);

  // The next stage there sends it owner.config afresh (sync.ts).
  fs.rmSync(ownerSentFile(name), { force: true });
  withLock(() => setNoteProperties(file, { set_up: localStamp() }));
  out.push(`Hosts\\${name}.md: set_up ${localStamp()}.`);
  return [...out, ...careful];
}
