// A small world in a slot's scratch database for the checks that drive the site (plan 6d.2):
// an admin, an instructor, a teacher, members, a room, a price schedule, and workshops made
// through the admin's own endpoint (so the rows are the ones the app makes). Everything goes
// through the app's test helper, SQL on the slot's stream_* database, and the HTTP API.
import { Client } from './client.mts';
import { psql, runTestHelper } from './slot.mts';
import type { SlotInfo } from './slot.mts';

export const PASSWORD = 'Night-Check-1!';
export const DOMAIN = 'night.test';

export interface World {
  slot: SlotInfo;
  container?: string;
  admin: Client;
  staff: Client;
  member: Client;
  members: Client[];
  ids: Record<string, number>;
  roomId: number;
  teacherId: number;
}

export function sql(world: Pick<World, 'slot' | 'container'>, text: string): string[][] {
  return psql(world.slot.database, text, world.container);
}

export function one(world: Pick<World, 'slot' | 'container'>, text: string): string {
  return sql(world, text)[0]?.[0] ?? '';
}

export async function createUser(slot: SlotInfo, local: string, first: string, last: string): Promise<void> {
  await runTestHelper(slot, '--command=create_test_user', `--email=${local}@${DOMAIN}`, `--first_name=${first}`, `--last_name=${last}`, `--password=${PASSWORD}`);
}

export async function signIn(slot: SlotInfo, local: string, label: string): Promise<Client> {
  const client = new Client(slot.baseUrl, label);
  await client.login(`${local}@${DOMAIN}`, PASSWORD);
  return client;
}

export function personId(world: Pick<World, 'slot' | 'container'>, local: string): number {
  return Number(one(world, `SELECT id FROM people WHERE email = '${local}@${DOMAIN}'`));
}

/** Assigns a seeded role to a person by name. */
export function grantRole(world: Pick<World, 'slot' | 'container'>, local: string, role: string): void {
  const done = sql(world, `INSERT INTO role_assignments (person_id, role_id) SELECT p.id, r.id FROM people p, roles r WHERE p.email = '${local}@${DOMAIN}' AND r.name = '${role}' RETURNING id`);
  if (!done.length) throw new Error(`No role called ${role} to give ${local}.`);
}

export async function seedWorld(slot: SlotInfo, options: { members?: number; container?: string; log?: (line: string) => void } = {}): Promise<World> {
  const log = options.log ?? (() => undefined);
  const count = options.members ?? 4;
  const base = { slot, container: options.container };
  await createUser(slot, 'admin', 'Ada', 'Admin');
  await createUser(slot, 'admin2', 'Abe', 'Admin');
  await createUser(slot, 'staff', 'Sam', 'Staff');
  await createUser(slot, 'teacher', 'Tea', 'Cher');
  for (let index = 1; index <= count; index++) await createUser(slot, `member${index}`, `Mem${index}`, 'Ber');
  grantRole(base, 'admin', 'admin');
  grantRole(base, 'admin2', 'admin');
  grantRole(base, 'staff', 'instructor');
  const teacherId = personId(base, 'teacher');
  sql(base, `INSERT INTO instructors (person_id) VALUES (${teacherId})`);
  log(`users made: admin, admin2, staff, teacher, ${count} members`);

  const facilityId = Number(one(base, `INSERT INTO facilities (code, name, address_line_1, city, state, postal_code, timezone, is_active) VALUES ('night-studio', 'Night Studio', '1 Way', 'Portland', 'OR', '97201', 'UTC', true) RETURNING id`));
  const roomTypeId = Number(one(base, `INSERT INTO location_room_types (code, name) VALUES ('night-room', 'Studio') RETURNING id`));
  const roomId = Number(one(base, `INSERT INTO location_rooms (facility_id, room_type_id, name, concurrent_capacity, is_active) VALUES (${facilityId}, ${roomTypeId}, 'Big Room', 40, true) RETURNING id`));
  one(base, `INSERT INTO price_schedules (name, valid_from_us, is_active) SELECT 'Workshop prices', 0, true WHERE NOT EXISTS (SELECT 1 FROM price_schedules) RETURNING id`);

  const admin = await signIn(slot, 'admin', 'admin');
  const staff = await signIn(slot, 'staff', 'staff');
  const members: Client[] = [];
  for (let index = 1; index <= count; index++) members.push(await signIn(slot, `member${index}`, `member ${index}`));
  return { slot, container: options.container, admin, staff, member: members[0], members, ids: {}, roomId, teacherId };
}

let workshopCount = 0;

/** A workshop a week out (each one a day later than the last, so one member can book several), made through the admin's endpoint; returns its event session and product ids. */
export async function makeWorkshop(world: World, title: string, capacity: number, priceCents: number): Promise<{ sessionId: number; productId: number }> {
  const nowUs = Number(one(world, 'SELECT now_us()'));
  const dayUs = 86_400_000_000;
  const dateToken = Math.floor((nowUs + (7 + workshopCount++) * dayUs) / dayUs) * dayUs;
  const reply = await world.admin.post('/api/admin/workshops', {
    title, description: 'Made by a night check.', date_token_us: dateToken, start_minutes: 600, duration_minutes: 90,
    location_room_id: world.roomId, instructor_person_id: world.teacherId, capacity, price_cents: priceCents,
  });
  const json = reply.json as { event_session_id?: number; product_id?: number } | undefined;
  if (reply.status !== 200 || !json?.event_session_id) throw new Error(`Making the workshop answered ${reply.status}: ${reply.body.slice(0, 300)}`);
  return { sessionId: json.event_session_id, productId: json.product_id ?? 0 };
}
