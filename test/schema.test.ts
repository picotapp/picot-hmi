import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020";
import schema from "../schema/screen.schema.json";
import { checkSchema } from "../src/core/schemaCheck";
import { checkScreen, describePointer, extractJson, findingsText, jsonErrorAt } from "../src/core/checkScreen";
import { parseCeCsv } from "../src/core/ce";
import { loadCeCsv, loadScreen, loadSettings } from "./fixtures";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** 画面定義の形（HMI 08 の 3.1）。自作の検査器と定番の検査器（Ajv）の合否が一致することも見る */

const ajv = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
const S = schema as Record<string, unknown>;
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** 例を写して一部を壊す */
const broken = (f: (d: J) => void): J => {
  const d = structuredClone(loadScreen()) as J;
  f(d);
  return d;
};
const inst = (d: J, tag: string) => d.instances.find((i: J) => i.tag === tag);

const CASES: [string, (d: J) => void, string][] = [
  ["レンジ上限が無い", (d) => delete inst(d, "LT-101").params.rangeHi, "/instances/0/params"],
  ["無いテンプレート", (d) => (inst(d, "TT-101").template = "AnalogOutput"), "/instances/1/template"],
  ["優先度 11", (d) => (inst(d, "LT-101").params.alarms.hh.priority = 11), "/instances/0/params/alarms/hh/priority"],
  ["知らないパラメーター", (d) => (inst(d, "P-101").params.colour = "red"), "/instances/5/params/colour"],
  ["知らないシンボル", (d) => (d.layout[0].symbol = "valve"), "/layout/0/symbol"],
  ["配管の終点が無い", (d) => delete d.statics[1].to, "/statics/1"],
  ["曲がり角が 3 つの数", (d) => (d.statics[3].via[0] = [600, 600, 1]), "/statics/3/via/0"],
  ["L3 の画面", (d) => (d.level = "L3"), "/level"],
  ["つなぐ先が数", (d) => (d.statics[2].from = 5), "/statics/2/from"],
  ["インターロックの条件が違う", (d) => (d.interlocks[0].causes[0].condition = "HIGH"), "/interlocks/0/causes/0/condition"],
  ["一番上に知らない項目", (d) => (d.author = "AI"), "/author"],
  ["座標が文字", (d) => (d.layout[1].x = "380"), "/layout/1/x"],
  ["PID の動作が無い", (d) => delete inst(d, "LIC-101").params.action, "/instances/4/params"],
  ["タンクに大きさが無い", (d) => delete d.statics[0].width, "/statics/0"],
  ["テンプレートが無い", (d) => delete inst(d, "PT-101").template, "/instances/2"],
];

describe("画面定義の Schema（HMI 08 の 3.1）", () => {
  it("タンクの例は通る（自作・Ajv とも）", () => {
    const d = loadScreen();
    expect(checkSchema(S, d)).toEqual([]);
    expect(ajv(d)).toBe(true);
  });

  it.each(CASES)("%s は落ちる。場所を指す。Ajv も落とす", (_name, f, pointer) => {
    const d = broken(f);
    const e = checkSchema(S, d);
    expect(e.length).toBeGreaterThan(0);
    expect(e.map((x) => x.pointer)).toContain(pointer);
    expect(ajv(d)).toBe(false);
  });

  it("シンボルの見本帳（新しい形をすべて使う）は形も中身も合格", () => {
    const g = JSON.parse(readFileSync(resolve(__dirname, "../check/symbols-gallery.json"), "utf8"));
    expect(checkSchema(S, g)).toEqual([]);
    expect(ajv(g)).toBe(true);
    expect(checkScreen(g, loadSettings()).findings).toEqual([]);
  });

  it("配管の合流：先の配管の上の点なら合格", () => {
    const d = broken((d) => d.statics.push({ id: "br", type: "pipe", from: { x: 380, y: 520 }, to: { x: 380, y: 600 }, joinTo: "line-p-xv", arrow: true }));
    expect(checkScreen(d, loadSettings()).findings.filter((f) => f.id === "C-4")).toEqual([]);
  });

  it("テンプレートが無いとき、ほかの種類の決まりまで当てはめない（誤りは 1 件）", () => {
    const e = checkSchema(S, broken((d) => delete inst(d, "PT-101").template));
    expect(e).toEqual([{ pointer: "/instances/2", message: "項目「template」がありません" }]);
  });

  it("知らない項目は、使える項目を添えて知らせる", () => {
    const e = checkSchema(S, broken((d) => (inst(d, "P-101").params.colour = "red")));
    expect(e[0].message).toMatch(/「colour」は使えない項目です（使える項目：failAction・faultPriority・strokeTime）/);
  });

  it("Schema に知らない語があれば例外（黙って通さない）", () => {
    expect(() => checkSchema({ type: "object", uniqueItems: true }, {})).toThrow(/uniqueItems/);
  });
});

describe("検査の入口 checkScreen（形 → 中身）", () => {
  const settings = loadSettings();
  const text = JSON.stringify(loadScreen(), null, 2);

  it("AI の出力の ```json の囲みと前後の説明を外す", () => {
    const out = `画面定義です。\n\n\`\`\`json\n${text}\n\`\`\`\n\n不足情報：なし`;
    expect(JSON.parse(extractJson(out)).id).toBe("tank-level-control");
    const r = checkScreen(out, settings, { ce: parseCeCsv(loadCeCsv()) });
    expect(r.stage).toBe("ok");
    expect(r.ok).toBe(true);
  });

  it("JSON として読めないときは行と文字の位置を言う", () => {
    const r = checkScreen('{\n  "id": "x",\n  "title": \n}', settings);
    expect(r.stage).toBe("json");
    expect(r.findings[0].message).toBe("JSON として読めません（4 行目 1 文字目のあたり：}）");
    // 最後のカンマ・閉じ忘れ（AI がよくする誤り）
    expect(jsonErrorAt('{"a": [1, 2,]}')).toBe(12);
    expect(jsonErrorAt('{"a": 1')).toBe(7);
    expect(jsonErrorAt('{"a": 1}')).toBe(-1);
    expect(jsonErrorAt(text)).toBe(-1);
  });

  it("形の誤りがあれば中身は見ない。場所はタグで言う", () => {
    const d = broken((d) => {
      inst(d, "LT-101").params.alarms.hh.priority = 11;
      d.layout[1].x = d.layout[0].x; // 重なり（中身の誤り）も入れておく
      d.layout[1].y = d.layout[0].y;
    });
    const r = checkScreen(d, settings);
    expect(r.stage).toBe("schema");
    expect(r.findings).toEqual([{ id: "形", where: "instances[0]（LT-101）.params.alarms.hh.priority", message: "10 以下にしてください（今は 11）" }]);
  });

  it("形が通れば中身（C-1〜C-12）を見る", () => {
    const r = checkScreen(broken((d) => ((d.layout[1].x = 240), (d.layout[1].y = 600))), settings);
    expect(r.stage).toBe("rules");
    expect(r.findings.some((f) => f.id === "C-3" && /重なっています/.test(f.message))).toBe(true);
  });

  it("貼り返す文に、誤りと直し方の指示が入る", () => {
    const t = findingsText(checkScreen(broken((d) => (inst(d, "LT-101").params.alarms.hh.priority = 11)), settings));
    expect(t).toMatch(/形（screen.schema.json）の誤りが 1 件/);
    expect(t).toMatch(/- \[形\] instances\[0\]（LT-101）.params.alarms.hh.priority：10 以下にしてください/);
    expect(t).toMatch(/画面定義 JSON 全体をもう一度出してください/);
  });

  it("場所の言い方：配列は番号とタグ・id", () => {
    const d = loadScreen();
    expect(describePointer(d, "/statics/3/via/1")).toBe("statics[3]（line-xv-tk）.via[1]");
    expect(describePointer(d, "")).toBe("（全体）");
  });
});
