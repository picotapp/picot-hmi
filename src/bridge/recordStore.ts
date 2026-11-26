/**
 * 記録（HMI 07 の 1 章、基本設計 ST-4・ST-7）。データベースは記録専用。
 * 何を残すかは PlantView・BridgeBase が決め、ここは受け口だけ。Node-RED では SQLite（src/node/sqliteStore.ts）、試験ではメモリに書く。
 * 記録はタグ＋属性名に紐づける（ST-3：番地ではない）。
 */

export type SoeKind = "alarm" | "op" | "change" | "interlock" | "comm" | "system";

/** 事象（SOE）1 件 */
export interface SoeEvent {
  /** 時刻（ミリ秒） */
  ts: number;
  kind: SoeKind;
  tag: string;
  attr?: string;
  from?: unknown;
  to?: unknown;
  /** 誰が・何が（operator・engineer・external・plc・node-red …） */
  by?: string;
  text: string;
  priority?: number;
  /** 記録したときのプロジェクトの版（データベースから読んだときだけ） */
  version?: string;
}

/** トレンドの 1 点 */
export interface TrendPoint {
  ts: number;
  tag: string;
  attr: string;
  value: number;
}

export interface RecordStore {
  /** 記録の各行に付けるプロジェクトの版（ST-7） */
  readonly version: string;
  addEvent(e: SoeEvent): void;
  addTrend(points: TrendPoint[]): void;
  /** 最後に分かっている値（"タグ.属性" → 値）。起動時の突き合わせに使う（ST-4） */
  lastValues(): Map<string, number>;
  setLastValues(values: Map<string, number>, ts: number): void;
  /** 新しい順に、その種類の事象（tag を指せばその機器だけ） */
  events(opts: { kind?: SoeKind; tag?: string; limit?: number; since?: number }): SoeEvent[];
  /** 古い順に、その系列の点 */
  trend(tag: string, attr: string, since: number): TrendPoint[];
  close(): void;
}

/** メモリに置く記録（試験・シミュレーター用） */
export class MemoryStore implements RecordStore {
  readonly soe: SoeEvent[] = [];
  readonly points: TrendPoint[] = [];
  private last = new Map<string, number>();
  constructor(readonly version = "test") {}
  addEvent(e: SoeEvent): void {
    this.soe.push({ ...e });
  }
  addTrend(points: TrendPoint[]): void {
    this.points.push(...points);
  }
  lastValues(): Map<string, number> {
    return new Map(this.last);
  }
  setLastValues(values: Map<string, number>, _ts: number): void {
    for (const [k, v] of values) this.last.set(k, v);
  }
  events({ kind, tag, limit = 100, since = -Infinity }: { kind?: SoeKind; tag?: string; limit?: number; since?: number }): SoeEvent[] {
    return this.soe.filter((e) => (!kind || e.kind === kind) && (!tag || e.tag === tag) && e.ts >= since).reverse().slice(0, limit);
  }
  trend(tag: string, attr: string, since: number): TrendPoint[] {
    return this.points.filter((p) => p.tag === tag && p.attr === attr && p.ts >= since);
  }
  close(): void {}
}
