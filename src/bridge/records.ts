import { LIMIT_KEYS } from "../core/paramRules";
import type { InstanceDef } from "../core/types";
import { anaMonDefaultCfg, type AnaMonCfg, type PB_AnaMon, type PB_BinMon } from "picot-blocks-ref";
import type { BlockRecord } from "./plantView";

/**
 * Blocks の JS の出力 → 番地の表と同じ項目名の記録（PlantView の入力）。
 * シミュレーター（PLC の代わり）と代行モード（Node-RED が既存の PLC の値を判定：HMI 06 の 12.2）が同じものを使う。
 */

/** 伝送器（PB_AnaMon）の設定を画面定義から作る。画面定義に無い警報の段は無効（Inh）にする */
export function anaMonCfgFor(i: InstanceDef, rawLo: number, rawHi: number): AnaMonCfg {
  const p = i.params;
  const cfg: AnaMonCfg = { ...anaMonDefaultCfg(), RawLo: rawLo, RawHi: rawHi, EuLo: p.rangeLo ?? 0, EuHi: p.rangeHi ?? 100, Hys: p.hysteresis ?? 0, Inh: 0 };
  const name = { hh: "LimHH", h: "LimH", l: "LimL", ll: "LimLL" } as const;
  LIMIT_KEYS.forEach((k, bit) => {
    const a = p.alarms?.[k];
    if (a) cfg[name[k]] = a.limit;
    else cfg.Inh |= 1 << bit;
  });
  return cfg;
}

const head = (f: { STS: number; MODE: number; ALM: number; DIAG: number }) => ({ STS: f.STS, MODE: f.MODE, ALM: f.ALM, DIAG: f.DIAG });
const b = (x: boolean) => (x ? 1 : 0);

/** PB_AnaMon 仕様書 10 章の並び */
export function anaMonRecord(f: PB_AnaMon, c: AnaMonCfg): BlockRecord {
  return { ...head(f), PV: f.PV, mA: f.mA, EuLo: c.EuLo, EuHi: c.EuHi, LimHH: c.LimHH, LimH: c.LimH, LimL: c.LimL, LimLL: c.LimLL, Hys: c.Hys, FilterT: c.FilterT, Inh: c.Inh, SimValue: c.SimValue };
}

/** PB_BinMon 仕様書 10 章の並び（VAL：bit0 Active・1 InAct・2 In） */
export function binMonRecord(f: PB_BinMon, c: { OnDelay: number; OffDelay: number; Inh: number; SimValue: boolean }, input: boolean): BlockRecord {
  return { ...head(f), VAL: b(f.Active) | (b(f.InAct) << 1) | (b(input) << 2), OnDelay: c.OnDelay, OffDelay: c.OffDelay, Inh: c.Inh, SimValue: b(c.SimValue) };
}
