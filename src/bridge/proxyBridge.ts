import { PB_AnaMon, PB_BinMon, binMonDefaultCfg, type AnaMonCfg } from "picot-blocks-ref";
import type { AttrRef, InstanceDef, ScreenDef } from "../core/types";
import { BridgeBase, type BridgeOptions, type ModbusWrite, type Out, type Sent, type WordOrder } from "./bridgeBase";
import { PlantView, type BlockRecord, type BlockRecords, type BoxRequest } from "./plantView";
import { anaMonCfgFor, anaMonRecord, binMonRecord } from "./records";

/**
 * 代行モード：既存の PLC・DCS につなぐ（HMI 06 の 12 章、基本設計 LG-1〜8）。
 *
 * - 警報と品質の判定は、PICOT Blocks の JS（PB_AnaMon・PB_BinMon）をここで動かして行う（12.2）。
 *   出てくる記録は標準モードと同じ形なので、画面への直し方（PlantView）は 1 つのまま
 * - 制御はしない。読むのと、許可リストの点に直接書くだけ（LG-4・LG-5：書いた後は読み戻した値が正）
 * - 生存カウンターが無いので、通信断は「読めない」だけで判断する（12.6）
 */

/** 対応表の 1 点（LG-3） */
export interface ProxyPoint {
  tag: string;
  /** 信号の名前（PV・Active・SP・MV・PB・TI・TD・Mode・Run・Open・Closed・Cmd・Trip） */
  signal: string;
  /** 保持レジスタの番号（0 始まり） */
  address: number;
  type: "INT" | "WORD" | "REAL" | "DINT" | "BIT";
  /** type が BIT のときのビットの番号 */
  bit?: number;
  /** 工学値 = 読んだ値 × scale + offset */
  scale?: number;
  offset?: number;
  /** 書き込みを許可する画面の属性（許可リスト。LG-4） */
  write?: string;
}

/** デモの筋書きで書く 1 点（既存の HMI の操作の代わり。許可リストとは別） */
interface DemoWrite {
  address: number;
  type: "INT" | "WORD" | "REAL";
  value: number;
}

export interface ProxyMap {
  mode: "proxy";
  wordOrder: WordOrder;
  points: ProxyPoint[];
  /** デモの筋書き（模擬の PLC だけ） */
  demo?: { scenario?: number; speed?: number; acts?: Record<string, DemoWrite[]> };
}

export class ProxyBridge extends BridgeBase {
  private points: ProxyPoint[];
  private inst: InstanceDef[];
  private ai: Record<string, { fb: PB_AnaMon; cfg: AnaMonCfg }> = {};
  private di: Record<string, { fb: PB_BinMon; cfg: ReturnType<typeof binMonDefaultCfg> }> = {};
  private lastT: number | null = null;
  private scenario = 0;

  constructor(
    private screen: ScreenDef,
    private map: ProxyMap,
    opts: BridgeOptions = {},
  ) {
    super(new PlantView(screen, null, { judgedBy: "node-red" }), map.wordOrder, opts);
    if (map.mode !== "proxy") throw new Error("代行モードの対応表ではない（mode: proxy）");
    this.points = map.points;
    this.inst = screen.instances;
    const reg = this.view.reg;
    for (const i of this.inst) {
      if (!reg.has(i.template)) continue;
      // 工学値をそのまま入れるので、カウント値の範囲 = レンジ（計器故障は 4 mA を下回る値で判定される）
      if (reg.isA(i.template, "AnalogInput")) this.ai[i.tag] = { fb: new PB_AnaMon(), cfg: anaMonCfgFor(i, i.params.rangeLo ?? 0, i.params.rangeHi ?? 100) };
      // 既存の PLC のビットは「動作」で 1（反転・遅延は PLC 側のまま）
      if (reg.isA(i.template, "DigitalInput")) this.di[i.tag] = { fb: new PB_BinMon(), cfg: { ...binMonDefaultCfg(), Invert: false, OnDelay: 0, OffDelay: 0, Inh: 0 } };
    }
  }

  protected readWords(): number[] {
    return this.points.flatMap((p) => (p.type === "REAL" || p.type === "DINT" ? [p.address, p.address + 1] : [p.address]));
  }

  private point(tag: string, signal: string): ProxyPoint | undefined {
    return this.points.find((p) => p.tag === tag && p.signal === signal);
  }

  /** 点の工学値（無ければ NaN） */
  private val(tag: string, signal: string): number {
    const p = this.point(tag, signal);
    if (!p) return NaN;
    if (p.type === "BIT") return (this.decode("WORD", p.address) >> (p.bit ?? 0)) & 1;
    return this.decode(p.type, p.address) * (p.scale ?? 1) + (p.offset ?? 0);
  }

  /** 読んだ値から、標準モードと同じ形の記録を作る。警報・品質は Blocks の JS で判定する */
  records(now: Date): BlockRecords {
    const t = now.getTime();
    const init = this.lastT === null;
    const dt = init ? 0 : Math.min(10, Math.max(0, (t - this.lastT!) / 1000));
    this.lastT = t;
    const rec: BlockRecords = {};
    const reg = this.view.reg;
    for (const [tag, a] of Object.entries(this.ai)) {
      a.fb.call({ In: this.val(tag, "PV"), dt, Init: init }, a.cfg);
      rec[tag] = anaMonRecord(a.fb, a.cfg);
    }
    for (const [tag, d] of Object.entries(this.di)) {
      const input = this.val(tag, "Active") === 1;
      d.fb.call({ In: input, dt, Init: init }, d.cfg);
      rec[tag] = binMonRecord(d.fb, d.cfg, input);
    }
    const none = { STS: 0, ALM: 0, DIAG: 0 };
    for (const i of this.inst) {
      if (!reg.has(i.template)) continue;
      if (reg.isA(i.template, "PidController")) {
        const src = rec[String(i.params.pvSource ?? "")];
        rec[i.tag] = {
          ...none, MODE: this.val(i.tag, "Mode"), VAL: 0, PV: src ? src.PV : NaN,
          SP: this.val(i.tag, "SP"), MV: this.val(i.tag, "MV"), BkSp: NaN,
          PB: this.val(i.tag, "PB"), TI: this.val(i.tag, "TI"), TD: this.val(i.tag, "TD"), MvLo: 0, MvHi: 100,
        };
      } else if (reg.isA(i.template, "DiscreteDevice")) rec[i.tag] = this.device(i);
    }
    for (const il of this.screen.interlocks ?? []) {
      const trip = this.val(il.id, "Trip") === 1;
      if (!this.point(il.id, "Trip")) continue;
      // 原因は C&E 表の行の順。既存の PLC はファーストアウトを持たない
      const cause = il.causes.reduce((w, c, k) => w | ((rec[c.tag]?.VAL ?? 0) & 1 ? 1 << k : 0), 0);
      rec[il.id] = { ...none, MODE: 0, VAL: (trip ? 1 : 0) | (trip && cause === 0 ? 2 : 0), Cause: cause, Raw: cause, Mem: 0, First: 0, FirstNo: 0, FirstTime: 0 };
    }
    return rec;
  }

  /** 機器の状態を指令とアンサーのビットから作る（PB_DevCore の State と同じ番号：0 off・1 on・2 途中・3 位置不明） */
  private device(i: InstanceDef): BlockRecord {
    const cmd = this.val(i.tag, "Cmd");
    const on = this.val(i.tag, this.view.reg.isA(i.template, "Pump") ? "Run" : "Open") === 1;
    const offPt = this.point(i.tag, "Closed");
    const off = offPt ? this.val(i.tag, "Closed") === 1 : !on;
    const want = cmd === 1;
    const state = on && off ? 3 : on ? (want || Number.isNaN(cmd) ? 1 : 2) : off ? (want ? 2 : 0) : 2;
    return {
      STS: 0, MODE: 0, ALM: 0, DIAG: 0, VAL: (want ? 1 : 0) | (want ? 2 : 0), State: state,
      Travel: NaN, Remain: NaN, RunHours: NaN, Starts: NaN, MonTOn: NaN, MonTOff: NaN, StrokeT: NaN, StatT: NaN,
    };
  }

  // ---------- 書く（許可リストの点に直接書き、読み戻す：LG-4・LG-5） ----------

  /** PLC に書かない項目（確認・オペレーションマーク）はいつでも書ける */
  private static LOCAL = ["ack", "opeMark"];

  protected writable(): string[] {
    const w = this.points.filter((p) => p.write).map((p) => `${p.tag}.${p.write}`);
    for (const i of this.inst) for (const a of ProxyBridge.LOCAL) w.push(`${i.tag}.${a}`);
    return w;
  }

  protected precheck(ref: AttrRef): string | null {
    if (ProxyBridge.LOCAL.includes(ref.attribute)) return null;
    return this.points.some((p) => p.tag === ref.instance && p.write === ref.attribute) ? null : "この項目は書き込みを許可していません";
  }

  protected send(q: BoxRequest): Sent | string {
    // 要求の元の属性 → 許可リストの点。値は PlantView が直したもの（指令は on 1・off 0）
    const p = this.points.find((x) => x.tag === q.tag && x.write === q.attr);
    if (!p || p.type === "BIT") return "この項目は書き込みを許可していません";
    const raw = (q.value - (p.offset ?? 0)) / (p.scale ?? 1);
    const writes: ModbusWrite[] = [{ address: p.address, values: this.encode(p.type, raw) }];
    const same = (a: number, b: number) => (p.type === "REAL" ? Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(b)) : a === b);
    return {
      writes,
      check: () => (same(this.val(p.tag, p.signal), q.value) ? 0 : null),
      timeoutReason: "PLC が値を採用しませんでした（読み戻した値が変わりません）",
    };
  }

  // ---------- デモの筋書き（模擬の PLC だけ。既存の HMI の操作の代わり） ----------

  protected demo(out: Out, act: string, value: unknown): void {
    const d = this.map.demo ?? {};
    const bit = (b: number, on: boolean) => {
      this.scenario = on ? this.scenario | b : this.scenario & ~b;
      if (d.scenario !== undefined) out.writes.push({ address: d.scenario, values: [this.scenario] });
    };
    if (act === "heat") bit(1, true);
    else if (act === "cool") bit(1, false);
    else if (act === "fault") bit(2, true);
    else if (act === "repair") bit(2, false);
    else if (act === "speed" && d.speed !== undefined) out.writes.push({ address: d.speed, values: [Math.max(1, Math.min(10, Math.round(Number(value) || 1)))] });
    else if (act === "comm") {
      this.paused = !this.paused;
      if (!this.paused) this.lastReadOk = -Infinity;
      this.refreshStatus(out, this.o.now().getTime());
    } else for (const w of d.acts?.[act] ?? []) out.writes.push({ address: w.address, values: this.encode(w.type, w.value) });
  }
}
