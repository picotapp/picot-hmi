import { TemplateRegistry, canWrite } from "../core/templates";
import { LIMIT_ATTR, LIMIT_KEYS, checkParam, savedParams } from "../core/paramRules";
import type { AlarmEntry, AttrRef, ChangeBy, ChangeEntry, InstanceDef, InterlockState, ScreenDef, Writer, WriteResult } from "../core/types";
import type { RecordStore, SoeEvent } from "./recordStore";

/**
 * ブロックの出力 → 画面の属性、画面の書き込み → 受付箱の要求（HMI 06 の 11.2）。
 * シミュレーターと Node-RED が同じこれを使う（変換を 1 か所にする）。
 *
 * 入力はブロックごとの「出力の記録」で、項目名は番地の表（projects/tank/node-red/tank-blocks.json）と同じ
 * （STS・MODE・ALM・DIAG・VAL・PV・State …。各ブロックの仕様書の Modbus の並び）。
 * 警報の一覧（発生時刻・確認・復帰の残し方）、変更履歴、オペレーションマーク、トレンドはここが持つ
 * （PLC は「今、警報が出ているか」のビットだけ出す。HMI 06 の 1 章）。
 *
 * 記録（HMI 07 の 1 章）：変更履歴は「PLC の値が変わったこと」から取る（ST-4）。画面から書いて PLC が採用したものは
 * 運転員・エンジニア、それ以外は「画面以外」。記録の受け口（RecordStore）があれば、事象（SOE）とトレンドも残す。
 */

/** ブロック 1 つの出力（番地の表の項目名 → 値） */
export type BlockRecord = Record<string, number>;
/** タグ → そのブロックの出力 */
export type BlockRecords = Record<string, BlockRecord>;

/** 受付箱に書く 1 件（PB_ReqDispatch） */
export interface BoxRequest {
  tag: string;
  /** 宛先の口の番号 */
  port: number;
  item: number;
  value: number;
  /** 書いた人の区分の番号（共通仕様 D-3） */
  writer: number;
  /** 元の画面の属性（代行モードは受付箱が無いので、これで書く点を決める） */
  attr: string;
}

/** 書き込みの扱い：その場で決まる（断る・PLC に書かない項目）か、受付箱に要求を出して結果の番号を待つか */
export type WritePlan =
  | { kind: "done"; result: WriteResult }
  | { kind: "request"; req: BoxRequest; finish: (result: number) => WriteResult };

export const WRITER_NO: Record<Writer, number> = { operator: 1, engineer: 2, program: 3, block: 3 };
/** トレンドの点の数と間隔（秒） */
export const HIST_POINTS = 60;
export const HIST_INTERVAL_S = 10;

/** 要求の口の項目番号（各ブロックの仕様書の「要求の口」の章） */
const AI_ITEM: Record<string, number> = { mode: 1, limitHH: 10, limitH: 11, limitL: 12, limitLL: 13, hysteresis: 14 };
const PID_ITEM = { mode: 1, sp: 2, mv: 3, pb: 10, ti: 11, td: 12, mvLo: 13, mvHi: 14 } as const;
/** 属性名 → PB_AnaMon の設定の項目名 */
const AI_FIELD: Record<string, string> = { limitHH: "LimHH", limitH: "LimH", limitL: "LimL", limitLL: "LimLL", hysteresis: "Hys" };
/** 属性名 → PB_Pid の出力・設定の項目名 */
const PID_FIELD = { pb: "PB", ti: "TI", td: "TD", mvLo: "MvLo", mvHi: "MvHi" } as const;
const PID_MODES = ["MAN", "AUT", "CAS"] as const;

/** 受付箱が出す結果の番号 → 理由（PB_ReqDispatch 4 章） */
export const BOX_REASON: Record<number, string> = { 15: "宛先のブロックがありません（対応表の誤り）", 16: "PLC のブロックが応答しません" };
/** 結果の番号 → 理由（共通仕様 3 章） */
export const COMMON_REASON: Record<number, string> = {
  1: "その項目は変更できません",
  2: "この区分の人は書けない項目です",
  3: "レンジ外の値です",
  8: "不正な値です",
  12: "設定できる範囲を外れています",
  13: "大小の順番が合いません（LL < L < H < HH）",
};
const answer = (r: number, why: Record<number, string | undefined>): WriteResult =>
  r === 0 ? { ok: true } : { ok: false, reason: why[r] ?? BOX_REASON[r] ?? `受け付けられませんでした（${r}）` };

const hhmmss = (d: Date) => d.toTimeString().slice(0, 8);
/** REAL の丸め（有効数字 7 桁）の差は同じ値とみなす */
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
/** 画面から書いた値を、PLC が採用したとみなす時間（ms） */
const PENDING_MS = 10_000;
export const BY_LABEL: Record<string, string> = { operator: "運転員", engineer: "エンジニア", program: "プログラム", block: "ブロック", external: "画面以外" };

export class PlantView {
  readonly reg = new TemplateRegistry();
  /** 警報の一覧（ISA-18.2 の流儀：復帰しても未確認なら残す） */
  alarms: AlarmEntry[] = [];
  private inst: Map<string, InstanceDef>;
  private changeLogs: Record<string, ChangeEntry[]> = {};
  private opeMarks: Record<string, string> = {};
  private hist: Record<string, number[]> = {};
  private rec: BlockRecords = {};
  private now = new Date(0);
  /** 記録の受け口（無ければ記録しない：シミュレーター） */
  private store: RecordStore | null = null;
  /** ST-5 の対象の、前に読んだ値（"タグ.属性"）。null はまだ読んでいない */
  private prevParams: Map<string, number> | null = null;
  /** 画面から書いて、PLC の採用を待っている値 */
  private pending = new Map<string, { value: number; by: Writer; at: number }>();
  /** 次に読んだときの突き合わせの理由（起動・通信の復帰） */
  private resyncNote: string | null = null;
  /** 記録を付けてから最初の update か（出ていた警報・インターロックを「起動時に発生中」とする） */
  private starting = false;
  private ilActive = new Map<string, boolean>();
  /** "タグ.属性" → 項目名・単位（ST-5 の対象） */
  private paramSpecs = new Map<string, { label: string; unit: string }>();

  /** 警報を判定したもの（代行モードは "node-red"：LG-6） */
  readonly judgedBy: "plc" | "node-red";

  /**
   * @param screen 画面定義
   * @param ports タグ → 受付箱の口の番号（番地の表の n）。null は受付箱が無い（代行モード：要求は呼んだ側が直接書く）
   */
  constructor(
    private screen: ScreenDef,
    private ports: Record<string, number> | null,
    opts: { judgedBy?: "plc" | "node-red" } = {},
  ) {
    this.inst = new Map(screen.instances.map((i) => [i.tag, i]));
    this.judgedBy = opts.judgedBy ?? "plc";
    for (const i of screen.instances) {
      if (!this.reg.has(i.template)) continue;
      for (const sp of savedParams(i, this.reg)) this.paramSpecs.set(`${i.tag}.${sp.attribute}`, { label: sp.label, unit: sp.unit });
    }
  }

  // ---------- 記録（HMI 07 の 1 章） ----------

  /**
   * 記録の受け口を付ける（Node-RED の起動時）。変更履歴とトレンドを記録から戻し、
   * 最後に分かっている値を、次に読んだ PLC の値と突き合わせる（Node-RED が止まっていた間の変更：ST-4）
   */
  attachStore(store: RecordStore, now: Date): void {
    this.store = store;
    this.starting = true;
    const last = store.lastValues();
    if (last.size) {
      this.prevParams = last;
      this.resyncNote = "Node-RED 停止中";
    }
    for (const i of this.screen.instances) {
      const log = store.events({ kind: "change", tag: i.tag, limit: 20 });
      if (log.length) {
        this.changeLogs[i.tag] = log.map((e) => ({ time: hhmmss(new Date(e.ts)), attr: e.attr ?? "", from: Number(e.from), to: Number(e.to), by: (e.by ?? "external") as ChangeBy }));
      }
    }
    const since = now.getTime() - HIST_POINTS * HIST_INTERVAL_S * 1000;
    const load = (key: string, tag: string, attr: string) => {
      const pts = store.trend(tag, attr, since).map((p) => p.value);
      if (pts.length) this.hist[key] = pts.slice(-HIST_POINTS);
    };
    for (const i of this.screen.instances) {
      if (!this.reg.has(i.template)) continue;
      if (this.is(i, "AnalogInput")) load(i.tag, i.tag, "pv");
      if (this.is(i, "PidController")) for (const a of ["pv", "sp", "mv"]) load(`${i.tag}.${a}`, i.tag, a);
    }
  }

  /** 通信が戻ったとき（BridgeBase が呼ぶ）。次に読んだ値を前の値と突き合わせ、変わっていれば「画面以外（通信断の間）」 */
  resync(note: string): void {
    if (this.prevParams) this.resyncNote = note;
  }

  /** 事象を 1 件残す（記録の受け口があれば） */
  record(e: Omit<SoeEvent, "ts"> & { ts?: number }): void {
    this.store?.addEvent({ ts: this.now.getTime(), ...e });
  }

  /** ST-5 の対象の今の値。SP は CAS 中・トラッキング中は除く（上位の値に動き続けるため） */
  private paramValues(): Map<string, number> {
    const out = new Map<string, number>();
    const skip = new Set<string>();
    for (const i of this.of("PidController")) {
      const r = this.rec[i.tag];
      if (r.MODE === 2 || r.DIAG & 8) skip.add(`${i.tag}.sp`);
    }
    for (const [i, a, v] of this.attributes()) {
      const k = `${i}.${a}`;
      if (this.paramSpecs.has(k) && !skip.has(k) && typeof v === "number" && Number.isFinite(v)) out.set(k, v);
    }
    return out;
  }

  private trackChanges(): void {
    const t = this.now.getTime();
    for (const [k, p] of this.pending) if (t - p.at > PENDING_MS) this.pending.delete(k);
    const cur = this.paramValues();
    if (!this.prevParams) {
      this.prevParams = cur;
      this.store?.setLastValues(cur, t);
      return;
    }
    const changed = new Map<string, number>();
    for (const [k, v] of cur) {
      const old = this.prevParams.get(k);
      if (old !== undefined && same(old, v)) continue;
      changed.set(k, v);
      if (old === undefined) continue; // 初めて読んだ項目は、値を覚えるだけ
      const p = this.pending.get(k);
      const by: ChangeBy = p && same(p.value, v) ? p.by : "external";
      if (p && by !== "external") this.pending.delete(k);
      const dot = k.lastIndexOf(".");
      this.logChange(k.slice(0, dot), k.slice(dot + 1), old, v, by, by === "external" ? this.resyncNote : null);
    }
    for (const [k, v] of changed) this.prevParams.set(k, v);
    if (changed.size) this.store?.setLastValues(changed, t);
    this.resyncNote = null;
  }

  /** インターロックの動作・解除を残す */
  private trackInterlocks(): void {
    for (const il of this.screen.interlocks ?? []) {
      const s = this.interlockState(il.id);
      if (!s) continue;
      const was = this.ilActive.get(il.id);
      this.ilActive.set(il.id, s.active);
      if (s.active === (was ?? false)) continue;
      if (s.active) {
        const causes = Object.entries(s.causes).filter(([, on]) => on).map(([tag]) => tag).join("・") || "—";
        const fo = s.firstOut ? `、ファーストアウト ${s.firstOut}（${s.firstOutTime}）` : "";
        this.record({ kind: "interlock", tag: il.id, to: "動作", by: "plc", text: `${il.id} 動作（原因 ${causes}${fo}）${this.starting ? "（起動時に動作中）" : ""}` });
      } else this.record({ kind: "interlock", tag: il.id, to: "解除", text: `${il.id} 解除` });
    }
  }

  // ---------- 読む側 ----------

  /** 新しい出力を受け取り、警報の一覧を更新する（スキャンごと・Modbus を読むごと） */
  update(rec: BlockRecords, now: Date): void {
    this.rec = rec;
    this.now = now;
    this.evalAlarms();
    this.trackInterlocks();
    this.trackChanges();
    this.starting = false;
  }

  private is(i: InstanceDef, template: string): boolean {
    return this.reg.has(i.template) && this.reg.isA(i.template, template);
  }
  private of(template: string): InstanceDef[] {
    return this.screen.instances.filter((i) => this.is(i, template) && this.rec[i.tag]);
  }

  /** 伝送器（PB_AnaMon）の品質（STS bit3〜4：0 Good・1 Uncertain・2 Bad・3 停止中） */
  private quality(tag: string): number {
    return ((this.rec[tag]?.STS ?? 0) >> 3) & 3;
  }
  private bad(tag: string): boolean {
    return !this.rec[tag] || this.quality(tag) >= 2;
  }

  private raise(tag: string, kind: string, priority: number, text: string): void {
    const cur = this.alarms.find((a) => a.tag === tag && (a.kind === kind || a.kind === `${kind}（復帰）`));
    if (cur) {
      if (cur.kind !== kind) this.record({ kind: "alarm", tag, attr: kind, to: "発生", by: this.judgedBy, priority, text: `${text}（${kind}）発生` });
      cur.kind = kind;
      return;
    }
    this.alarms.push({ tag, kind, priority, acked: false, time: hhmmss(this.now), text, ...(this.judgedBy === "node-red" ? { by: "node-red" as const } : {}) });
    this.record({ kind: "alarm", tag, attr: kind, to: "発生", by: this.judgedBy, priority, text: `${text}（${kind}）発生${this.starting ? "（起動時に発生中）" : ""}` });
  }

  private clear(tag: string, kind: string): void {
    const i = this.alarms.findIndex((a) => a.tag === tag && a.kind === kind);
    if (i < 0) return;
    const a = this.alarms[i];
    this.record({ kind: "alarm", tag, attr: kind, to: "復帰", by: this.judgedBy, priority: a.priority, text: `${a.text}（${kind}）復帰` });
    if (a.acked) this.alarms.splice(i, 1);
    else this.alarms[i].kind = `${kind}（復帰）`;
  }

  /** 警報の一覧を作る（判定は PLC のブロック。ここは時刻・確認・復帰の残し方だけ：Blocks A-5） */
  private evalAlarms(): void {
    const names: Record<string, string> = { hh: "高高", h: "高", l: "低", ll: "低低" };
    const bit = { hh: 1, h: 2, l: 4, ll: 8 } as const;
    for (const i of this.of("AnalogInput")) {
      const r = this.rec[i.tag];
      const p = i.params;
      if (r.ALM & 16) this.raise(i.tag, "故障", Number(p.failurePriority ?? 7), `${i.description} 計器故障（入力 ${r.mA.toFixed(1)} mA）`);
      else this.clear(i.tag, "故障");
      for (const k of LIMIT_KEYS) {
        const a0 = p.alarms?.[k];
        if (!a0) continue;
        if (r.ALM & bit[k]) this.raise(i.tag, k.toUpperCase(), a0.priority, `${i.description} ${names[k]}`);
        else this.clear(i.tag, k.toUpperCase());
      }
    }
    // 機器の失敗（PB_DevCore ALM bit0 起動・開失敗、bit1 停止・閉失敗、bit2 リミット異常）
    for (const i of this.of("DiscreteDevice")) {
      const isPump = this.is(i, "Pump");
      const pr = Number(i.params.faultPriority ?? 6);
      const kinds: [number, string][] = [[1, isPump ? "起動失敗" : "開失敗"], [2, isPump ? "停止失敗" : "閉失敗"], [4, "リミット異常"]];
      for (const [b, kind] of kinds) {
        if (this.rec[i.tag].ALM & b) this.raise(i.tag, kind, pr, `${i.description} ${kind}`);
        else this.clear(i.tag, kind);
      }
    }
    // 調節弁の出力（PB_AnaOut ALM bit0 開度偏差・bit1 AO の異常・bit2 開度信号の異常）。警報のタグは弁、調節計のフェースプレートにも出す
    for (const i of this.of("PidController")) {
      const v = String(i.params.outputValve ?? "");
      const r = this.rec[v];
      if (!r) continue;
      const desc = String(i.params.valveDescription ?? v);
      const pr = Number(i.params.valveAlarmPriority ?? 7);
      const kinds: [number, string, string][] = [
        [1, "開度偏差", `（指令 ${r.OutPct.toFixed(1)} %・開度 ${r.Pos.toFixed(1)} %）`],
        [2, "AO 異常", ""],
        [4, "開度信号異常", ""],
      ];
      for (const [b, kind, note] of kinds) {
        if (r.ALM & b) this.raise(v, kind, pr, `${desc} ${kind}${note}`);
        else this.clear(v, kind);
      }
    }
    // 接点の警報（PB_BinMon ALM bit0）
    for (const i of this.of("DigitalInput")) {
      if (this.rec[i.tag].ALM & 1) this.raise(i.tag, "動作", Number(i.params.priority ?? 9), `${i.description} 動作`);
      else this.clear(i.tag, "動作");
    }
  }

  /** トレンドに 1 点足す（HIST_INTERVAL_S ごとに呼ぶ） */
  sampleHistory(): void {
    const ts = this.now.getTime();
    const points: { ts: number; tag: string; attr: string; value: number }[] = [];
    const push = (k: string, v: number, tag: string, attr: string) => {
      (this.hist[k] ??= []).push(v);
      if (this.hist[k].length > HIST_POINTS) this.hist[k].shift();
      if (Number.isFinite(v)) points.push({ ts, tag, attr, value: v });
    };
    for (const i of this.of("AnalogInput")) push(i.tag, this.rec[i.tag].PV, i.tag, "pv");
    for (const i of this.of("PidController")) {
      const r = this.rec[i.tag];
      const src = this.rec[String(i.params.pvSource ?? "")];
      push(`${i.tag}.pv`, src ? src.PV : r.PV, i.tag, "pv");
      push(`${i.tag}.sp`, r.SP, i.tag, "sp");
      push(`${i.tag}.mv`, r.MV, i.tag, "mv");
    }
    if (points.length) this.store?.addTrend(points);
  }

  /** インターロック（PB_Intlk）の状態。ビットの番号 → タグは C&E 表の行の順 */
  interlockState(id: string): InterlockState | null {
    const il = (this.screen.interlocks ?? []).find((x) => x.id === id);
    const r = this.rec[id];
    if (!il || !r) return null;
    const first = r.FirstNo > 0 ? (il.causes[r.FirstNo - 1]?.tag ?? null) : null;
    return {
      active: (r.VAL & 1) !== 0,
      causes: Object.fromEntries(il.causes.map((c, k) => [c.tag, (r.Cause & (1 << k)) !== 0])),
      firstOut: first,
      firstOutTime: first ? hhmmss(new Date(r.FirstTime * 1000)) : null,
      resetReady: (r.VAL & 2) !== 0,
    };
  }

  /** その機器を止めているインターロック（動作中で、C&E 表の動作先にある） */
  interlockOn(tag: string): string | null {
    for (const il of this.screen.interlocks ?? []) {
      if (this.interlockState(il.id)?.active && il.actions.some((a) => a.tag === tag)) return il.id;
    }
    return null;
  }

  /** 画面の属性の値の一覧 [タグ, 属性, 値] */
  attributes(): [string, string, unknown][] {
    const out: [string, string, unknown][] = [];
    const pub = (i: string, a: string, v: unknown) => out.push([i, a, v]);
    const n = this.now;
    pub("$system", "time", `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")} ${hhmmss(n)}`);
    pub("$system", "alarms", this.alarms.map((a) => ({ ...a })));
    if (this.judgedBy === "node-red") pub("$system", "alarmJudge", "node-red");
    for (const i of this.of("AnalogInput")) {
      const r = this.rec[i.tag];
      const q = this.quality(i.tag);
      pub(i.tag, "pv", q >= 2 ? null : r.PV);
      pub(i.tag, "quality", ["good", "uncertain", "bad", "bad"][q]);
      pub(i.tag, "qualityCause", q === 0 || q === 3 ? "none" : r.STS & 32 ? "device" : "process");
      pub(i.tag, "mode", q === 3 ? "outOfService" : "on");
      pub(i.tag, "history", [...(this.hist[i.tag] ?? [])]);
    }
    for (const i of this.of("DigitalInput")) pub(i.tag, "active", (this.rec[i.tag].VAL & 1) !== 0);
    for (const i of this.of("PidController")) {
      const r = this.rec[i.tag];
      const src = String(i.params.pvSource ?? "");
      const pvBad = this.rec[src] ? this.bad(src) : (r.VAL & 4) !== 0;
      pub(i.tag, "pv", pvBad ? null : (this.rec[src]?.PV ?? r.PV));
      pub(i.tag, "pvQuality", pvBad ? "bad" : "good");
      pub(i.tag, "sp", r.SP);
      pub(i.tag, "mv", r.MV);
      pub(i.tag, "mode", PID_MODES[r.MODE] ?? "MAN");
      pub(i.tag, "blockStatus", pvBad ? "IOP" : r.DIAG & 8 ? "TRK" : "NR");
      // 出力の弁（PB_AnaOut）：指令開度・実開度（開度信号があるとき）・弁のモード
      const vr = this.rec[String(i.params.outputValve ?? "")];
      if (vr) {
        pub(i.tag, "valveOpen", vr.OutPct);
        pub(i.tag, "valvePos", vr.VAL & 8 ? vr.Pos : null);
        pub(i.tag, "valveMode", vr.MODE & 1 ? "AUT" : "MAN");
      }
      for (const [k, f] of Object.entries(PID_FIELD)) pub(i.tag, k, r[f]);
    }
    for (const i of this.screen.instances) {
      if (this.rec[i.tag] && (this.is(i, "AnalogInput") || this.is(i, "PidController"))) {
        pub(i.tag, "changeLog", (this.changeLogs[i.tag] ?? []).map((e) => ({ ...e })));
      }
    }
    for (const i of this.of("AnalogInput")) {
      // 画面定義にある段だけ出す（無い段は伝送器ブロックで無効にしてある）
      for (const k of LIMIT_KEYS) if (i.params.alarms?.[k]) pub(i.tag, LIMIT_ATTR[k], this.rec[i.tag][AI_FIELD[LIMIT_ATTR[k]]]);
      pub(i.tag, "hysteresis", this.rec[i.tag].Hys);
    }
    for (const i of this.of("PidController")) {
      pub(i.tag, "history", { pv: [...(this.hist[`${i.tag}.pv`] ?? [])], sp: [...(this.hist[`${i.tag}.sp`] ?? [])], mv: [...(this.hist[`${i.tag}.mv`] ?? [])] });
    }
    // 機器ブロックの出力（State：0 off・1 on・2 途中・3 位置不明。VAL bit1 Target）。既存の PLC に無い値（NaN）は null
    const num = (x: number) => (Number.isFinite(x) ? x : null);
    for (const i of this.of("DiscreteDevice")) {
      const r = this.rec[i.tag];
      pub(i.tag, "state", (["off", "on", "transit", "fault"] as const)[r.State] ?? "fault");
      pub(i.tag, "mode", r.MODE & 256 ? "現場" : "遠方");
      pub(i.tag, "interlock", this.interlockOn(i.tag) !== null);
      pub(i.tag, "runHours", num(r.RunHours));
      pub(i.tag, "starts", num(r.Starts));
      pub(i.tag, "target", r.VAL & 2 ? "on" : "off");
      pub(i.tag, "travel", num(r.Travel));
      pub(i.tag, "transitRemaining", num(r.Remain));
    }
    for (const il of this.screen.interlocks ?? []) {
      const s = this.interlockState(il.id);
      if (s) pub(il.id, "state", s);
    }
    for (const i of this.screen.instances) {
      // 調節計には、出力の弁の警報も入れる（フェースプレートで見る）
      const valve = i.template === "PidController" ? String(i.params.outputValve ?? "") : "";
      pub(i.tag, "alarms", this.alarms.filter((a) => a.tag === i.tag || (valve && a.tag === valve)).map((a) => ({ ...a })));
      pub(i.tag, "opeMark", this.opeMarks[i.tag] ?? "");
    }
    return out;
  }

  // ---------- 書く側（H-4：画面は要求を書き、採用は PLC のブロックが決める） ----------

  /** 設定値・パラメーターの変更履歴（直近 20 件） */
  private logChange(tag: string, attr: string, from: number, to: number, by: ChangeBy, note: string | null): void {
    const log = (this.changeLogs[tag] ??= []);
    log.unshift({ time: hhmmss(this.now), attr, from, to, by });
    log.length = Math.min(log.length, 20);
    const sp = this.paramSpecs.get(`${tag}.${attr}`);
    const unit = sp?.unit ? ` ${sp.unit}` : "";
    this.record({ kind: "change", tag, attr, from, to, by, text: `${tag} ${sp?.label ?? attr} ${from} → ${to}${unit}（${BY_LABEL[by] ?? by}${note ? `：${note}` : ""}）` });
  }

  private req(tag: string, item: number, value: number, as: Writer, finish: (r: number) => WriteResult): WritePlan {
    const port = this.ports ? this.ports[tag] : 0;
    if (this.ports && !port) return { kind: "done", result: { ok: false, reason: `${tag} は PLC の受付箱の宛先にありません` } };
    return { kind: "request", req: { tag, port, item, value, writer: WRITER_NO[as], attr: "" }, finish };
  }
  private done(result: WriteResult): WritePlan {
    return { kind: "done", result };
  }
  private refuse(reason: string): WritePlan {
    return this.done({ ok: false, reason });
  }

  /**
   * 画面の書き込みを、その場の答え（断る・PLC に書かない項目）か、受付箱の要求に直す。
   * 画面と同じ検査（checkParam・1 回の変更幅）で理由の分かる文を先に返し、そのうえでブロックの要求の口に渡す（ブロックも検査する：H-7）
   */
  planWrite(ref: AttrRef, value: unknown, as: Writer): WritePlan {
    const plan = this.plan(ref, value, as);
    if (plan.kind === "request") {
      plan.req.attr = ref.attribute;
      const k = `${ref.instance}.${ref.attribute}`;
      if (this.paramSpecs.has(k)) this.pending.set(k, { value: plan.req.value, by: as, at: this.now.getTime() });
    }
    return plan;
  }

  private plan(ref: AttrRef, value: unknown, as: Writer): WritePlan {
    const { instance: tag, attribute: attr } = ref;
    const i = this.inst.get(tag);
    const il = (this.screen.interlocks ?? []).find((x) => x.id === tag);
    const template = i?.template ?? (il ? "Interlock" : undefined);
    if (!template) return this.refuse(`${tag} がありません`);
    if (!canWrite(this.reg.writerOf(template, attr), as)) {
      return this.refuse(`${attr} は${as === "operator" ? "運転員" : as}が書けない項目です`);
    }
    // PLC に書かない項目（Node-RED の中だけ）
    if (attr === "ack") {
      for (const a of this.alarms) {
        if (a.tag === tag && !a.acked) {
          const base = a.kind.replace("（復帰）", "");
          this.record({ kind: "alarm", tag, attr: base, to: "確認", by: as, priority: a.priority, text: `${a.text}（${base}）確認` });
        }
      }
      this.alarms = this.alarms.filter((a) => !(a.tag === tag && a.kind.endsWith("（復帰）")));
      this.alarms.forEach((a) => a.tag === tag && (a.acked = true));
      return this.done({ ok: true });
    }
    if (attr === "opeMark") {
      this.opeMarks[tag] = String(value ?? "");
      return this.done({ ok: true });
    }
    const r = this.rec[tag];
    if (!r) return this.refuse(`${tag} の値がまだ届いていません`);
    if (i && this.is(i, "AnalogInput") && attr in AI_ITEM) return this.planAi(i, r, attr, value, as);
    if (i && this.is(i, "PidController")) return this.planPid(i, r, attr, value, as);
    if (i && this.is(i, "DiscreteDevice") && attr === "command") {
      if (value !== "on" && value !== "off") return this.refuse("不正な指令です");
      return this.req(tag, 1, value === "on" ? 1 : 0, as, (n) =>
        n === 9
          ? { ok: false, reason: `インターロック ${this.interlockOn(tag) ?? ""} 動作中のため操作できません` }
          : answer(n, { 2: COMMON_REASON[2], 4: "このモードでは操作できません", 8: "不正な指令です", 14: "起動条件が揃っていません" }),
      );
    }
    if (il && attr === "resetRequest") {
      return this.req(tag, 1, 1, as, (n) => answer(n, { 2: COMMON_REASON[2], 10: "インターロックは動作していません", 11: "原因が復帰していないためリセットできません" }));
    }
    return this.refuse(`${tag}.${attr} は操作できません`);
  }

  private planAi(i: InstanceDef, r: BlockRecord, attr: string, value: unknown, as: Writer): WritePlan {
    const why = (n: number) => answer(n, COMMON_REASON);
    if (attr === "mode") {
      if (value !== "on" && value !== "outOfService") return this.refuse("不正なモードです");
      return this.req(i.tag, AI_ITEM.mode, value === "on" ? 0 : 1, as, why);
    }
    const n = Number(value);
    const get = (a: string) => (a in AI_FIELD ? r[AI_FIELD[a]] : undefined);
    const reason = checkParam(i, attr, n, get);
    if (reason) return this.refuse(reason);
    return this.req(i.tag, AI_ITEM[attr], n, as, why); // 変更履歴は値が変わったことから取る（trackChanges）
  }

  private planPid(i: InstanceDef, r: BlockRecord, attr: string, value: unknown, as: Writer): WritePlan {
    const tag = i.tag;
    const p = { mode: PID_MODES[r.MODE] ?? "MAN", sp: r.SP, mv: r.MV, pb: r.PB, ti: r.TI, td: r.TD, mvLo: r.MvLo, mvHi: r.MvHi };
    const why = (n: number) =>
      answer(n, {
        2: COMMON_REASON[2], 3: "レンジ外の値です", 4: `${p.mode} 中は変更できません`, 5: `MV は ${p.mvLo}〜${p.mvHi} % で入力してください`,
        6: "カスケードの上位ブロックがありません", 7: "PV が異常（BAD）のため AUT にできません", 8: "不正な値です", 12: COMMON_REASON[12], 13: "MV 下限 < MV 上限 にしてください",
      });
    if (attr === "mode") {
      const m = PID_MODES.indexOf(String(value) as (typeof PID_MODES)[number]);
      if (m < 0) return this.refuse("不正なモードです");
      return this.req(tag, PID_ITEM.mode, m, as, why);
    }
    const n = Number(value);
    if (!Number.isFinite(n)) return this.refuse("数値を入力してください");
    // 1回の変更幅の規制（入力規制。画面側でも止めるが、最終判断は PLC 側：H-7）
    const lim = (i.params.changeLimits ?? {}) as Record<string, { warn: number; max?: number }>;
    const overMax = (k: "sp" | "mv", from: number) => lim[k]?.max !== undefined && Math.abs(n - from) > lim[k].max!;
    if (attr === "sp") {
      if (p.mode === "CAS") return this.refuse("CAS 中は SP を変更できません");
      const pr = this.inst.get(String(i.params.pvSource ?? ""))?.params ?? i.params;
      if (n < pr.rangeLo! || n > pr.rangeHi!) return this.refuse(`SP はレンジ（${pr.rangeLo}〜${pr.rangeHi} ${pr.eu}）内で入力してください`);
      if (overMax("sp", p.sp)) return this.refuse(`1回に変更できる幅（±${lim.sp.max} ${pr.eu}）を超えています`);
      return this.req(tag, PID_ITEM.sp, n, as, why);
    }
    if (attr === "mv") {
      if (p.mode !== "MAN") return this.refuse(`${p.mode} 中は MV を変更できません（MAN で変更可）`);
      if (n < p.mvLo || n > p.mvHi) return this.refuse(`MV は ${p.mvLo}〜${p.mvHi} % で入力してください`);
      if (overMax("mv", p.mv)) return this.refuse(`1回に変更できる幅（±${lim.mv.max} %）を超えています`);
      return this.req(tag, PID_ITEM.mv, n, as, why); // MV は運転操作なので変更履歴には残さない（操作の記録は SOE の役割）
    }
    if (attr in PID_FIELD) {
      const k = attr as keyof typeof PID_FIELD;
      const reason = checkParam(i, attr, n, (a) => (p as Record<string, unknown>)[a]);
      if (reason) return this.refuse(reason);
      return this.req(tag, PID_ITEM[k], n, as, why);
    }
    return this.refuse(`${tag}.${attr} は操作できません`);
  }
}
