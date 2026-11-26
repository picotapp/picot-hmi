import type { InstanceDef, ScreenDef } from "../core/types";
import { BlocksPlant, type PlantOptions } from "./blocksPlant";

/**
 * どんな画面定義でも動く簡単な模擬（HMI 08 の 3.4）。AI が作った画面を「そのまま動く」と確かめるのに使う。
 * 警報・PID・インターロックの判定はタンクのデモと同じ Blocks の部品（BlocksPlant）。プロセスの動きだけをごく簡単にする：
 *   - PID の PV：出力（MV）に一次遅れでついていく。起動時の SP・MV でつり合う。
 *     逆動作の調節計（PV が上がると MV を下げる：加熱・圧力の供給側など）は MV を上げると PV が上がるプロセス、
 *     正動作（液面の払い出し・ベントなど）は MV を上げると PV が下がるプロセスとする
 *   - それ以外のアナログ入力：警報の範囲の内側（正常範囲）の中ほどで、ゆっくり揺れる
 *   - 接点：ふだんは非動作
 *   - ポンプ・弁：指令どおりにストローク時間で動く（流れは模擬しない）
 * 画面の「値を動かす」操作（setValue・setDigital・setFault）で、警報やインターロックを起こせる。
 */

/** PV が MV についていく時定数（s） */
const TAU_S = 30;
/** 揺れの大きさ（レンジに対する割合）と周期（s） */
const WOBBLE = 0.005;
const WOBBLE_PERIOD_S = 90;

export class GenericSimulator extends BlocksPlant {
  /** 現場の値（工業単位） */
  private pv: Record<string, number> = {};
  /** 揺れの中心（工業単位） */
  private base: Record<string, number> = {};
  /** 人が決めた値（「値を動かす」）。あるあいだはその値に向かって動く */
  private forced: Record<string, number | undefined> = {};
  private faults = new Set<string>();
  private contacts: Record<string, boolean> = {};
  /** PV のタグ → その PV を制御する調節計（起動時の MV・プロセスの向き） */
  private loops: Record<string, { pid: string; mv0: number; sp0: number; gain: number }> = {};
  private t = 0;

  constructor(screen: ScreenDef, opts: PlantOptions = {}) {
    super(screen, opts);
    for (const i of screen.instances) {
      if (i.template === "AnalogInput") this.base[i.tag] = this.pv[i.tag] = normalValue(i);
    }
    for (const i of screen.instances) {
      if (i.template !== "PidController") continue;
      const src = String(i.params.pvSource ?? "");
      if (!(src in this.base)) continue;
      const cfg = this.pidCfg(i);
      const span = cfg.EuHi - cfg.EuLo;
      // MV 1 % でレンジの 1 % 動く。正動作の調節計のプロセスは向きが逆
      this.loops[src] = { pid: i.tag, mv0: cfg.MV, sp0: cfg.SP, gain: (i.params.action === "direct" ? -1 : 1) * (span / 100) };
      this.base[src] = this.pv[src] = cfg.SP;
    }
    this.build();
  }

  // ---------- 画面の「値を動かす」 ----------

  /** アナログ入力の現場の値を決める（undefined でふだんの動きに戻す） */
  setValue(tag: string, value: number | undefined): void {
    this.forced[tag] = value;
    if (value !== undefined) this.pv[tag] = value;
    this.refresh();
  }
  /** 接点を動作・非動作にする */
  setDigital(tag: string, on: boolean): void {
    this.contacts[tag] = on;
    this.refresh();
  }
  /** 伝送器を故障（下側のバーンアウト）にする・直す */
  setFault(tag: string, on: boolean): void {
    if (on) this.faults.add(tag);
    else this.faults.delete(tag);
    this.refresh();
  }
  /** 今の現場の値（つまみの位置に使う） */
  valueOf(tag: string): number | undefined {
    return this.pv[tag];
  }

  // ---------- BlocksPlant に渡すもの ----------

  protected processValue(tag: string): number {
    return this.pv[tag] ?? 0;
  }
  protected digitalInput(tag: string): boolean {
    return !!this.contacts[tag];
  }
  protected transmitterFault(tag: string): boolean {
    return this.faults.has(tag);
  }

  protected stepProcess(dt: number): void {
    this.t += dt;
    for (const tag of Object.keys(this.pv)) {
      const f = this.forced[tag];
      const a = this.ai[tag];
      const span = a ? a.cfg.EuHi - a.cfg.EuLo : 100;
      let target: number;
      if (f !== undefined) target = f;
      else {
        const loop = this.loops[tag];
        const mv = loop ? this.pids[loop.pid]?.fb.MV ?? loop.mv0 : 0;
        target = loop ? loop.sp0 + loop.gain * (mv - loop.mv0) : this.base[tag];
        target += Math.sin((2 * Math.PI * this.t) / WOBBLE_PERIOD_S + tag.length) * WOBBLE * span;
      }
      this.pv[tag] += (target - this.pv[tag]) * Math.min(1, dt / (f !== undefined ? 3 : TAU_S));
    }
  }
}

/** ふだんの値：警報の範囲の内側（正常範囲）の中ほど。警報が無ければレンジの中ほど */
export function normalValue(i: InstanceDef): number {
  const p = i.params;
  const lo = Number(p.rangeLo ?? 0), hi = Number(p.rangeHi ?? 100);
  const al = p.alarms ?? {};
  const low = Math.max(lo, ...[al.l?.limit, al.ll?.limit].filter((x): x is number => typeof x === "number"));
  const high = Math.min(hi, ...[al.h?.limit, al.hh?.limit].filter((x): x is number => typeof x === "number"));
  return low < high ? (low + high) / 2 : (lo + hi) / 2;
}
