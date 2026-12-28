// What the site keeps, in one SQLite file: the pages and the list of people the PC sent, who is signed in, and the
// answers with who gave each, when, and on which commit. All of it but the answers not yet collected can be sent again.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Answer, Kind, Page, Passkey, Person, Proof } from './protocol.ts';
import { mediaOf } from './protocol.ts';

export interface StoredItem { id: string; version: string; page: Page }
export interface StoredAnswer extends Answer { name: string; itemName: string; result: 'waiting' | 'done' | 'refused'; reason: string }
/** `form` goes in each form this session is shown, and has to come back with it. */
export interface Session { person: Person; form: string }

/** One that isn't confirmed on the PC yet waits a day for it. */
export interface StoredPasskey extends Passkey { confirmed: boolean }
/** An answer as it's given. A sign-off comes with the id its signature names. */
export interface Given { kind: Kind; step: string; text: string; id?: string; proof?: Proof }

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
const DAY = 24 * 60 * 60_000;
const SESSION_MS = 30 * DAY;
/** An answer's outcome is shown this long; the PC keeps its own record of every one. */
const SHOWN_MS = 30 * DAY;

type Row = Record<string, string | number>;

export class Store {
  private db: DatabaseSync;
  /** The items the PC couldn't send, by name. Only in memory: the PC says it again every minute. */
  unsent: string[] = [];
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, login TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, version TEXT NOT NULL, page TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS media (name TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, person INTEGER NOT NULL, form TEXT NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS looks (item TEXT NOT NULL, person INTEGER NOT NULL, version TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (item, person));
      CREATE TABLE IF NOT EXISTS answers (
        n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, item TEXT NOT NULL, item_name TEXT NOT NULL, kind TEXT NOT NULL,
        person INTEGER NOT NULL, login TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, commit_id TEXT NOT NULL,
        step TEXT NOT NULL, text TEXT NOT NULL, result TEXT NOT NULL DEFAULT 'waiting', reason TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, person INTEGER NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, confirmed INTEGER NOT NULL);
    `);
    // A file made before sign-offs were signed.
    if (!this.all('PRAGMA table_info(answers)').some((c) => c.name === 'proof')) this.db.exec("ALTER TABLE answers ADD COLUMN proof TEXT NOT NULL DEFAULT ''");
  }

  close(): void {
    this.db.close();
  }

  private all(sql: string, ...values: (string | number)[]): Row[] {
    return this.db.prepare(sql).all(...values) as Row[];
  }

  private one(sql: string, ...values: (string | number)[]): Row | undefined {
    return this.db.prepare(sql).get(...values) as Row | undefined;
  }

  private run(sql: string, ...values: (string | number)[]): number {
    return Number(this.db.prepare(sql).run(...values).changes);
  }

  private together(what: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      what();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---------------------------------------------------------------- people and who is signed in

  /** The PC's list replaces the one here. What has run out is cleared at the same time, once a minute. */
  setPeople(people: Person[]): void {
    this.together(() => {
      this.run('DELETE FROM people');
      for (const p of people) this.run('INSERT OR REPLACE INTO people VALUES (?, ?, ?, ?)', p.id, p.login, p.name, p.role);
      this.run('DELETE FROM sessions WHERE person NOT IN (SELECT id FROM people) OR until < ?', Date.now());
      this.run("DELETE FROM answers WHERE result <> 'waiting' AND at < ?", Date.now() - SHOWN_MS);
    });
  }

  person(id: number): Person | null {
    const r = this.one('SELECT id, login, name, role FROM people WHERE id = ?', id);
    return r ? { id: Number(r.id), login: String(r.login), name: String(r.name), role: String(r.role) } : null;
  }

  /** Returns the cookie's value. The file keeps only its hash, so nobody signs in with a copy of the file. */
  startSession(person: number): string {
    const token = randomBytes(32).toString('hex');
    this.run('INSERT INTO sessions VALUES (?, ?, ?, ?)', hash(token), person, randomBytes(16).toString('hex'), Date.now() + SESSION_MS);
    return token;
  }

  /** Whose session it is. The list is read each time: someone taken off it is out at once. */
  session(token: string): Session | null {
    const row = token ? this.one('SELECT person, form FROM sessions WHERE token = ? AND until >= ?', hash(token), Date.now()) : undefined;
    const person = row ? this.person(Number(row.person)) : null;
    return row && person ? { person, form: String(row.form) } : null;
  }

  endSession(token: string): void {
    this.run('DELETE FROM sessions WHERE token = ?', hash(token));
  }

  // ---------------------------------------------------------------- passkeys

  /** The PC's list replaces the confirmed ones here, so one removed there is gone. The others wait a day at most. */
  setPasskeys(confirmed: Passkey[]): void {
    this.together(() => {
      this.run('DELETE FROM passkeys WHERE confirmed = 1 OR at < ? OR person NOT IN (SELECT id FROM people)', Date.now() - DAY);
      for (const p of confirmed) this.run('INSERT OR REPLACE INTO passkeys VALUES (?, ?, ?, ?, ?, 1)', p.id, p.person, p.key, p.name, Date.parse(p.at));
    });
  }

  /** Keeps one that was just added, to be confirmed on the PC. False when it's here already. */
  addPasskey(p: Omit<Passkey, 'at'>): boolean {
    return this.run('INSERT OR IGNORE INTO passkeys VALUES (?, ?, ?, ?, ?, 0)', p.id, p.person, p.key, p.name, Date.now()) > 0;
  }

  /** Everyone's, oldest first. */
  passkeys(): StoredPasskey[] {
    return this.all('SELECT * FROM passkeys ORDER BY at, id').map((r) => ({ id: String(r.id), person: Number(r.person), key: String(r.key), name: String(r.name), at: new Date(Number(r.at)).toISOString(), confirmed: r.confirmed === 1 }));
  }

  // ---------------------------------------------------------------- items and their files

  items(): StoredItem[] {
    return this.all('SELECT id, version, page FROM items').map((r) => ({ id: String(r.id), version: String(r.version), page: JSON.parse(String(r.page)) as Page }));
  }

  item(id: string): StoredItem | null {
    const r = this.one('SELECT id, version, page FROM items WHERE id = ?', id);
    return r ? { id, version: String(r.version), page: JSON.parse(String(r.page)) as Page } : null;
  }

  putItem(id: string, version: string, page: Page): void {
    this.run('INSERT INTO items VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version, page = excluded.page', id, version, JSON.stringify(page));
  }

  removeItem(id: string): void {
    this.run('DELETE FROM items WHERE id = ?', id);
    this.run('DELETE FROM looks WHERE item = ?', id);
  }

  addMedia(name: string): void {
    this.run('INSERT INTO media VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET at = excluded.at', name, Date.now());
  }

  hasMedia(name: string): boolean {
    return !!this.one('SELECT name FROM media WHERE name = ?', name);
  }

  forgetMedia(name: string): void {
    this.run('DELETE FROM media WHERE name = ?', name);
  }

  /** The files no page names. One sent a moment ago may be for a page still on its way, so it has an hour. */
  unusedMedia(at = Date.now()): string[] {
    const used = new Set(this.items().flatMap((i) => mediaOf(i.page)));
    return this.all('SELECT name FROM media WHERE at < ?', at - 60 * 60_000).map((r) => String(r.name)).filter((n) => !used.has(n));
  }

  // ---------------------------------------------------------------- who looked, and what they answered

  look(item: string, person: number, version: string): void {
    this.run('INSERT INTO looks VALUES (?, ?, ?, ?) ON CONFLICT (item, person) DO UPDATE SET version = excluded.version, at = excluded.at', item, person, version, Date.now());
  }

  /** Who opened this version of the page. */
  looked(item: string, version: string): string[] {
    return this.all('SELECT p.name FROM looks l JOIN people p ON p.id = l.person WHERE l.item = ? AND l.version = ? ORDER BY l.at', item, version).map((r) => String(r.name));
  }

  /** Keeps the answers given in one go, all or none. The same thing asked twice before the PC has read it is one answer. */
  addAnswers(item: string, person: Person, commit: string, given: Given[]): void {
    const name = this.item(item)?.page.name ?? item;
    this.together(() => {
      for (const g of given) {
        if (this.one("SELECT id FROM answers WHERE item = ? AND kind = ? AND commit_id = ? AND step = ? AND text = ? AND result = 'waiting'", item, g.kind, commit, g.step, g.text)) continue;
        this.run('INSERT INTO answers (id, item, item_name, kind, person, login, name, at, commit_id, step, text, proof) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          g.id ?? randomUUID(), item, name, g.kind, person.id, person.login, person.name, Date.now(), commit, g.step, g.text, g.proof ? JSON.stringify(g.proof) : '');
      }
    });
  }

  hasAnswer(id: string): boolean {
    return !!this.one('SELECT id FROM answers WHERE id = ?', id);
  }

  private read(rows: Row[]): StoredAnswer[] {
    return rows.map((r) => ({
      id: String(r.id), item: String(r.item), itemName: String(r.item_name), kind: r.kind as Kind, person: Number(r.person), login: String(r.login), name: String(r.name),
      at: new Date(Number(r.at)).toISOString(), commit: String(r.commit_id), step: String(r.step), text: String(r.text), result: r.result as StoredAnswer['result'], reason: String(r.reason),
      proof: r.proof ? JSON.parse(String(r.proof)) as Proof : null,
    }));
  }

  waitingAnswers(): StoredAnswer[] {
    return this.read(this.all("SELECT * FROM answers WHERE result = 'waiting' ORDER BY n"));
  }

  /** The item's answers, newest first. */
  answersOn(item: string): StoredAnswer[] {
    return this.read(this.all('SELECT * FROM answers WHERE item = ? ORDER BY n DESC', item));
  }

  /** This person's refused answers of the last week, newest first. */
  refusedOf(person: number): StoredAnswer[] {
    return this.read(this.all("SELECT * FROM answers WHERE person = ? AND result = 'refused' AND at > ? ORDER BY n DESC LIMIT 10", person, Date.now() - 7 * DAY));
  }

  setResult(id: string, done: boolean, reason: string): boolean {
    return this.run("UPDATE answers SET result = ?, reason = ? WHERE id = ? AND result = 'waiting'", done ? 'done' : 'refused', reason, id) > 0;
  }
}
