import type { AttrRef, InstanceDef, Prediction, ScreenDef } from "../core/types";
import { HIST_INTERVAL_S, HIST_POINTS } from "../bridge/plantView";
import { binMonDefaultCfg, pidDefaultCfg, type BinMonCfg, type PidCfg } from "picot-blocks-ref";
import { BlocksPlant, type PlantOptions } from "./blocksPlant";

/**
 * タンク液面制御デモのシミュレーター（PLC の代わり）。
 * Blocks の部品の組み立てと動かし方は BlocksPlant（どんな画面でも同じ）。ここはタンクの物理とデモのシナリオだけ。
 * 実機では Node-RED 経由の PLC（PICOT Blocks の ST）がこの役を担う。
 * ブロックの出力 → 画面の属性と、書き込み → 受付箱の要求は PlantView（Node-RED と同じもの）が行う。
 * ここはブロックの出力を番地の表と同じ項目名の記録にして渡す（records）。
 *
 * 模擬モデル（デモ用の仮の値。実プラントの値ではない）：
 *   液面は 0〜100 %（タンク高さ 5 m に対する割合）で扱う。物理計算だけ m に換算する。
 *   液面 dh/dt = (受入 - 払出) / 断面積、受入 = ポンプ運転かつ遮断弁開で 30 m3/h、
 *   払出 = K × 弁開度 × √液面[m]（開度 45%・液面 50 %＝2.5 m で 30 m3/h になるよう K を決める）
 */

const AREA_M2 = 8;
const HEIGHT_M = 5;
/** 液面 % → m */
const toM = (pct: number) => (pct / 100) * HEIGHT_M;
/** 液面の変化量 m → % */
const dPct = (m: number) => (m / HEIGHT_M) * 100;
const INFLOW_M3H = 30;
const K_OUT = INFLOW_M3H / (0.45 * Math.sqrt(2.5));
/** 液面スイッチ（フロート）が動作する液面と戻る液面。プラント側の機械的な不感帯 */
const LSHH_ON = 92; // %
const LSHH_OFF = 91; // %

/** タンクのシミュレーターの設定（BlocksPlant と同じ） */
export type TankSimOptions = PlantOptions;

export class TankSimulator extends BlocksPlant {
  // プロセスの状態
  private level = 49.6; // %
  private temp = 35.2;
  private heat = false;
  /** LSHH-101 のフロートが上がっているか（プラント側） */
  private lsFloat = false;
  private ltBad = false;
  /** 払い出し弁 LV-101 の実際の開度（%）。指令を毎秒 10 % で追う。固着のあいだは動かない */
  private valvePos = 44.6;
  private valveStuck = false;

  constructor(screen: ScreenDef, opts: TankSimOptions = {}) {
    super(screen, opts);
    this.build();
  }

  /**
   * LSHH-101 のディジタル入力監視（PB_BinMon）。
   * 配線はフェイルセーフの NC（正常で接点が閉、液面が上がると開）なので Invert。ON 遅延 1 s で波立ちのチャタリングを抑える
   */
  protected binMonCfg(i: InstanceDef): BinMonCfg {
    return i.tag === "LSHH-101" ? { ...binMonDefaultCfg(), Invert: true, OnDelay: 1, Inh: 0 } : super.binMonCfg(i);
  }
  protected digitalInput(tag: string): boolean {
    return tag === "LSHH-101" ? !this.lsFloat : false;
  }
  /** 調節計 LIC-101：PLC のプログラムの初期値（正動作：液面が高いほど弁を開く） */
  protected pidCfg(i: InstanceDef): PidCfg {
    const lp = i.params;
    return { ...pidDefaultCfg(), Action: lp.action === "direct" ? 1 : 0, Alg: 0, EuLo: lp.rangeLo ?? 0, EuHi: lp.rangeHi ?? 100, PB: 120, TI: 300, TD: 0, SP: 50, MV: 44.6 };
  }
  protected valvePosition(tag: string): number | null {
    return tag === "LV-101" ? this.valvePos : null;
  }
  protected transmitterFault(tag: string): boolean {
    return tag === "LT-101" && this.ltBad;
  }
  protected processValue(tag: string): number {
    return tag === "LT-101" ? this.level : tag === "TT-101" ? this.temp : this.pressure();
  }

  protected stepProcess(dt: number): void {
    const qin = this.atOn("P-101") && this.atOn("XV-101") ? INFLOW_M3H : 0;
    // 払い出し弁は LV-101（PB_AnaOut）の指令開度を毎秒 10 % で追う。指令は前のスキャンの出力（PLC の AO がプラントに届くのに当たる）
    const cmd = this.aos["LV-101"]?.fb.OutPct ?? this.pid.mv;
    if (!this.valveStuck) this.valvePos += Math.min(10 * dt, Math.max(-10 * dt, cmd - this.valvePos));
    const qout = K_OUT * (this.valvePos / 100) * Math.sqrt(Math.max(toM(this.level), 0));
    this.level = Math.min(100, Math.max(0, this.level + dPct(((qin - qout) / 3600) * dt / AREA_M2)));
    // 温度：一次遅れ
    const target = this.heat ? 66 : 35.2;
    this.temp += (target - this.temp) * (dt / 120);
    // 液面スイッチ：フロート（プラント）→ NC 接点 → PB_BinMon
    if (!this.lsFloat && this.level >= LSHH_ON) this.lsFloat = true;
    if (this.lsFloat && this.level < LSHH_OFF) this.lsFloat = false;
  }

  /** 調節計の今の値（画面の属性の形） */
  private get pid() {
    const c = this.pids["LIC-101"].cfg;
    return {
      mode: (["MAN", "AUT", "CAS"] as const)[c.Mode] ?? "MAN",
      sp: c.SP, mv: c.MV, pb: c.PB, ti: c.TI, td: c.TD, mvLo: c.MvLo, mvHi: c.MvHi,
      prevErr: this.level - c.SP,
    };
  }

  // ---------- 操作前の予測（今の状態を写して先まで模擬する） ----------

  async predict(ref: AttrRef, value: unknown): Promise<Prediction | null> {
    if (ref.instance !== "LIC-101" || ref.attribute !== "sp") return null;
    const sp = Number(value);
    if (!Number.isFinite(sp) || this.ai["LT-101"].fb.Bad) return null;
    const run = (spX: number) => {
      let level = this.level;
      const pid = { ...this.pid, sp: spX };
      const pumpOn = this.atOn("P-101") && this.atOn("XV-101");
      let inflowOn = pumpOn;
      const pv: number[] = [], mv: number[] = [];
      for (let t = 1; t <= HIST_POINTS * HIST_INTERVAL_S; t++) {
        if (level >= LSHH_ON) inflowOn = false; // インターロックで受入が止まる
        const qin = inflowOn ? INFLOW_M3H : 0;
        const qout = K_OUT * (pid.mv / 100) * Math.sqrt(Math.max(toM(level), 0));
        level = Math.min(100, Math.max(0, level + dPct((qin - qout) / 3600 / AREA_M2)));
        if (pid.mode === "AUT") {
          const err = level - pid.sp;
          pid.mv = Math.min(pid.mvHi, Math.max(pid.mvLo, pid.mv + (100 / pid.pb) * (err - pid.prevErr + err / pid.ti)));
          pid.prevErr = err;
        }
        if (t % HIST_INTERVAL_S === 0) {
          pv.push(level);
          mv.push(pid.mv);
        }
      }
      return { pv, mv };
    };
    return { interval: HIST_INTERVAL_S, current: run(this.pid.sp), proposed: run(sp) };
  }

  // ---------- デモ用のシナリオ ----------

  setHeat(on: boolean): void {
    this.heat = on;
  }
  /** 払い出し弁 LV-101 を固着させる（開度の偏差の警報を試す） */
  setValveStuck(on: boolean): void {
    this.valveStuck = on;
  }
  setTransmitterFault(on: boolean): void {
    this.ltBad = on;
    this.refresh(); // 時間を進めずに判定し直す
  }
  /** 払い出し弁を手動で絞り、液面を上げる（インターロックを試す） */
  provokeHighLevel(): void {
    this.request("LIC-101", 1, 0, "operator");
    this.request("LIC-101", 3, 5, "operator");
    this.view.update(this.records(), this.clock);
    this.publishAll();
  }

  // ---------- プロセスの値 ----------

  private pressure(): number {
    const wobble = Math.sin(this.clock.getTime() / 7000) * 0.004;
    if (!this.atOn("P-101")) return 0.02;
    return (this.atOn("XV-101") ? 0.46 : 0.78) + wobble;
  }
}
