import { MemorySource } from "../core/memorySource";
import type { AttrRef, InstanceDef, ScreenDef, Writer, WriteResult } from "../core/types";
import { HIST_INTERVAL_S, HIST_POINTS, PlantView, WRITER_NO, type BlockRecords } from "../bridge/plantView";
import { anaMonCfgFor, anaMonRecord, binMonRecord } from "../bridge/records";
import {
  PB_AnaMon, PB_AnaOut, PB_BinMon, PB_DevCore, PB_Intlk, PB_Pid, PB_ReqDispatch, newPorts, reqDispatchDefaultCfg, anaOutDefaultCfg, binMonDefaultCfg, devCoreDefaultCfg, intlkDefaultCfg, pidDefaultCfg,
  type AnaMonCfg, type AnaOutCfg, type BinMonCfg, type DevCoreCfg, type IntlkCfg, type PidCfg,
} from "picot-blocks-ref";

/**
 * 画面定義から PICOT Blocks の部品（PLC のプログラムに当たる）を組み立てて動かす土台。
 * 伝送器（PB_AnaMon）・接点（PB_BinMon）・調節計（PB_Pid）・調節弁の出力（PB_AnaOut）・機器（PB_DevCore）・インターロック（PB_Intlk）・受付箱（PB_ReqDispatch）。
 * プロセス（現場の値がどう動くか）は子クラスが決める：タンクのデモ（TankSimulator）と、どんな画面でも動く簡単な模擬（GenericSimulator）。
 * 基本設計 H-1 のとおり、警報判定・PID・インターロックはここ（PLC 側）で行い、画面は表示だけをする。
 */

/** AI ユニットのカウント値の範囲（4〜20 mA → 0〜32000） */
export const RAW_HI = 32000;
/** 計器故障で伝送器が出す電流（下側のバーンアウト） */
export const BURNOUT_MA = 3.2;
const PUMP_START_S = 2;
const VALVE_STROKE_S = 6;

/** 伝送器。cfg は PLC のプログラムが保持する設定に当たる */
export type Ai = { fb: PB_AnaMon; cfg: AnaMonCfg; inp: number };
/** 接点。input は配線のままの値 */
export type Di = { fb: PB_BinMon; cfg: BinMonCfg; input: boolean };
/** 調節計。pv は PV を取る伝送器のタグ */
export type Pid = { fb: PB_Pid; cfg: PidCfg; pv: string };
/** 調節弁の出力。pid は MV を受ける調節計のタグ（画面定義の調節計の params.outputValve が弁のタグ） */
export type Ao = { fb: PB_AnaOut; cfg: AnaOutCfg; pid: string };
/** ポンプ・弁。x はプラント側の実際の位置（0 = 停止・閉、1 = 運転・開）。DO に向かってストローク時間で動き、端に着くとアンサーバックが入る */
export type Dev = { fb: PB_DevCore; cfg: DevCoreCfg; x: number; strokeS: number; isPump: boolean };

/** 受付箱に入った 1 件の記録（PLC と HMI の対比のページで、画面の操作が PLC にどう届いたかを見せる） */
export interface RequestLogEntry {
  /** PLC の時計 */
  time: Date;
  tag: string;
  /** 口の番号（BoxTag） */
  port: number;
  item: number;
  value: number;
  /** 1 運転員・2 エンジニア・3 プログラム */
  writer: number;
  /** 結果の番号（0 受け付け） */
  result: number;
}

/** 受付箱の今の値（番地表の $system の行と同じ名前） */
export interface BoxRecord {
  Alive: number;
  BoxSeq: number;
  BoxTag: number;
  BoxItem: number;
  BoxValue: number;
  BoxWriter: number;
  BoxAck: number;
  BoxResult: number;
}

const REQUEST_LOG_MAX = 20;

export interface PlantOptions {
  /** 実時間 1 秒あたりに進める模擬時間（秒） */
  speed?: number;
  /** 模擬時計の開始時刻 */
  start?: Date;
}

export abstract class BlocksPlant extends MemorySource {
  protected inst: Map<string, InstanceDef>;
  protected clock: Date;
  speed: number;
  protected ai: Record<string, Ai> = {};
  protected di: Record<string, Di> = {};
  protected pids: Record<string, Pid> = {};
  protected devs: Record<string, Dev> = {};
  /** 調節弁の出力。キーは弁のタグ */
  protected aos: Record<string, Ao> = {};
  /** 調節計のタグ → その出力の弁のタグ */
  private aoOfPid: Record<string, string> = {};
  /** インターロック。原因は C&E 表の行の順に In1〜In8 */
  protected ilb: Record<string, { fb: PB_Intlk; cfg: IntlkCfg }> = {};
  /**
   * 受付箱。画面の書き込みは Node-RED と同じく受付箱に 1 件書き、宛先のブロックの口（ports）に振り分けてもらう。
   * 口の番号（portNo）は対応表の「タグ → 番号」に当たる
   */
  private disp = new PB_ReqDispatch();
  private dispCfg = reqDispatchDefaultCfg();
  private ports = newPorts();
  private box = { BoxSeq: 0, BoxTag: 0, BoxItem: 0, BoxValue: 0, BoxWriter: 0 };
  private portNo: Record<string, number> = {};
  /** 宛先のブロックを 1 回呼ぶ（口の要求を渡し、返事を口に写す） */
  protected callers: Record<string, (dt: number, init?: boolean) => void> = {};
  private histTimer = 0;
  private reqLog: RequestLogEntry[] = [];
  /** ブロックの出力 → 画面の属性、書き込み → 要求（Node-RED と同じもの）。警報の一覧・変更履歴・トレンドも持つ */
  protected view: PlantView;
  get reg() {
    return this.view.reg;
  }

  constructor(protected screen: ScreenDef, opts: PlantOptions = {}) {
    super();
    this.inst = new Map(screen.instances.map((i) => [i.tag, i]));
    this.view = new PlantView(screen, this.portNo);
    this.clock = opts.start ?? new Date(2026, 10, 22, 14, 30, 0);
    this.speed = opts.speed ?? 1;
  }

  // ---------- 子クラスが決めること ----------

  /** 現場の値（工業単位）。伝送器の入力になる */
  protected abstract processValue(tag: string): number;
  /** 接点の配線のままの値 */
  protected abstract digitalInput(tag: string): boolean;
  /** プロセスを dt 秒進める（ブロックを呼ぶ前） */
  protected abstract stepProcess(dt: number): void;
  /** 調節弁の実際の開度（%、ポジショナーの開度信号）。null なら開度信号が無い（PB_AnaOut の PosUse = FALSE） */
  protected valvePosition(_tag: string): number | null {
    return null;
  }
  /** 伝送器が故障しているか（下側のバーンアウトを出す） */
  protected transmitterFault(_tag: string): boolean {
    return false;
  }
  protected binMonCfg(_i: InstanceDef): BinMonCfg {
    return { ...binMonDefaultCfg(), Inh: 0 };
  }
  /** 調節計の設定と起動時の SP・MV（画面定義の params.initial。無ければ SP はレンジの中ほど） */
  protected pidCfg(i: InstanceDef): PidCfg {
    const p = i.params;
    const src = this.inst.get(String(p.pvSource ?? ""))?.params ?? {};
    const lo = Number(p.rangeLo ?? src.rangeLo ?? 0), hi = Number(p.rangeHi ?? src.rangeHi ?? 100);
    const init = (p.initial ?? {}) as { sp?: number; mv?: number; pb?: number; ti?: number; td?: number };
    return { ...pidDefaultCfg(), Action: p.action === "direct" ? 1 : 0, Alg: 0, EuLo: lo, EuHi: hi, PB: init.pb ?? 100, TI: init.ti ?? 60, TD: init.td ?? 0, SP: init.sp ?? (lo + hi) / 2, MV: init.mv ?? 50 };
  }
  /** 起動時に自動（AUT）にするか */
  protected pidStartsAuto(i: InstanceDef): boolean {
    return (i.params.initial as { mode?: string } | undefined)?.mode !== "MAN";
  }

  // ---------- 組み立て（子クラスのコンストラクターの最後に呼ぶ） ----------

  protected build(): void {
    const s = this.screen;
    this.disp.call({ ...this.box, dt: 0, Init: true }, this.dispCfg, this.ports);
    for (const i of s.instances) {
      if (!this.reg.has(i.template) || !this.reg.isA(i.template, "DiscreteDevice")) continue;
      const isPump = this.reg.isA(i.template, "Pump");
      const stroke = typeof i.params.strokeTime === "number" ? i.params.strokeTime : isPump ? PUMP_START_S : VALVE_STROKE_S;
      // インターロックで開ける・起動する機器は、安全側が on
      const tripOn = (s.interlocks ?? []).some((il) => il.actions.some((a) => a.tag === i.tag && (a.action === "open" || a.action === "start")));
      // ポンプは「運転中」のアンサーだけで、現場で起動したら運転に合わせる。弁は開・閉の両方で、アンサーで勝手に開けない（Blocks 13 章 論点 7）
      const cfg: DevCoreCfg = {
        ...devCoreDefaultCfg(),
        FbCfg: isPump ? 1 : 3,
        FbTrack: isPump,
        SafeState: tripOn || i.params.failAction === "open" ? 1 : 0,
        FaultAct: i.params.failAction === "close" || i.params.failAction === "stop" ? 1 : 0,
        StrokeT: stroke,
        RunHours: isPump ? 12_840 : 9_310,
        Starts: isPump ? 431 : 126,
      };
      const d: Dev = { fb: new PB_DevCore(), cfg, x: 1, strokeS: stroke, isPump };
      this.devs[i.tag] = d;
      this.addPort(i.tag, d.fb, (dt, init) => d.fb.call({ ...this.devIn(i.tag), ...this.portIn(i.tag), dt, Init: init }, cfg));
      // 電源投入（Init）で目標は安全側になるので、運転・開の状態から始めるために、続けて運転員の指令を 1 件入れる
      this.callers[i.tag](0, true);
      this.request(i.tag, 1, 1, "operator");
    }
    for (const i of s.instances) {
      if (!this.reg.has(i.template) || !this.reg.isA(i.template, "AnalogInput")) continue;
      const cfg = anaMonCfgFor(i, 0, RAW_HI);
      const a: Ai = { fb: new PB_AnaMon(), cfg, inp: 0 };
      this.ai[i.tag] = a;
      this.addPort(i.tag, a.fb, (dt, init) => a.fb.call({ In: a.inp, ...this.portIn(i.tag), dt, Init: init }, cfg));
    }
    this.scanTransmitters(0, true);
    for (const i of s.instances) {
      if (!this.reg.has(i.template) || !this.reg.isA(i.template, "DigitalInput")) continue;
      const d: Di = { fb: new PB_BinMon(), cfg: this.binMonCfg(i), input: false };
      this.di[i.tag] = d;
      this.addPort(i.tag, d.fb, (dt, init) => {
        d.input = this.digitalInput(i.tag);
        d.fb.call({ In: d.input, ...this.portIn(i.tag), dt, Init: init }, d.cfg);
      });
      this.callers[i.tag](0, true);
    }
    // 調節計：基本形 PID・速度形。電源投入（Init）では MAN になるので、続けて AUT にする
    for (const i of s.instances) {
      if (i.template !== "PidController") continue;
      const p: Pid = { fb: new PB_Pid(), cfg: this.pidCfg(i), pv: String(i.params.pvSource ?? "") };
      this.pids[i.tag] = p;
      this.addPort(i.tag, p.fb, (dt, init) => {
        const src = this.ai[p.pv]?.fb;
        // 出力の弁があれば、その戻り信号で追従する（Blocks PB_AnaOut 5 章：TrkOn ← NOT BkOk、TrkVal ← BkVal）。戻り信号は前のスキャンの値
        const ao = this.aos[this.aoOfPid[i.tag]]?.fb;
        p.fb.call({ PV: src?.PV ?? 0, PvBad: src ? src.Bad : true, TrkOn: ao ? !ao.BkOk : false, TrkVal: ao?.BkVal ?? 0, ...this.portIn(i.tag), dt, Init: init }, p.cfg);
      });
      this.callers[i.tag](0, true);
      if (this.pidStartsAuto(i)) this.request(i.tag, 1, 1, "operator");
    }
    // インターロック：リセット方式・権限・ファーストアウトは C&E 表（画面定義の interlocks）から
    for (const il of s.interlocks ?? []) {
      const cfg: IntlkCfg = { ...intlkDefaultCfg(), ResetMode: il.reset.mode === "auto" ? 1 : 0, ResetBy: il.reset.by === "engineer" ? 2 : 1, FoEn: il.firstOut };
      il.causes.slice(0, 8).forEach((c, k) => (cfg.Delay[k] = c.delay ?? 0));
      const b = { fb: new PB_Intlk(), cfg };
      this.ilb[il.id] = b;
      this.addPort(il.id, b.fb, (dt, init) => b.fb.call({ ...this.ilIn(il.id), ...this.portIn(il.id), dt, Init: init }, cfg));
      this.callers[il.id](0, true);
    }
    // 調節弁の出力：調節計の params.outputValve。口の番号はインターロックの後（今までの番号を変えない）
    for (const i of s.instances) {
      if (i.template !== "PidController" || typeof i.params.outputValve !== "string") continue;
      const tag = i.params.outputValve;
      const cfg: AnaOutCfg = { ...anaOutDefaultCfg(), SafePct: i.params.failAction === "open" ? 100 : 0, PosUse: this.valvePosition(tag) !== null };
      const a: Ao = { fb: new PB_AnaOut(), cfg, pid: i.tag };
      this.aos[tag] = a;
      this.aoOfPid[i.tag] = tag;
      this.addPort(tag, a.fb, (dt, init) => {
        const pos = this.valvePosition(tag);
        a.fb.call({ In: this.pids[i.tag].fb.MV, Safe: this.interlockOn(tag) !== null, PosIn: pos === null ? 0 : (pos / 100) * RAW_HI, ...this.portIn(tag), dt, Init: init }, cfg);
      });
      this.callers[tag](0, true);
    }
    this.view.update(this.records(), this.clock);
    // 履歴は定常状態で埋めておく（起動直後からトレンドが出るように）
    for (let k = 0; k < HIST_POINTS; k++) this.view.sampleHistory();
    // 起動時の指令（運転・AUT にする）は記録に残さない
    this.reqLog = [];
    this.publishAll();
  }

  // ---------- 時間を進める ----------

  /** 実時間 dtReal 秒ぶん進める（内部では 1 秒刻み） */
  tick(dtReal: number): void {
    let left = dtReal * this.speed;
    while (left > 0) {
      const dt = Math.min(1, left);
      this.step(dt);
      left -= dt;
    }
    this.publishAll();
  }

  private step(dt: number): void {
    this.clock = new Date(this.clock.getTime() + dt * 1000);
    this.stepProcess(dt);
    // 受付箱（毎スキャン呼ぶ。書き込みが無ければ何もしない。生存カウンターが進む）
    this.disp.call({ ...this.box, dt }, this.dispCfg, this.ports);
    for (const tag of Object.keys(this.di)) this.callers[tag](dt);
    // 伝送器 → PID の順に呼ぶ（Blocks J-1：上流から下流へ）。PV 異常で MAN に落ちるのはブロックが行う
    this.scanTransmitters(dt);
    for (const tag of Object.keys(this.pids)) this.callers[tag](dt);
    // 調節計 → 出力の順（Blocks PB_AnaOut 5 章。戻り信号は 1 スキャン遅れて調節計に届く）
    for (const tag of Object.keys(this.aos)) this.callers[tag](dt);
    // インターロック → 機器の順に呼ぶ（Blocks PB_Intlk 12 章：トリップを同じスキャンで機器に届ける）
    for (const id of Object.keys(this.ilb)) this.callers[id](dt);
    // 機器：PB_DevCore → プラント（DO に向かってストローク時間で動く。動いた位置は次のスキャンのアンサーになる）
    for (const [tag, d] of Object.entries(this.devs)) {
      this.callers[tag](dt);
      const to = d.fb.Out ? 1 : 0;
      const step = d.strokeS > 0 ? dt / d.strokeS : 1;
      if (to > d.x) d.x = Math.min(1, d.x + step);
      else if (to < d.x) d.x = Math.max(0, d.x - step);
      if (Math.abs(d.x - to) < 1e-9) d.x = to;
    }
    this.view.update(this.records(), this.clock);
    this.histTimer += dt;
    if (this.histTimer >= HIST_INTERVAL_S) {
      this.histTimer = 0;
      this.view.sampleHistory();
    }
  }

  // ---------- インターロック（C&E表どおり。PLC 側の要件 IL-P1、IL-P2） ----------

  /** 原因が成り立っているか。接点の「動作」はブロックの出力、それ以外は警報（HH・LL・故障など）が出ているか */
  protected causeActive(c: { tag: string; condition: string }): boolean {
    if (c.condition === "active" && this.di[c.tag]) return this.di[c.tag].fb.Active;
    return this.view.alarms.some((a) => a.tag === c.tag && (a.kind.toLowerCase() === c.condition || (c.condition === "bad" && a.kind === "故障")) && !a.kind.includes("復帰"));
  }

  /** インターロックの入力：C&E 表の原因の行の順に In1〜In8、時刻は PLC の時計の秒 */
  private ilIn(id: string) {
    const il = (this.screen.interlocks ?? []).find((x) => x.id === id)!;
    const inp: Record<string, boolean | number> = { Now: Math.floor(this.clock.getTime() / 1000) };
    il.causes.slice(0, 8).forEach((c, k) => (inp[`In${k + 1}`] = this.causeActive(c)));
    return inp;
  }

  protected interlockOn(tag: string): string | null {
    for (const il of this.screen.interlocks ?? []) {
      if (this.ilb[il.id]?.fb.Trip && il.actions.some((a) => a.tag === tag)) return il.id;
    }
    return null;
  }

  /** 機器の入力：アンサーバック（プラントの位置が端に着いたら入る）とインターロック */
  protected devIn(tag: string) {
    const d = this.devs[tag];
    return { FbOn: d.x >= 1, FbOff: d.x <= 0, Intlk: this.interlockOn(tag) !== null, Perm: true, Local: false };
  }

  /** プラントの機器が運転・全開か */
  protected atOn(tag: string): boolean {
    return (this.devs[tag]?.x ?? 0) >= 1;
  }

  // ---------- 受付箱（PB_ReqDispatch） ----------

  /** 宛先のブロックに口の番号を振り、呼び方を登録する（対応表と呼び出しコードを作るのに当たる） */
  private addPort(tag: string, fb: { AckSeq: number; Result: number }, call: (dt: number, init: boolean) => void): void {
    const n = Object.keys(this.portNo).length + 1;
    this.portNo[tag] = n;
    this.callers[tag] = (dt, init = false) => {
      call(dt, init);
      const p = this.ports[n - 1];
      p.AckSeq = fb.AckSeq;
      p.Result = fb.Result;
    };
  }

  /** 宛先のブロックの要求の口の入力（口の値をそのまま渡す） */
  private portIn(tag: string) {
    const p = this.ports[this.portNo[tag] - 1];
    return { ReqSeq: p.Seq, ReqItem: p.Item, ReqValue: p.Value, ReqWriter: p.Writer };
  }

  /**
   * Node-RED がするように受付箱に 1 件書き、返事が来るまでスキャンして結果の番号を返す。
   * 時間を進めないよう dt = 0 で、受付箱と宛先だけを呼ぶ（受付箱 → 宛先 → 受付箱の 2 スキャン。仕様書 12 章）
   */
  protected request(tag: string, item: number, value: number, as: Writer | number): number {
    const b = this.box;
    Object.assign(b, { BoxTag: this.portNo[tag] ?? 0, BoxItem: item, BoxValue: value, BoxWriter: typeof as === "number" ? as : WRITER_NO[as], BoxSeq: b.BoxSeq >= 32767 ? 1 : b.BoxSeq + 1 });
    let result = 16; // 返事が来ない（ブロックが応答しない）
    for (let k = 0; k < 3; k++) {
      this.disp.call({ ...b, dt: 0 }, this.dispCfg, this.ports);
      if (this.disp.BoxAck === b.BoxSeq) {
        result = this.disp.BoxResult;
        break;
      }
      this.callers[tag]?.(0);
    }
    // PLC は調節計の後に出力のブロックを呼ぶので、要求で変わった MV は同じスキャンで弁に届く。ここでも続けて呼ぶ（時間は進めない）
    const ao = this.aoOfPid[tag];
    if (ao) this.callers[ao](0);
    this.reqLog.unshift({ time: this.clock, tag, port: b.BoxTag, item, value, writer: b.BoxWriter, result });
    if (this.reqLog.length > REQUEST_LOG_MAX) this.reqLog.length = REQUEST_LOG_MAX;
    return result;
  }

  /** 受付箱の今の値（Node-RED が読み書きする番地 1024〜 に当たる） */
  boxRecord(): BoxRecord {
    const b = this.box, d = this.disp;
    return { Alive: d.Alive, BoxSeq: b.BoxSeq, BoxTag: b.BoxTag, BoxItem: b.BoxItem, BoxValue: b.BoxValue, BoxWriter: b.BoxWriter, BoxAck: d.BoxAck, BoxResult: d.BoxResult };
  }

  /** 受付箱に入った要求の記録（新しい順、最大 20 件） */
  requestLog(): readonly RequestLogEntry[] {
    return this.reqLog;
  }

  /** タグの口の番号（受付箱の BoxTag。無ければ 0） */
  portOf(tag: string): number {
    return this.portNo[tag] ?? 0;
  }

  // ---------- 伝送器 ----------

  /** 現場の値 → AI ユニットのカウント値。故障のときは下側のバーンアウト（3.2 mA） */
  private rawOf(tag: string, cfg: AnaMonCfg): number {
    if (this.transmitterFault(tag)) return ((BURNOUT_MA - 4) / 16) * RAW_HI;
    return ((this.processValue(tag) - cfg.EuLo) / (cfg.EuHi - cfg.EuLo)) * RAW_HI;
  }

  /** 全伝送器を 1 スキャン動かす。dt = 0 は時間を進めずに判定だけし直す */
  protected scanTransmitters(dt: number, init = false): void {
    for (const [tag, a] of Object.entries(this.ai)) {
      a.inp = this.rawOf(tag, a.cfg);
      this.callers[tag](dt, init);
    }
  }

  /** 時間を進めずに判定し直して画面に出す（模擬の値を変えたとき） */
  protected refresh(): void {
    for (const tag of Object.keys(this.di)) this.callers[tag](0);
    this.scanTransmitters(0);
    this.view.update(this.records(), this.clock);
    this.publishAll();
  }

  // ---------- 書き込み要求（H-4：画面は要求を書き、採用はここで決める） ----------

  async write(ref: AttrRef, value: unknown, as: Writer): Promise<WriteResult> {
    if (this.status !== "connected") return { ok: false, reason: "通信断のため操作できません" };
    const plan = this.view.planWrite(ref, value, as);
    if (plan.kind === "done") {
      if (plan.result.ok) this.publishAll();
      return plan.result;
    }
    // Node-RED と同じく受付箱に 1 件書き、返事の番号を文にする
    const { tag, item, value: v, writer } = plan.req;
    const n = this.request(tag, item, v, writer);
    this.view.update(this.records(), this.clock);
    const r = plan.finish(n);
    if (r.ok) this.publishAll();
    return r;
  }

  // ---------- 値の公開 ----------

  /** ブロックの出力を、番地の表（projects/tank/node-red/tank-blocks.json）と同じ項目名の記録にする（ST の写しと同じ並び） */
  records(): BlockRecords {
    const b = (x: boolean) => (x ? 1 : 0);
    const rec: BlockRecords = {};
    const head = (f: { STS: number; MODE: number; ALM: number; DIAG: number }) => ({ STS: f.STS, MODE: f.MODE, ALM: f.ALM, DIAG: f.DIAG });
    for (const [tag, a] of Object.entries(this.ai)) rec[tag] = anaMonRecord(a.fb, a.cfg);
    for (const [tag, d] of Object.entries(this.di)) rec[tag] = binMonRecord(d.fb, d.cfg, d.input);
    for (const [tag, d] of Object.entries(this.devs)) {
      const { fb: f, cfg: c } = d;
      const i = this.devIn(tag);
      const val = [f.Out, f.Target, f.State === 1, f.State === 0, i.FbOn, i.Intlk, i.Perm, i.FbOff].reduce((w, x, k) => w | (b(!!x) << k), 0);
      rec[tag] = { ...head(f), VAL: val, State: f.State, Travel: f.Travel, Remain: f.Remain, RunHours: c.RunHours, Starts: c.Starts, MonTOn: c.MonTOn, MonTOff: c.MonTOff, StrokeT: c.StrokeT, StatT: c.StatT };
    }
    for (const [tag, { fb: f, cfg: c, pv }] of Object.entries(this.pids)) {
      rec[tag] = { ...head(f), VAL: b(f.BkCas) | (b((f.DIAG & 8) !== 0) << 1) | (b((f.DIAG & 4) !== 0) << 2), PV: this.ai[pv]?.fb.PV ?? 0, SP: f.SP, MV: f.MV, BkSp: f.BkSp, PB: c.PB, TI: c.TI, TD: c.TD, MvLo: c.MvLo, MvHi: c.MvHi };
    }
    // PB_AnaOut 仕様書 11 章（VAL：bit0 BkOk・1 安全側・2 Act・3 PosUse）
    for (const [tag, { fb: f, cfg: c, pid }] of Object.entries(this.aos)) {
      rec[tag] = {
        ...head(f), VAL: b(f.BkOk) | (b((f.DIAG & 4) !== 0) << 1) | (b(c.Act === 1) << 2) | (b(c.PosUse) << 3),
        In: this.pids[pid]?.fb.MV ?? 0, OutPct: f.OutPct, Pos: f.Pos, Dev: f.Dev, mA: f.mA, DevLim: c.DevLim, DevHys: c.DevHys, DevT: c.DevT, SafePct: c.SafePct,
      };
    }
    for (const [id, { fb: f, cfg: c }] of Object.entries(this.ilb)) {
      rec[id] = {
        ...head(f), VAL: b(f.Trip) | (b(f.ResetReady) << 1) | (b(c.ResetMode === 1) << 2) | (b(c.FoEn) << 3) | (c.ResetBy << 4),
        Cause: f.Cause, Raw: f.Raw, Mem: f.Mem, First: f.First, FirstNo: f.FirstNo, FirstTime: f.FirstTime,
        ...Object.fromEntries(c.Delay.slice(0, 8).map((x, k) => [`Delay${k + 1}`, x])),
      };
    }
    return rec;
  }

  protected publishAll(): void {
    const now = this.clock.getTime();
    for (const [i, a, v] of this.view.attributes()) this.publish(i, a, v, now);
  }
}
