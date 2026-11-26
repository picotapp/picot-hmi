import type { InstanceDef } from "./types";
import type { TemplateRegistry } from "./templates";

/**
 * 調整項目とパラメーターセーブの対象、入力規制（フェーズ2.5 設計 2.2・3.2）。
 * 画面（調整タブ）・データ源（PLC 役のシミュレーター）・パラメーターセーブで同じ規則を使う。
 * 調整項目には警告を出さない。止めるのはあり得ない値だけ。
 */

export const LIMIT_KEYS = ["hh", "h", "l", "ll"] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** 警報設定値の属性名（PLC が採用した値。画面定義の値は初期値） */
export const LIMIT_ATTR: Record<LimitKey, string> = { hh: "limitHH", h: "limitH", l: "limitL", ll: "limitLL" };

export interface ParamSpec {
  attribute: string;
  label: string;
  unit: string;
}

const PID_TUNING: ParamSpec[] = [
  { attribute: "pb", label: "PB（比例帯）", unit: "%" },
  { attribute: "ti", label: "TI（積分時間）", unit: "s" },
  { attribute: "td", label: "TD（微分時間）", unit: "s" },
  { attribute: "mvLo", label: "MV 下限", unit: "%" },
  { attribute: "mvHi", label: "MV 上限", unit: "%" },
];

/** 調整タブに出す項目。DI・ポンプ・弁は無し（調整タブを出さない） */
export function tuningParams(inst: InstanceDef, reg: TemplateRegistry): ParamSpec[] {
  if (!reg.has(inst.template)) return [];
  if (reg.isA(inst.template, "PidController")) return PID_TUNING;
  if (reg.isA(inst.template, "AnalogInput")) {
    const eu = inst.params.eu ?? "";
    const limits = LIMIT_KEYS.filter((k) => inst.params.alarms?.[k]).map((k) => ({ attribute: LIMIT_ATTR[k], label: `警報設定値 ${k.toUpperCase()}`, unit: eu }));
    return [...limits, { attribute: "hysteresis", label: "ヒステリシス", unit: eu }];
  }
  return [];
}

/** パラメーターセーブの対象。調整項目＋SP。モード・MV・運転状態は含めない（復元で機器が動くのを防ぐ） */
export function savedParams(inst: InstanceDef, reg: TemplateRegistry): ParamSpec[] {
  const t = tuningParams(inst, reg);
  if (reg.has(inst.template) && reg.isA(inst.template, "PidController")) {
    return [{ attribute: "sp", label: "SP", unit: inst.params.eu ?? "" }, ...t];
  }
  return t;
}

/**
 * 値を入れてよいか。だめなら理由を返す。
 * get は「その機器の今の値」（他の項目との関係を見るため）。上書きした値を渡せば、まとめて変える場合も検査できる。
 */
export function checkParam(inst: InstanceDef, attribute: string, value: number, get: (attr: string) => unknown): string | null {
  if (!Number.isFinite(value)) return "数値を入力してください";
  const p = inst.params;
  const lo = p.rangeLo ?? 0, hi = p.rangeHi ?? 100, eu = p.eu ?? "";
  const within = (a: number, b: number, u: string) => (value < a || value > b ? `${a}〜${b} ${u} の範囲で入力してください` : null);
  switch (attribute) {
    case "sp":
      return within(lo, hi, eu);
    case "pb":
      return within(1, 1000, "%");
    case "ti":
      return within(0, 10000, "s");
    case "td":
      return within(0, 1000, "s");
    case "mvLo": {
      const hiV = Number(get("mvHi") ?? 100);
      return within(0, 100, "%") ?? (value >= hiV ? `MV 上限（${hiV} %）より小さくしてください` : null);
    }
    case "mvHi": {
      const loV = Number(get("mvLo") ?? 0);
      return within(0, 100, "%") ?? (value <= loV ? `MV 下限（${loV} %）より大きくしてください` : null);
    }
    case "hysteresis":
      return within(0, (hi - lo) * 0.1, eu);
  }
  const key = LIMIT_KEYS.find((k) => LIMIT_ATTR[k] === attribute);
  if (key) {
    const r = within(lo, hi, eu);
    if (r) return r;
    // LL < L < H < HH（画面作成基準 C-5 を運転中にも当てる）
    const order = (["ll", "l", "h", "hh"] as const).filter((k) => p.alarms?.[k]).map((k) => ({ k, v: k === key ? value : Number(get(LIMIT_ATTR[k]) ?? p.alarms![k]!.limit) }));
    for (let i = 1; i < order.length; i++) {
      if (order[i].v <= order[i - 1].v) return `LL < L < H < HH の順になりません（${order[i - 1].k.toUpperCase()} ${order[i - 1].v}、${order[i].k.toUpperCase()} ${order[i].v}）`;
    }
    return null;
  }
  return `${attribute} は調整できる項目ではありません`;
}

/** 画面定義の警報設定値を、PLC が採用した値（limitHH など）で置き換えた params を返す（表示用） */
export function withLiveLimits(params: InstanceDef["params"], get: (attr: string) => unknown): InstanceDef["params"] {
  if (!params.alarms) return params;
  const alarms = { ...params.alarms };
  for (const k of LIMIT_KEYS) {
    const a = alarms[k];
    const v = get(LIMIT_ATTR[k]);
    if (a && typeof v === "number") alarms[k] = { ...a, limit: v };
  }
  return { ...params, alarms };
}
