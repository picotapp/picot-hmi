import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import type { RecordStore, SoeEvent, SoeKind, TrendPoint } from "../bridge/recordStore";

/**
 * 記録を SQLite に書く（HMI 07 の 1.1）。Node-RED の中で使う（ブラウザ用のライブラリには入れない）。
 * ファイルは <プロジェクト>/records/<接続の名前>.db。WAL にして、コマンド（picot records）が書き込み中でも読めるようにする。
 * 保存期間は決めていない（ST-8）。
 */
export class SqliteStore implements RecordStore {
  private db: Database.Database;
  private insEvent: Database.Statement;
  private insTrend: Database.Statement;
  private upState: Database.Statement;

  constructor(
    readonly path: string,
    readonly version: string,
    opts: { readonly?: boolean } = {},
  ) {
    if (!opts.readonly) mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, opts.readonly ? { readonly: true, fileMustExist: true } : {});
    if (!opts.readonly) {
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = NORMAL");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL, tag TEXT NOT NULL, attr TEXT,
          from_v TEXT, to_v TEXT, by TEXT, text TEXT NOT NULL, priority INTEGER, version TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS events_kind_tag_ts ON events (kind, tag, ts);
        CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
        CREATE TABLE IF NOT EXISTS trend (ts INTEGER NOT NULL, tag TEXT NOT NULL, attr TEXT NOT NULL, value REAL NOT NULL, version TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS trend_tag_attr_ts ON trend (tag, attr, ts);
        CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value REAL NOT NULL, ts INTEGER NOT NULL);
      `);
    }
    const noop = this.db.prepare("SELECT 1");
    this.insEvent = opts.readonly ? noop : this.db.prepare("INSERT INTO events (ts, kind, tag, attr, from_v, to_v, by, text, priority, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    this.insTrend = opts.readonly ? noop : this.db.prepare("INSERT INTO trend (ts, tag, attr, value, version) VALUES (?, ?, ?, ?, ?)");
    this.upState = opts.readonly ? noop : this.db.prepare("INSERT INTO state (key, value, ts) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, ts = excluded.ts");
  }

  addEvent(e: SoeEvent): void {
    const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
    this.insEvent.run(e.ts, e.kind, e.tag, e.attr ?? null, j(e.from), j(e.to), e.by ?? null, e.text, e.priority ?? null, this.version);
  }

  addTrend(points: TrendPoint[]): void {
    const tx = this.db.transaction((ps: TrendPoint[]) => {
      for (const p of ps) this.insTrend.run(p.ts, p.tag, p.attr, p.value, this.version);
    });
    tx(points);
  }

  lastValues(): Map<string, number> {
    const rows = this.db.prepare("SELECT key, value FROM state").all() as { key: string; value: number }[];
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  setLastValues(values: Map<string, number>, ts: number): void {
    const tx = this.db.transaction(() => {
      for (const [k, v] of values) this.upState.run(k, v, ts);
    });
    tx();
  }

  events({ kind, tag, limit = 100, since }: { kind?: SoeKind; tag?: string; limit?: number; since?: number }): SoeEvent[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (kind) where.push("kind = ?") && args.push(kind);
    if (tag) where.push("tag = ?") && args.push(tag);
    if (since !== undefined) where.push("ts >= ?") && args.push(since);
    const sql = `SELECT * FROM events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ts DESC, id DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...args, limit) as Record<string, unknown>[];
    const p = (v: unknown) => (v === null || v === undefined ? undefined : JSON.parse(String(v)));
    return rows.map((r) => ({
      ts: Number(r.ts), kind: r.kind as SoeKind, tag: String(r.tag), ...(r.attr !== null ? { attr: String(r.attr) } : {}),
      ...(r.from_v !== null ? { from: p(r.from_v) } : {}), ...(r.to_v !== null ? { to: p(r.to_v) } : {}),
      ...(r.by !== null ? { by: String(r.by) } : {}), text: String(r.text), ...(r.priority !== null ? { priority: Number(r.priority) } : {}),
      version: String(r.version),
    }));
  }

  trend(tag: string, attr: string, since: number): TrendPoint[] {
    return this.db.prepare("SELECT ts, tag, attr, value FROM trend WHERE tag = ? AND attr = ? AND ts >= ? ORDER BY ts").all(tag, attr, since) as TrendPoint[];
  }

  /** 使っている途中でも、壊れない写しを取る（バックアップの --with-records） */
  async copyTo(dest: string): Promise<void> {
    await this.db.backup(dest);
  }

  close(): void {
    if (this.db.open) this.db.close();
  }
}
