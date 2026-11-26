/**
 * 設定値（04_設定値.json）の型と、テーマの適用・警報の表示クラス・小数桁の決め方。
 */

export interface AlarmClassRule {
  min: number;
  max: number;
  class: "high" | "medium" | "low" | "log";
  shape: "diamond" | "triangle" | "square" | "none";
  label: string;
}

export interface Settings {
  version: string;
  screen: {
    canvas: { width: number; height: number };
    header: { height: number };
    alarmBanner: { height: number; expandedHeight: number };
    processArea: { x: number; y: number; width: number; height: number; margin: number; grid: number };
    faceplate: { width: number; height: number; y: number };
    maxInstances: number;
    fontMin: number;
  };
  theme: string;
  themes: Record<string, Record<string, string>>;
  color: Record<string, string>;
  alarmClassFromPriority: AlarmClassRule[];
  size: {
    pipeWidth: number;
    signalDash: number[];
    instrumentRadius: number;
    barWidth: number;
    barHeight: number;
    sparkHeight: number;
    fontTag: number;
    fontValue: number;
    fontLabel: number;
  };
  /** 文字の段階（G-8）。無ければ既定値（typo() を使う） */
  typography?: Typography;
  trend: { faceplateMinutes: number; sparkMinutes: number };
  decimalsPercent: number;
  decimalsByRangeWidth: { below: number; decimals: number }[];
}

/** 文字の段階（G-8）：①値（PV は value、SP・MV は valueSub）②名前 ③単位・状態 ④説明 */
export interface Typography {
  value: number;
  valueSub: number;
  name: number;
  unit: number;
  caption: number;
  mono: string;
}

const TYPO_DEFAULT: Typography = { value: 26, valueSub: 20, name: 16, unit: 12, caption: 11, mono: "monospace" };

export function typo(s: Settings): Typography {
  return { ...TYPO_DEFAULT, ...(s.typography ?? {}) };
}

/** テーマを適用した色を返す（note のような説明の項目は無視） */
export function themedColors(s: Settings, theme = s.theme): Record<string, string> {
  const over = Object.fromEntries(Object.entries(s.themes[theme] ?? {}).filter(([k]) => k !== "note"));
  return { ...s.color, ...over };
}

/** 優先度 1〜10 → 表示クラス（基本設計 2.4） */
export function alarmClass(s: Settings, priority: number): AlarmClassRule {
  const r = s.alarmClassFromPriority.find((c) => priority >= c.min && priority <= c.max);
  if (!r) throw new Error(`優先度 ${priority} に対応する表示クラスがありません（1〜10）`);
  return r;
}

/** 小数桁：% は固定、ほかはレンジ幅で決める（画面作成基準 N-2） */
export function decimals(s: Settings, lo: number, hi: number, eu?: string): number {
  if (eu === "%") return s.decimalsPercent;
  const w = Math.abs(hi - lo);
  return (s.decimalsByRangeWidth.find((r) => w < r.below) ?? { decimals: 0 }).decimals;
}

export function formatValue(s: Settings, v: number, lo: number, hi: number, eu?: string): string {
  return v.toFixed(decimals(s, lo, hi, eu));
}
