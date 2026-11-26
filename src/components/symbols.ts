import { svg, type SVGTemplateResult } from "lit";
import type { AlarmEntry, AlarmLimit, InstanceDef } from "../core/types";
import { alarmClass, formatValue, typo, type Settings } from "../core/settings";

/**
 * 画面の部品の描画関数（SVG）。画面作成基準 §4・§5・§5.1 の見た目を実装する。
 * 色・寸法はすべて設定値から取る（ここに色の値を書かない）。
 */
export interface DrawCtx {
  s: Settings;
  c: Record<string, string>;
  stale: boolean;
}

type Limits = Partial<Record<"hh" | "h" | "l" | "ll", AlarmLimit>>;
const KEYS = ["ll", "l", "h", "hh"] as const;

/** 文字列のおおよその幅（全角 13、半角 8） */
export const textWidth = (t: string, half = 8, full = 13) => [...t].reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? full : half), 0);

/** 警報マーク：表示クラスごとに色・形・数字（S-3、S-4）。未確認は塗り、確認済みは枠 */
export function alarmMark(ctx: DrawCtx, x: number, y: number, a?: Pick<AlarmEntry, "priority" | "acked">): SVGTemplateResult | null {
  if (!a) return null;
  const cls = alarmClass(ctx.s, a.priority);
  if (cls.shape === "none") return null;
  const col = { high: ctx.c.alarmHigh, medium: ctx.c.alarmMedium, low: ctx.c.alarmLow, log: ctx.c.textSub }[cls.class];
  const fill = a.acked ? ctx.c.panel : col;
  const txt = a.acked ? col : "#fff";
  const shape =
    cls.shape === "diamond"
      ? svg`<polygon points="${x},${y - 15} ${x + 15},${y} ${x},${y + 15} ${x - 15},${y}" fill=${fill} stroke=${col} stroke-width="2.5"/>`
      : cls.shape === "triangle"
        ? svg`<polygon points="${x},${y - 15} ${x + 15},${y + 11} ${x - 15},${y + 11}" fill=${fill} stroke=${col} stroke-width="2.5"/>`
        : svg`<rect x=${x - 12} y=${y - 12} width="24" height="24" fill=${fill} stroke=${col} stroke-width="2.5"/>`;
  return svg`<g class="alarm-mark" data-class=${cls.class}>${shape}<text x=${x} y=${y + (cls.shape === "triangle" ? 7 : 5)} font-size="14" font-weight="700" fill=${txt} text-anchor="middle">${cls.label}</text></g>`;
}

/** 最も優先度の高い警報 */
export const worstAlarm = (list: AlarmEntry[] | undefined) => (list ?? []).slice().sort((a, b) => b.priority - a.priority)[0];

/** 文字札（IL、OOS、モード、オペレーションマーク） */
export function chip(ctx: DrawCtx, x: number, y: number, text: string, strong = false, dashed = false): SVGTemplateResult {
  const w = 12 + textWidth(text);
  return svg`<g>
    <rect x=${x} y=${y - 12} width=${w} height="20" rx="3" fill=${strong ? ctx.c.equipmentLine : ctx.c.panel} stroke=${ctx.c.equipmentLine} stroke-width="1" stroke-dasharray=${dashed ? "3 2" : "none"}/>
    <text x=${x + w / 2} y=${y + 3} font-size="12" font-weight="700" fill=${strong ? "#fff" : ctx.c.text} text-anchor="middle">${text}</text></g>`;
}

/**
 * 値の表示。通信断・品質不良を優先し、正常な数値のように見せない（S-2、V-6）。
 * 文字は G-8 の段階：数値は等幅数字（桁と小数点がそろう）、単位は小さく薄く。
 * end を渡すと、数値の右端を x にそろえる（縦に並べたときに小数点がそろう）。
 */
export function valueText(ctx: DrawCtx, x: number, y: number, v: unknown, eu: string, lo: number, hi: number, bad: boolean, opt: { size?: number; end?: boolean } = {}): SVGTemplateResult {
  const T = typo(ctx.s);
  const size = opt.size ?? T.value, cw = size * 0.6;
  const anchor = opt.end ? "end" : "start";
  const unitX = (w: number) => (opt.end ? x + 5 : x + w + 5);
  if (ctx.stale)
    return svg`<g class="value stale"><text x=${x} y=${y} font-size=${size} font-family=${T.mono} fill=${ctx.c.textSub} text-anchor=${anchor}>----</text>
      <text x=${unitX(cw * 4)} y=${y} font-size=${T.unit} fill=${ctx.c.textSub}>⌁ ${eu}</text></g>`;
  if (bad || typeof v !== "number") {
    const bx = opt.end ? x - 60 : x - 4;
    return svg`<g class="value bad"><rect x=${bx} y=${y - size + 4} width="64" height=${size + 2} fill="none" stroke=${ctx.c.text} stroke-width="1.5" stroke-dasharray="4 3"/>
      <text x=${bx + 32} y=${y} font-size=${size - 4} font-weight="700" fill=${ctx.c.text} text-anchor="middle">BAD</text>
      <text x=${unitX(64)} y=${y} font-size=${T.unit} fill=${ctx.c.textSub}>${eu}</text></g>`;
  }
  const t = formatValue(ctx.s, v, lo, hi, eu);
  return svg`<g class="value"><text x=${x} y=${y} font-size=${size} font-family=${T.mono} font-weight="600" fill=${ctx.c.value} text-anchor=${anchor} style="font-variant-numeric:tabular-nums">${t}</text>
    <text x=${unitX(t.length * cw)} y=${y} font-size=${T.unit} fill=${ctx.c.textSub}>${eu}</text></g>`;
}

/** 警報設定値の印（横）。H/L は短い線、HH/LL は長い線と外向きの小旗（G-1） */
function limitMarksH(ctx: DrawCtx, x: number, y: number, w: number, h: number, lo: number, hi: number, al: Limits) {
  const X = (v: number) => x + ((v - lo) / (hi - lo)) * w;
  return KEYS.filter((k) => al[k]).map((k) => {
    const lx = X(al[k]!.limit), big = k === "ll" || k === "hh", dir = k === "hh" ? 1 : -1;
    return svg`<line x1=${lx} y1=${y - (big ? 7 : 3)} x2=${lx} y2=${y + h + 3} stroke=${ctx.c.limitMarker} stroke-width="2"/>
      ${big ? svg`<polygon points="${lx},${y - 7} ${lx + dir * 7},${y - 4} ${lx},${y - 1}" fill=${ctx.c.limitMarker}/>` : null}`;
  });
}

/** 警報設定値の印（縦）。タンクとフェースプレートの目盛用（G-3、G-4） */
export function limitMarksV(ctx: DrawCtx, x: number, y: number, h: number, lo: number, hi: number, al: Limits, side: 1 | -1) {
  const Y = (v: number) => y + h - ((v - lo) / (hi - lo)) * h;
  return KEYS.filter((k) => al[k]).map((k) => {
    const ly = Y(al[k]!.limit), big = k === "ll" || k === "hh", len = big ? 16 : 9, dir = k === "hh" ? -1 : 1;
    return svg`<line x1=${x} y1=${ly} x2=${x + side * len} y2=${ly} stroke=${ctx.c.limitMarker} stroke-width="2"/>
      ${big ? svg`<polygon points="${x + side * len},${ly} ${x + side * len},${ly + dir * 7} ${x + side * (len - 6)},${ly}" fill=${ctx.c.limitMarker}/>` : null}
      <text x=${x + side * (len + 4)} y=${ly + 4} font-size="10" fill=${ctx.c.limitMarker} text-anchor=${side > 0 ? "start" : "end"}>${k.toUpperCase()}</text>`;
  });
}

/** 折れ線（トレンド） */
export function polyline(data: number[], x: number, y: number, w: number, h: number, lo: number, hi: number, color: string, width = 1.3, dash = "none") {
  if (data.length < 2) return null;
  const pts = data
    .map((d, k) => `${(x + (k / (data.length - 1)) * w).toFixed(1)},${(y + h - ((Math.min(hi, Math.max(lo, d)) - lo) / (hi - lo)) * h).toFixed(1)}`)
    .join(" ");
  return svg`<polyline points=${pts} fill="none" stroke=${color} stroke-width=${width} stroke-dasharray=${dash}/>`;
}

/** アナログ表示（横）：正常範囲の帯、警報設定値、SP の印、現在値の三角、小さなトレンド（G-1、G-2） */
export function analogBar(ctx: DrawCtx, x: number, y: number, p: InstanceDef["params"], pv: number | null, sp: number | null, history: number[]) {
  const Z = ctx.s.size, w = Z.barWidth, h = Z.barHeight, lo = p.rangeLo!, hi = p.rangeHi!;
  const X = (v: number) => x + ((v - lo) / (hi - lo)) * w;
  const al = (p.alarms ?? {}) as Limits;
  const nLo = al.l?.limit ?? al.ll?.limit ?? lo, nHi = al.h?.limit ?? al.hh?.limit ?? hi;
  const px = pv === null ? null : Math.max(x, Math.min(x + w, X(pv)));
  return svg`<g class="analog-bar">
    <rect x=${x} y=${y} width=${w} height=${h} fill=${ctx.c.barTrack} stroke=${ctx.c.textSub} stroke-width="0.8"/>
    <rect x=${X(nLo)} y=${y} width=${X(nHi) - X(nLo)} height=${h} fill=${ctx.c.barNormal}/>
    ${limitMarksH(ctx, x, y, w, h, lo, hi, al)}
    ${sp !== null ? svg`<polygon class="sp-mark" points="${X(sp)},${y - 1} ${X(sp) - 6},${y - 10} ${X(sp) + 6},${y - 10}" fill="none" stroke=${ctx.c.spMarker} stroke-width="1.6"/>` : null}
    ${px !== null && !ctx.stale ? svg`<polygon points="${px},${y + h + 1} ${px - 7},${y + h + 11} ${px + 7},${y + h + 11}" fill=${ctx.c.barPointer}/>` : null}
    ${!ctx.stale && pv !== null ? polyline(history, x, y + h + 16, w, Z.sparkHeight, lo, hi, ctx.c.trendPv) : null}
    <line x1=${x} y1=${y + h + 16 + Z.sparkHeight} x2=${x + w} y2=${y + h + 16 + Z.sparkHeight} stroke=${ctx.c.trendGrid} stroke-width="1"/>
  </g>`;
}

/** 計器の丸（ISA-5.1 の考え方。中央の横線は制御室の計器） */
export function bubble(ctx: DrawCtx, x: number, y: number, tag: string, controlRoom: boolean) {
  const r = ctx.s.size.instrumentRadius;
  const [fn, num] = tag.split("-");
  // タグは機能記号も番号も同じ強さ（G-8 ②。タグは重要）
  const fs = fn.length > 3 ? typo(ctx.s).name - 3 : typo(ctx.s).name;
  return svg`<circle cx=${x} cy=${y} r=${r} fill=${ctx.c.panel} stroke=${ctx.c.equipmentLine} stroke-width="2"/>
    ${controlRoom ? svg`<line x1=${x - r} y1=${y} x2=${x + r} y2=${y} stroke=${ctx.c.equipmentLine} stroke-width="1.5"/>` : null}
    <text x=${x} y=${y - 6} font-size=${fs} font-weight="700" fill=${ctx.c.text} text-anchor="middle">${fn}</text>
    <text x=${x} y=${y + 19} font-size=${fs} font-weight="700" fill=${ctx.c.text} text-anchor="middle">${num}</text>`;
}

/** 回転機（ポンプ・圧縮機・ブロワー・撹拌機）と弁の本体の形（P&ID でよく使う形。HMI 09 の A.2） */
export type RotatingKind = "pump" | "compressor" | "blower" | "agitator";
export type ValveBody = "gate" | "ball" | "butterfly" | "threeWay";
export const ROTATING: readonly string[] = ["pump", "compressor", "blower", "agitator"];

/** 撹拌機の軸の長さ（モーターの中心から羽根まで） */
export const AGITATOR_SHAFT = 150;

/**
 * 弁の本体。fill は運転状態の塗り（調節弁は panel）。中心 (x, y) が配管の上
 *   gate：仕切弁形（蝶ネクタイ）、ball：蝶ネクタイの中に丸、butterfly：両側のフランジと円板、threeWay：下にもう 1 つの三角
 */
export function valveBody(ctx: DrawCtx, x: number, y: number, fill: string, body: ValveBody = "gate") {
  const L = ctx.c.equipmentLine;
  if (body === "butterfly")
    return svg`<line x1=${x - 18} y1=${y - 16} x2=${x - 18} y2=${y + 16} stroke=${L} stroke-width="2.5"/>
      <line x1=${x + 18} y1=${y - 16} x2=${x + 18} y2=${y + 16} stroke=${L} stroke-width="2.5"/>
      <ellipse cx=${x} cy=${y} rx="6" ry="15" fill=${fill} stroke=${L} stroke-width="2.5"/>`;
  const bow = svg`<polygon points="${x - 22},${y - 14} ${x},${y} ${x - 22},${y + 14}" fill=${fill} stroke=${L} stroke-width="2.5"/>
    <polygon points="${x + 22},${y - 14} ${x},${y} ${x + 22},${y + 14}" fill=${fill} stroke=${L} stroke-width="2.5"/>`;
  if (body === "ball") return svg`${bow}<circle cx=${x} cy=${y} r="7" fill=${ctx.c.panel} stroke=${L} stroke-width="2"/>`;
  if (body === "threeWay") return svg`${bow}<polygon points="${x - 14},${y + 22} ${x},${y} ${x + 14},${y + 22}" fill=${fill} stroke=${L} stroke-width="2.5"/>`;
  return bow;
}

/** オンオフ機器。運転/開＝濃い塗り、停止/閉＝輪郭のみ、動作中＝半分（E-1、E-2）。赤・緑は使わない */
export function discreteDevice(ctx: DrawCtx, kind: RotatingKind | "onOffValve", x: number, y: number, state: string | undefined, body?: ValveBody) {
  const c = ctx.c, L = c.equipmentLine;
  const on = state === "on";
  // 機器の状態の色は設定値（deviceOn / deviceOff / deviceTransit）。既定はグレーの濃淡（E-1）、テーマ「従来型」で緑・赤・黄
  const transit = c.deviceTransit ?? "url(#picot-half)";
  const fill = ctx.stale ? "url(#picot-hatch)" : on ? c.deviceOn : state === "transit" ? transit : c.deviceOff;
  const mark = on && !ctx.stale ? "#fff" : L;
  if (kind === "pump")
    return svg`<circle cx=${x} cy=${y} r="28" fill=${fill} stroke=${L} stroke-width="2.5"/>
      <polygon points="${x - 8},${y - 14} ${x + 14},${y} ${x - 8},${y + 14}" fill=${mark}/>`;
  if (kind === "compressor")
    // 圧縮機：丸の中に、入口（左）が広く出口（右）が狭い台形
    return svg`<circle cx=${x} cy=${y} r="28" fill=${fill} stroke=${L} stroke-width="2.5"/>
      <polyline points="${x - 19},${y - 20} ${x + 17},${y - 9} ${x + 17},${y + 9} ${x - 19},${y + 20}" fill="none" stroke=${mark} stroke-width="2.5"/>`;
  if (kind === "blower")
    // ブロワー：丸と、上に接線方向の吐出口
    return svg`<rect x=${x} y=${y - 28} width="30" height="16" fill=${fill} stroke=${L} stroke-width="2.5"/>
      <circle cx=${x} cy=${y} r="28" fill=${fill} stroke=${L} stroke-width="2.5"/>
      <circle cx=${x} cy=${y} r="8" fill="none" stroke=${mark} stroke-width="2.5"/>`;
  if (kind === "agitator")
    // 撹拌機：モーター（M の丸）から軸を下ろし、先に羽根。槽の上に置く
    return svg`<line x1=${x} y1=${y + 22} x2=${x} y2=${y + AGITATOR_SHAFT} stroke=${L} stroke-width="2.5"/>
      <polygon points="${x - 26},${y + AGITATOR_SHAFT - 8} ${x},${y + AGITATOR_SHAFT} ${x - 26},${y + AGITATOR_SHAFT + 8}" fill=${c.panel} stroke=${L} stroke-width="2"/>
      <polygon points="${x + 26},${y + AGITATOR_SHAFT - 8} ${x},${y + AGITATOR_SHAFT} ${x + 26},${y + AGITATOR_SHAFT + 8}" fill=${c.panel} stroke=${L} stroke-width="2"/>
      <circle cx=${x} cy=${y} r="22" fill=${fill} stroke=${L} stroke-width="2.5"/>
      <text x=${x} y=${y + 7} font-size="19" font-weight="700" fill=${mark} text-anchor="middle">M</text>`;
  return svg`${valveBody(ctx, x, y, fill, body)}
    <rect x=${x - 10} y=${y - 40} width="20" height="16" fill=${c.panel} stroke=${L} stroke-width="2"/>
    <line x1=${x} y1=${y - 24} x2=${x} y2=${y - (body === "butterfly" ? 15 : 0)} stroke=${L} stroke-width="2"/>`;
}

export function controlValve(ctx: DrawCtx, x: number, y: number, body?: ValveBody) {
  const c = ctx.c;
  return svg`<line x1=${x} y1=${y - (body === "butterfly" ? 15 : 0)} x2=${x} y2=${y - 34} stroke=${c.equipmentLine} stroke-width="2"/>
    <path d="M${x - 16},${y - 34} A16,12 0 0 1 ${x + 16},${y - 34} Z" fill=${c.panel} stroke=${c.equipmentLine} stroke-width="2"/>
    ${valveBody(ctx, x, y, c.panel, body)}`;
}

/**
 * 容器の形（statics の vessel の shape）。枠の path と、液面を塗るときに使う切り抜きの path を返す
 *   tank：縦型（角の丸い四角）、drum：横型（両端が丸い）、column：塔（上下が鏡板、段の点線）、heatExchanger：シェル＆チューブ
 */
export type VesselShape = "tank" | "drum" | "column" | "heatExchanger";
export function vesselPath(shape: VesselShape | undefined, x: number, y: number, w: number, h: number): string {
  if (shape === "drum") {
    const e = Math.min(h / 2, w / 4);
    return `M${x + e},${y} H${x + w - e} A${e},${h / 2} 0 0 1 ${x + w - e},${y + h} H${x + e} A${e},${h / 2} 0 0 1 ${x + e},${y} Z`;
  }
  if (shape === "column") {
    const e = Math.min(w / 2, h / 6);
    return `M${x},${y + e} A${w / 2},${e} 0 0 1 ${x + w},${y + e} V${y + h - e} A${w / 2},${e} 0 0 1 ${x},${y + h - e} Z`;
  }
  if (shape === "heatExchanger") {
    const e = Math.min(h / 2, w / 6);
    return `M${x},${y} H${x + w - e} A${e},${h / 2} 0 0 1 ${x + w - e},${y + h} H${x} Z`;
  }
  const r = 18;
  return `M${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h - r} Q${x + w},${y + h} ${x + w - r},${y + h} H${x + r} Q${x},${y + h} ${x},${y + h - r} V${y + r} Q${x},${y} ${x + r},${y} Z`;
}

/** 容器の中の描き込み（塔の段・熱交換器の管板と U 字管）。線は細く控えめに */
export function vesselDetail(ctx: DrawCtx, shape: VesselShape | undefined, x: number, y: number, w: number, h: number) {
  const L = ctx.c.textSub;
  if (shape === "column") {
    const e = Math.min(w / 2, h / 6), n = Math.max(3, Math.floor((h - 2 * e) / 60));
    return Array.from({ length: n }, (_, k) => {
      const yy = y + e + ((k + 1) * (h - 2 * e)) / (n + 1);
      return svg`<line x1=${x + 6} y1=${yy} x2=${x + w - 6} y2=${yy} stroke=${L} stroke-width="1.2" stroke-dasharray="6 5"/>`;
    });
  }
  if (shape === "heatExchanger") {
    const ch = Math.min(w * 0.18, 60), e = Math.min(h / 2, w / 6);
    const x0 = x + ch, x1 = x + w - e * 0.6, y0 = y + h * 0.32, y1 = y + h * 0.68, r = (y1 - y0) / 2;
    return svg`<line x1=${x0} y1=${y} x2=${x0} y2=${y + h} stroke=${ctx.c.equipmentLine} stroke-width="2"/>
      <line x1=${x} y1=${y + h / 2} x2=${x0} y2=${y + h / 2} stroke=${L} stroke-width="1.2"/>
      <path d="M${x0},${y0} H${x1 - r} A${r},${r} 0 0 1 ${x1 - r},${y1} H${x0}" fill="none" stroke=${L} stroke-width="1.4"/>`;
  }
  return null;
}

/** 配管の流れの矢印（線の途中に置く小さな三角）。dir は進む向き */
export function flowArrow(ctx: DrawCtx, x: number, y: number, dx: number, dy: number) {
  const a = 7;
  const [ux, uy] = [Math.sign(dx), Math.sign(dy)];
  const [px, py] = [-uy, ux];
  return svg`<polygon points="${x + ux * a},${y + uy * a} ${x - ux * a + px * a},${y - uy * a + py * a} ${x - ux * a - px * a},${y - uy * a - py * a}" fill=${ctx.c.pipe}/>`;
}

/** 状態の文字（ポンプは運転/停止、弁は開/閉）。動作中は target があれば「閉 → 開」 */
export function stateText(kind: "pump" | "onOffValve", state: string | undefined, target?: string): string {
  const name = (s: string) => (kind === "pump" ? (s === "on" ? "運転" : "停止") : s === "on" ? "開" : "閉");
  if (state === "transit") {
    if (target === "on" || target === "off") return `${name(target === "on" ? "off" : "on")} → ${name(target)}`;
    return kind === "pump" ? "起動・停止中" : "動作中";
  }
  return name(state ?? "off");
}

/**
 * 動作の進み具合（案 11。ダウンロードの進捗表示の考え方）。遷移中だけ、細いバーと残り時間を出す。
 * 遷移中は異常ではないので色は付けない。弁は開度 %、ポンプは % を出さない。
 */
export function deviceProgress(ctx: DrawCtx, kind: "pump" | "onOffValve", x: number, y: number, travel: number | undefined, remaining: number | undefined) {
  if (ctx.stale || typeof travel !== "number") return null;
  const T = typo(ctx.s), w = 90, f = Math.max(0, Math.min(100, travel)) / 100;
  return svg`<g class="progress">
    <rect x=${x - w / 2} y=${y} width=${w} height="5" fill=${ctx.c.barTrack} stroke=${ctx.c.textSub} stroke-width="0.8"/>
    <rect x=${x - w / 2} y=${y} width=${w * f} height="5" fill=${ctx.c.equipmentLine}/>
    <text x=${x} y=${y + 18} font-size=${T.caption} fill=${ctx.c.textSub} text-anchor="middle">${kind === "onOffValve" ? `${Math.round(travel)} %　` : ""}残り ${Math.max(0, Math.ceil(remaining ?? 0))} s</text>
  </g>`;
}
