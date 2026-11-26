import type { LayoutDef, ScreenDef } from "./types";
import type { Settings } from "./settings";
import { TemplateRegistry } from "./templates";
import { compareInterlocks } from "./ce";
import type { InterlockDef } from "./types";

/**
 * 画面定義の機械検査（画面作成基準 §9 の C-1〜C-10）。
 * AI が作った画面定義も、人が作った画面定義も、表示の前にこれを通す。
 */
export interface Finding {
  id: string;
  message: string;
}

const TAG_RE = /^[A-Z]{1,5}-\d{2,5}[A-Z]?$/;

/** テンプレートに合うシンボル（親をたどって最初に合うもの） */
const SYMBOLS: [string, LayoutDef["symbol"][]][] = [
  ["AnalogInput", ["fieldInstrument"]],
  ["DigitalInput", ["fieldInstrument"]],
  ["PidController", ["controllerInstrument"]],
  ["Pump", ["pump", "compressor", "blower", "agitator"]],
  ["OnOffValve", ["onOffValve"]],
];

/** 点 p が折れ線 pts の上にあるか（水平・垂直の区間だけを考える） */
const onPolyline = (p: [number, number], pts: [number, number][]) =>
  pts.slice(1).some((q, k) => {
    const a = pts[k];
    if (a[1] === q[1] && p[1] === a[1]) return p[0] >= Math.min(a[0], q[0]) && p[0] <= Math.max(a[0], q[0]);
    if (a[0] === q[0] && p[0] === a[0]) return p[1] >= Math.min(a[1], q[1]) && p[1] <= Math.max(a[1], q[1]);
    return false;
  });

/** [左, 上, 右, 下] */
type Box = [number, number, number, number];

/**
 * シンボルが描く範囲（hmi-screen.ts の描き方とクリック範囲から）。中心 (x, y) からの広がり。
 * 計器の丸は半径 30 で、右に値とバー（約 190）。調節計は PV・SP・MV とモードで上下に広い。ポンプ・弁は下にタグと状態。
 */
export const FOOTPRINT: Record<LayoutDef["symbol"], Box> = {
  // 下はバーの下の小さなトレンド（y + 8 + 12 + 16 + 22 = 58）まで
  fieldInstrument: [-34, -34, 224, 58],
  controllerInstrument: [-34, -60, 224, 82],
  pump: [-48, -46, 48, 98],
  compressor: [-48, -46, 48, 98],
  blower: [-48, -46, 48, 98],
  // 撹拌機はモーターとタグ・状態（右）だけ。軸と羽根は槽の中に入るので数えない
  agitator: [-26, -26, 110, 26],
  onOffValve: [-48, -46, 48, 98],
  controlValve: [-30, -40, 100, 44],
};
/** 三方弁はタグと状態を右に出す（3 つめの口が下に出るため） */
const THREE_WAY: Box = [-48, -46, 110, 30];
export const footprint = (l: Pick<LayoutDef, "symbol" | "x" | "y" | "body">): Box => {
  const f = l.body === "threeWay" ? THREE_WAY : (FOOTPRINT[l.symbol] ?? FOOTPRINT.pump);
  return [l.x + f[0], l.y + f[1], l.x + f[2], l.y + f[3]];
};
/**
 * 線（配管・信号線・取り出し線）が通ってはいけない所（HMI 09 の F）。
 *   text：値・バー・タグ・状態の文字。自分につながる線でも通れない
 *   body：シンボル本体。自分につながる線だけが入れる
 */
export function lineZones(l: Pick<LayoutDef, "symbol" | "x" | "y" | "body">): { body: Box; text: Box[] } {
  const at = (b: Box): Box => [l.x + b[0], l.y + b[1], l.x + b[2], l.y + b[3]];
  // 値とバーは丸の右（x + 44 から幅 140）、トレンドはその下（y + 58 まで）。調節計は PV・SP・MV とモード
  if (l.symbol === "fieldInstrument") return { body: at([-34, -34, 34, 34]), text: [at([38, -30, 190, 58])] };
  if (l.symbol === "controllerInstrument") return { body: at([-34, -34, 34, 34]), text: [at([38, -60, 190, 82])] };
  if (l.symbol === "controlValve") return { body: at([-26, -40, 26, 16]), text: [at([28, -36, 100, -14]), at([-30, 24, 30, 44])] };
  if (l.symbol === "agitator") return { body: at([-24, -24, 24, 24]), text: [at([28, -22, 110, 22])] };
  if (l.body === "threeWay") return { body: at([-26, -42, 26, 24]), text: [at([28, -22, 110, 22])] };
  return { body: at([-30, -42, 30, 30]), text: [at([-48, 34, 48, 98])] };
}
/** 水平・垂直の線分が四角の内側（ふちから 1 内側）を通るか */
const crosses = (a: [number, number], b: [number, number], r: Box) => {
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])], [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return x0 < r[2] - 1 && x1 > r[0] + 1 && y0 < r[3] - 1 && y1 > r[1] + 1;
};
const VALVES = new Set(["onOffValve", "controlValve"]);

const overlap = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const inside = (b: Box, r: { x: number; y: number; width: number; height: number }) => b[0] >= r.x && b[1] >= r.y && b[2] <= r.x + r.width && b[3] <= r.y + r.height;

export function validateScreen(
  def: ScreenDef,
  settings: Settings,
  opts: { templates?: TemplateRegistry; ce?: InterlockDef[]; annotationIds?: string[] } = {},
): Finding[] {
  const reg = opts.templates ?? new TemplateRegistry();
  const f: Finding[] = [];
  const add = (id: string, message: string) => f.push({ id, message });
  const tags = new Map(def.instances.map((i) => [i.tag, i]));
  const vessels = new Map(def.statics.filter((s) => s.type === "vessel").map((s) => [s.id, s]));
  const grid = settings.screen.processArea.grid;
  const { width: W, height: H } = settings.screen.canvas;

  // C-1 テンプレート・属性・シンボル（テンプレートに合うシンボルか）
  for (const i of def.instances) {
    if (!reg.has(i.template)) add("C-1", `${i.tag}：テンプレート ${i.template} がありません`);
  }
  for (const l of def.layout) {
    const i = tags.get(l.tag);
    if (!i || !reg.has(i.template)) continue;
    const ok = SYMBOLS.find(([t]) => reg.isA(i.template, t))?.[1];
    if (ok && !ok.includes(l.symbol)) add("C-1", `${l.tag}：${i.template} のシンボルは ${ok.join("・")} です（今は ${l.symbol}）`);
    if (l.body && l.symbol !== "onOffValve" && l.symbol !== "controlValve") add("C-1", `${l.tag}：body（弁の本体の形）は弁にだけ書けます`);
  }
  // C-2 タグの重複と形式
  const seen = new Set<string>();
  for (const i of def.instances) {
    if (seen.has(i.tag)) add("C-2", `${i.tag}：タグが重複しています`);
    seen.add(i.tag);
    if (!TAG_RE.test(i.tag)) add("C-2", `${i.tag}：タグの形式が ISA-5.1 の考え方（機能記号-番号）に合っていません`);
  }
  // C-3 配置：範囲・格子・重なり。重なりは、シンボルと横に出る値・バーまで含めた四角（footprint）で比べる
  const area = settings.screen.processArea;
  const placed: { name: string; box: Box }[] = [];
  for (const v of vessels.values()) {
    if (v.x === undefined || v.y === undefined || !v.width || !v.height) continue;
    const box: Box = [v.x, v.y, v.x + v.width, v.y + v.height];
    if (!inside(box, area)) add("C-3", `${v.id}：プロセス図の領域（y ${area.y}〜${area.y + area.height}）からはみ出しています`);
    if (v.x % grid || v.y % grid) add("C-3", `${v.id}：${grid} 刻みの格子に乗っていません`);
    placed.push({ name: v.id, box });
    // 容器の名前（上の真ん中。全角 18・半角 11 の幅で見積もる）
    const tw = [...v.id].reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 18 : 11), 0);
    placed.push({ name: `${v.id} の名前`, box: [v.x + v.width / 2 - tw / 2, v.y - 34, v.x + v.width / 2 + tw / 2, v.y] });
  }
  for (const l of def.layout) {
    if (!tags.has(l.tag) && !(l.of && tags.has(l.of))) add("C-3", `${l.tag}：配置にあるがインスタンスがありません`);
    if (l.x < 0 || l.x > W || l.y < 0 || l.y > H) add("C-3", `${l.tag}：画面の範囲外です`);
    if (l.x % grid || l.y % grid) add("C-3", `${l.tag}：${grid} 刻みの格子に乗っていません`);
    const box = footprint(l);
    if (!inside(box, area)) add("C-3", `${l.tag}：値・タグの表示がプロセス図の領域（x ${area.x}〜${area.x + area.width}、y ${area.y}〜${area.y + area.height}）からはみ出しています（表示の範囲 x ${box[0]}〜${box[2]}、y ${box[1]}〜${box[3]}）`);
    for (const p of placed) {
      if (overlap(box, p.box)) add("C-3", `${l.tag}：${p.name} と重なっています（${l.tag} の表示の範囲 x ${box[0]}〜${box[2]}、y ${box[1]}〜${box[3]}）`);
    }
    placed.push({ name: l.tag, box });
  }
  // 機器がすべて画面にあるか（PID は調節計と出力の調節弁の 2 つ）
  const laid = new Set(def.layout.map((l) => l.tag));
  for (const i of def.instances) {
    if (!laid.has(i.tag)) add("C-3", `${i.tag}：layout に置かれていません`);
    const ov = i.template === "PidController" ? i.params.outputValve : undefined;
    if (typeof ov === "string" && !def.layout.some((l) => l.tag === ov && l.symbol === "controlValve" && l.of === i.tag)) {
      add("C-3", `${i.tag}：出力の調節弁 ${ov} が layout にありません（symbol "controlValve"、of "${i.tag}" で置く）`);
    }
  }
  // C-4 配管・信号線：水平・垂直だけ、接続先がある
  const pointOf = (ref: unknown): [number, number] | null => {
    if (ref && typeof ref === "object") return [(ref as { x: number }).x, (ref as { y: number }).y];
    if (typeof ref !== "string") return null;
    if (ref.includes(".")) {
      const [id, port] = ref.split(".");
      return vessels.get(id)?.ports?.[port] ?? null;
    }
    const l = def.layout.find((x) => x.tag === ref);
    return l ? [l.x, l.y] : null;
  };
  for (const s of def.statics) {
    if (s.type !== "pipe" && s.type !== "signal") continue;
    const a = pointOf(s.from), b = pointOf(s.to);
    if (!a) add("C-4", `${s.id}：始点 ${JSON.stringify(s.from)} がありません`);
    if (!b) add("C-4", `${s.id}：終点 ${JSON.stringify(s.to)} がありません`);
    if (!a || !b) continue;
    const pts = [a, ...(s.via ?? []), b];
    for (let k = 1; k < pts.length; k++) {
      const [p, q] = [pts[k - 1], pts[k]];
      if (p[0] !== q[0] && p[1] !== q[1]) add("C-4", `${s.id}：(${p[0]}, ${p[1]}) → (${q[0]}, ${q[1]}) が斜めです。via に曲がり角を足してください`);
    }
  }
  // 合流・分岐：つなぐ先の配管があり、端の点がその配管の上にある
  const pipes = new Map(def.statics.filter((x) => x.type === "pipe").map((x) => [x.id, x]));
  for (const s of def.statics) {
    for (const [key, end] of [["joinFrom", s.from], ["joinTo", s.to]] as const) {
      const id = s[key];
      if (!id) continue;
      const other = pipes.get(id);
      const p = pointOf(end);
      if (!other || other === s) add("C-4", `${s.id}：${key} の配管 ${id} がありません`);
      else if (!p || typeof end !== "object") add("C-4", `${s.id}：${key} を書くときは、${key === "joinFrom" ? "from" : "to"} を {x, y}（${id} の上の点）にしてください`);
      else {
        const a = pointOf(other.from), b = pointOf(other.to);
        if (a && b && !onPolyline(p, [a, ...(other.via ?? []), b])) add("C-4", `${s.id}：(${p[0]}, ${p[1]}) が配管 ${id} の上にありません`);
      }
    }
  }
  // 弁の配管は左右から（弁の形は左右に配管がつながる。三方弁は下の口も使える）
  const laidMap = new Map(def.layout.map((l) => [l.tag, l]));
  for (const s of def.statics) {
    if (s.type !== "pipe") continue;
    const a = pointOf(s.from), b = pointOf(s.to);
    if (!a || !b) continue;
    const pts = [a, ...(s.via ?? []), b];
    for (const [ref, p, q] of [[s.from, pts[0], pts[1]], [s.to, pts[pts.length - 1], pts[pts.length - 2]]] as const) {
      const v = typeof ref === "string" ? laidMap.get(ref) : undefined;
      if (!v || !VALVES.has(v.symbol) || p[1] === q[1]) continue;
      if (v.body === "threeWay" && p[0] === q[0] && q[1] > p[1]) continue;
      add("C-4", `${s.id}：弁 ${v.tag} の配管が${q[1] < p[1] ? "上" : "下"}に出ています。弁には左右から水平につなぐ（via で弁の横に曲がり角を置く）${v.body === "threeWay" ? "。三方弁は下の口だけ縦でよい" : ""}`);
    }
  }
  // 線（配管・信号線・取り出し線）は、計器の値・機器のタグの文字の上を通らない。ほかの機器の本体・容器の中も通らない
  const zones = def.layout.map((l) => ({ tag: l.tag, ...lineZones(l) }));
  const vesselName = (v: (typeof def.statics)[number]): Box => {
    const tw = [...v.id].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 18 : 11), 0);
    return [v.x! + v.width! / 2 - tw / 2, v.y! - 34, v.x! + v.width! / 2 + tw / 2, v.y!];
  };
  const lines: { name: string; pts: [number, number][]; own: Set<string> }[] = [];
  for (const s of def.statics) {
    if (s.type !== "pipe" && s.type !== "signal") continue;
    const a = pointOf(s.from), b = pointOf(s.to);
    if (!a || !b) continue;
    const own = new Set<string>([s.from, s.to].filter((x): x is string => typeof x === "string").map((x) => x.split(".")[0]));
    lines.push({ name: s.id, pts: [a, ...(s.via ?? []), b], own });
  }
  for (const l of def.layout) if (l.tap) lines.push({ name: `${l.tag} の取り出し線`, pts: [l.tap, [l.x, l.y]], own: new Set([l.tag]) });
  for (const ln of lines) {
    const hit = new Set<string>();
    for (let k = 1; k < ln.pts.length; k++) {
      const [p, q] = [ln.pts[k - 1], ln.pts[k]];
      for (const z of zones) {
        if (z.text.some((t) => crosses(p, q, t))) hit.add(`${z.tag} の${z.tag && ln.own.has(z.tag) ? "（自分の）" : ""}値・タグの文字`);
        else if (!ln.own.has(z.tag) && crosses(p, q, z.body)) hit.add(z.tag);
      }
      for (const v of vessels.values()) {
        if (v.x === undefined || v.y === undefined || !v.width || !v.height) continue;
        if (crosses(p, q, vesselName(v))) hit.add(`${v.id} の名前`);
        else if (!ln.own.has(v.id) && crosses(p, q, [v.x, v.y, v.x + v.width, v.y + v.height])) hit.add(`容器 ${v.id} の中`);
      }
    }
    if (hit.size) add("C-4", `${ln.name}：線が ${[...hit].join("・")} の上を通っています`);
  }
  // 配管の名前（label）：描く位置（hmi-screen.ts と同じ決め方）の四角が、機器・容器・ほかの文字と重ならず、領域に収まる
  const fs = settings.size?.fontLabel ?? 14;
  for (const s of def.statics) {
    if (s.type !== "pipe" || !s.label) continue;
    const a = pointOf(s.from), b = pointOf(s.to);
    if (!a || !b) continue;
    const pts = [a, ...(s.via ?? []), b];
    const atFrom = typeof s.from === "object";
    const [lx, ly] = atFrom ? pts[0] : pts[pts.length - 1];
    const [nx] = atFrom ? pts[1] : pts[pts.length - 2];
    const tw = [...s.label].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? fs : fs * 0.6), 0);
    const box: Box = nx === lx ? [lx + 10, ly - fs + 4, lx + 10 + tw, ly + 6] : atFrom ? [lx, ly - 12 - fs, lx + tw, ly - 8] : [lx - tw, ly - 12 - fs, lx, ly - 8];
    const hits = [
      ...def.layout.filter((l) => overlap(box, footprint(l))).map((l) => l.tag),
      ...[...vessels.values()].filter((v) => v.x !== undefined && v.width && overlap(box, [v.x, v.y!, v.x + v.width, v.y! + v.height!])).map((v) => v.id),
    ];
    if (hits.length) add("C-3", `${s.id}：配管の名前「${s.label}」が ${hits.join("・")} と重なっています（名前は${atFrom ? "始点" : "終点"}の端に出る。端を機器から離すか、名前の付く端を変える）`);
    else if (!inside(box, area)) add("C-3", `${s.id}：配管の名前「${s.label}」がプロセス図の領域からはみ出しています`);
  }
  // 計器の取り出し線は、計器から水平か垂直にまっすぐ
  for (const l of def.layout) {
    if (l.tap && l.tap[0] !== l.x && l.tap[1] !== l.y) add("C-4", `${l.tag}：tap (${l.tap[0]}, ${l.tap[1]}) が計器 (${l.x}, ${l.y}) の真横・真上・真下にありません`);
  }
  // C-5 アナログ入力のレンジ・単位・警報の順序
  for (const i of def.instances) {
    if (!reg.has(i.template) || !reg.isA(i.template, "AnalogInput")) continue;
    const p = i.params;
    if (!p.eu) add("C-5", `${i.tag}：単位がありません`);
    if (typeof p.rangeLo !== "number" || typeof p.rangeHi !== "number" || p.rangeLo >= p.rangeHi) {
      add("C-5", `${i.tag}：レンジが正しくありません`);
      continue;
    }
    const al = p.alarms ?? {};
    const order = (["ll", "l", "h", "hh"] as const).filter((k) => al[k]).map((k) => ({ k, v: al[k]!.limit }));
    for (let k = 1; k < order.length; k++) {
      if (order[k].v <= order[k - 1].v) add("C-5", `${i.tag}：警報の設定値が LL < L < H < HH の順になっていません`);
    }
    for (const o of order) {
      if (o.v < p.rangeLo || o.v > p.rangeHi) add("C-5", `${i.tag}：${o.k.toUpperCase()} の設定値がレンジ外です`);
    }
    // C-6 警報の優先度
    for (const k of ["ll", "l", "h", "hh"] as const) {
      const pr = al[k]?.priority;
      if (pr !== undefined && (!Number.isInteger(pr) || pr < 1 || pr > 10)) add("C-6", `${i.tag}：${k.toUpperCase()} の優先度が 1〜10 ではありません`);
    }
  }
  // C-7 PID の参照先
  for (const i of def.instances) {
    if (i.template !== "PidController") continue;
    const src = i.params.pvSource ? tags.get(i.params.pvSource) : undefined;
    if (!src || !reg.isA(src.template, "AnalogInput")) add("C-7", `${i.tag}：PV の参照先 ${i.params.pvSource} がアナログ入力ではありません`);
  }
  for (const v of vessels.values()) {
    if (v.levelFrom && !(tags.has(v.levelFrom) && reg.isA(tags.get(v.levelFrom)!.template, "AnalogInput"))) add("C-7", `${v.id}：液面の参照先 ${v.levelFrom} がアナログ入力ではありません`);
  }
  for (const l of def.layout) {
    if (l.symbol === "controlValve" && (!l.of || tags.get(l.of)?.template !== "PidController")) {
      add("C-7", `${l.tag}：調節弁の出力元が PID ではありません`);
    }
  }
  // C-8 インターロックの原因・対象
  for (const il of def.interlocks ?? []) {
    for (const c of il.causes) if (!tags.has(c.tag)) add("C-8", `${il.id}：原因 ${c.tag} がありません`);
    for (const a of il.actions) if (!tags.has(a.tag)) add("C-8", `${il.id}：対象 ${a.tag} がありません`);
  }
  // C-9 機器数
  if (def.instances.length > settings.screen.maxInstances) add("C-9", `機器が ${def.instances.length} 個あり、上限 ${settings.screen.maxInstances} を超えています`);
  // C-10 C&E表との突き合わせ
  if (opts.ce) for (const d of compareInterlocks(def.interlocks ?? [], opts.ce)) add("C-10", d);

  // C-12 解説ピン：題目が解説の文章にあり、対象（機器・タンク）が存在する
  for (const a of def.annotations ?? []) {
    if (opts.annotationIds && !opts.annotationIds.includes(a.topic)) add("C-12", `${a.id}：解説 ${a.topic} の文章がありません`);
    if (a.target && !tags.has(a.target) && !vessels.has(a.target)) add("C-12", `${a.id}：対象 ${a.target} がありません`);
    if (a.x === undefined || a.y === undefined || a.x < 0 || a.x > W || a.y < 0 || a.y > H) add("C-12", `${a.id}：位置が画面の範囲外です`);
  }

  return f;
}
