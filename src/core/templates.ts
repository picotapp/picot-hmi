import type { AttrDef, TemplateDef, Writer } from "./types";

/**
 * 組み込みのテンプレート（基本設計 2.2）。
 * ポンプと遮断弁は共通の DIO 機器テンプレート DiscreteDevice から派生させる。
 */
const common: AttrDef[] = [
  { name: "alarms", type: "object", writer: "block" },
  { name: "ack", type: "boolean", writer: "operator" },
  { name: "opeMark", type: "string", writer: "operator" },
];

export const BUILTIN_TEMPLATES: TemplateDef[] = [
  {
    name: "AnalogInput",
    faceplate: "none",
    attributes: [
      ...common,
      { name: "pv", type: "number", writer: "block" },
      { name: "quality", type: "enum", writer: "block", values: ["good", "uncertain", "bad"] },
      { name: "qualityCause", type: "enum", writer: "block", values: ["none", "device", "process", "substituted"] },
      { name: "ne107", type: "enum", writer: "block", values: ["none", "failure", "checkFunction", "outOfSpec", "maintenance"] },
      { name: "mode", type: "enum", writer: "engineer", values: ["on", "outOfService"] },
      { name: "simulate", type: "boolean", writer: "engineer" },
      { name: "history", type: "object", writer: "block" },
      // 警報設定値（PLC が採用した値。画面定義の値は初期値。調整タブで変える：OP-8）
      { name: "limitHH", type: "number", writer: "engineer" },
      { name: "limitH", type: "number", writer: "engineer" },
      { name: "limitL", type: "number", writer: "engineer" },
      { name: "limitLL", type: "number", writer: "engineer" },
      { name: "hysteresis", type: "number", writer: "engineer" },
      { name: "changeLog", type: "object", writer: "block" },
    ],
  },
  {
    name: "DigitalInput",
    faceplate: "none",
    attributes: [...common, { name: "active", type: "boolean", writer: "block" }],
  },
  {
    name: "PidController",
    faceplate: "pid",
    attributes: [
      ...common,
      { name: "pv", type: "number", writer: "block" },
      { name: "pvQuality", type: "enum", writer: "block", values: ["good", "uncertain", "bad"] },
      { name: "sp", type: "number", writer: "operator" },
      { name: "mv", type: "number", writer: "operator" },
      { name: "mode", type: "enum", writer: "operator", values: ["MAN", "AUT", "CAS"] },
      { name: "blockStatus", type: "string", writer: "block" },
      // 出力の弁（PB_AnaOut）：指令開度・実開度（開度信号が無ければ null）・弁のモード
      { name: "valveOpen", type: "number", writer: "block" },
      { name: "valvePos", type: "number", writer: "block" },
      { name: "valveMode", type: "enum", writer: "block", values: ["MAN", "AUT"] },
      { name: "pb", type: "number", writer: "engineer" },
      { name: "ti", type: "number", writer: "engineer" },
      { name: "td", type: "number", writer: "engineer" },
      { name: "mvLo", type: "number", writer: "engineer" },
      { name: "mvHi", type: "number", writer: "engineer" },
      { name: "history", type: "object", writer: "block" },
      { name: "changeLog", type: "object", writer: "block" },
    ],
  },
  {
    name: "DiscreteDevice",
    faceplate: "device",
    attributes: [
      ...common,
      { name: "state", type: "enum", writer: "block", values: ["on", "off", "transit", "fault"] },
      { name: "command", type: "enum", writer: "operator", values: ["on", "off"] },
      { name: "mode", type: "enum", writer: "block", values: ["遠方", "現場"] },
      { name: "interlock", type: "boolean", writer: "block" },
      { name: "runHours", type: "number", writer: "block" },
      { name: "starts", type: "number", writer: "block" },
      // 動作の進み具合（案 11）：目標の状態、開度・進み具合（0〜100 %）、残り時間（s）。ストローク時間はパラメーター strokeTime
      { name: "target", type: "enum", writer: "block", values: ["on", "off"] },
      { name: "travel", type: "number", writer: "block" },
      { name: "transitRemaining", type: "number", writer: "block" },
    ],
  },
  { name: "Pump", parent: "DiscreteDevice", attributes: [] },
  { name: "OnOffValve", parent: "DiscreteDevice", attributes: [] },
  {
    name: "Interlock",
    faceplate: "none",
    attributes: [
      { name: "state", type: "object", writer: "block" },
      { name: "resetRequest", type: "boolean", writer: "operator" },
    ],
  },
];

export class TemplateRegistry {
  private defs = new Map<string, TemplateDef>();

  constructor(defs: TemplateDef[] = BUILTIN_TEMPLATES) {
    for (const d of defs) this.add(d);
  }

  add(def: TemplateDef): void {
    if (def.parent && !this.defs.has(def.parent)) {
      throw new Error(`テンプレート ${def.name} の親 ${def.parent} がありません`);
    }
    this.defs.set(def.name, def);
  }

  has(name: string): boolean {
    return this.defs.has(name);
  }

  /** 親をたどって属性を合成する。子は同名の属性を上書きできるが、削除はできない（O-1） */
  resolve(name: string): Required<Pick<TemplateDef, "name" | "attributes" | "faceplate">> & { chain: string[] } {
    const chain: TemplateDef[] = [];
    let cur = this.defs.get(name);
    if (!cur) throw new Error(`テンプレート ${name} がありません`);
    while (cur) {
      chain.unshift(cur);
      cur = cur.parent ? this.defs.get(cur.parent) : undefined;
    }
    const attrs = new Map<string, AttrDef>();
    let faceplate: TemplateDef["faceplate"] = "none";
    for (const t of chain) {
      for (const a of t.attributes) attrs.set(a.name, a);
      if (t.faceplate) faceplate = t.faceplate;
    }
    return { name, attributes: [...attrs.values()], faceplate: faceplate ?? "none", chain: chain.map((t) => t.name) };
  }

  /** テンプレートが（親をたどって）指定の種類か */
  isA(name: string, ancestor: string): boolean {
    if (!this.defs.has(name)) return false;
    return this.resolve(name).chain.includes(ancestor);
  }

  writerOf(template: string, attribute: string): Writer | undefined {
    return this.resolve(template).attributes.find((a) => a.name === attribute)?.writer;
  }
}

/** 運転員は運転員の属性だけ書ける。エンジニア（エンジニアモードの調整タブ）は運転員とエンジニアの属性を書ける（O-3、OP-8） */
export function canWrite(attrWriter: Writer | undefined, as: Writer): boolean {
  if (!attrWriter) return false;
  if (attrWriter === "block") return false;
  if (as === "engineer") return attrWriter === "operator" || attrWriter === "engineer";
  return attrWriter === as;
}
