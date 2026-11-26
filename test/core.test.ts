import { describe, expect, it } from "vitest";
import { TemplateRegistry, canWrite } from "../src/core/templates";
import { alarmClass, decimals, themedColors } from "../src/core/settings";
import { compareInterlocks, parseCeCsv } from "../src/core/ce";
import { validateScreen } from "../src/core/validate";
import { loadCeCsv, loadScreen, loadSettings } from "./fixtures";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error JS のスクリプト
import { parseAnnotationsMd } from "../scripts/annotations.mjs";

describe("テンプレートと継承（基本設計 O-1）", () => {
  const reg = new TemplateRegistry();

  it("ポンプと遮断弁は DiscreteDevice の属性を引き継ぐ", () => {
    for (const t of ["Pump", "OnOffValve"]) {
      const names = reg.resolve(t).attributes.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining(["state", "command", "interlock", "runHours", "opeMark"]));
      expect(reg.isA(t, "DiscreteDevice")).toBe(true);
      expect(reg.resolve(t).faceplate).toBe("device");
    }
  });

  it("存在しない親を指定するとエラー", () => {
    expect(() => reg.add({ name: "X", parent: "Nothing", attributes: [] })).toThrow();
  });

  it("子で同名の属性を上書きでき、親の属性は消えない", () => {
    const r = new TemplateRegistry();
    r.add({ name: "SlowValve", parent: "OnOffValve", attributes: [{ name: "command", type: "enum", writer: "program" }] });
    const attrs = r.resolve("SlowValve").attributes;
    expect(attrs.find((a) => a.name === "command")?.writer).toBe("program");
    expect(attrs.some((a) => a.name === "state")).toBe(true);
  });
});

describe("書き込み権限（基本設計 O-3）", () => {
  it("運転員は運転員の属性だけ書ける。ブロックの属性は誰も書けない", () => {
    expect(canWrite("operator", "operator")).toBe(true);
    expect(canWrite("engineer", "operator")).toBe(false);
    expect(canWrite("block", "operator")).toBe(false);
    expect(canWrite("block", "engineer")).toBe(false);
    expect(canWrite("engineer", "engineer")).toBe(true);
  });
});

describe("設定値", () => {
  const s = loadSettings();
  it("優先度 1〜10 を3段の表示クラスに割り当てる（8〜10 高、5〜7 中、2〜4 低、1 記録）", () => {
    expect(alarmClass(s, 10).class).toBe("high");
    expect(alarmClass(s, 8).class).toBe("high");
    expect(alarmClass(s, 7).class).toBe("medium");
    expect(alarmClass(s, 5).class).toBe("medium");
    expect(alarmClass(s, 4).class).toBe("low");
    expect(alarmClass(s, 2).class).toBe("low");
    expect(alarmClass(s, 1).class).toBe("log");
    expect(() => alarmClass(s, 11)).toThrow();
  });
  it("小数桁はレンジ幅で決まり、% は固定（N-2）", () => {
    expect(decimals(s, 0, 5)).toBe(2);
    expect(decimals(s, 0, 50)).toBe(1);
    expect(decimals(s, 0, 100)).toBe(0);
    expect(decimals(s, 0, 100, "%")).toBe(1);
  });
  it("既定では機器の状態に赤・緑を使わず、従来型テーマでは開・運転＝緑、閉・停止＝赤（E-1）", () => {
    const std = themedColors(s, "standard"), conv = themedColors(s, "conventional");
    expect([std.deviceOn, std.deviceOff]).not.toContain(std.alarmHigh);
    expect(std.deviceTransit).toBeUndefined();
    expect(conv.deviceOn).toBe("#2e7d32");
    expect(conv.deviceOff).toBe("#d32f2f");
    expect(conv.deviceTransit).toBeDefined();
  });

  it("色覚対応テーマは警報色だけを差し替える", () => {
    const std = themedColors(s, "standard"), cvd = themedColors(s, "cvd");
    expect(cvd.alarmHigh).not.toBe(std.alarmHigh);
    expect(cvd.background).toBe(std.background);
    expect(cvd).not.toHaveProperty("note");
  });
});

describe("C&E表の変換と突き合わせ（C-10）", () => {
  it("例の C&E表は画面定義の interlocks と一致する", () => {
    const ce = parseCeCsv(loadCeCsv());
    expect(ce).toHaveLength(1);
    expect(ce[0].actions).toEqual([{ tag: "XV-101", action: "close" }, { tag: "P-101", action: "stop" }]);
    expect(ce[0].causes).toEqual([{ tag: "LSHH-101", condition: "active", text: "TK-101 液面上上限 動作" }]);
    expect(compareInterlocks(loadScreen().interlocks!, ce)).toEqual([]);
  });

  it("画面定義から動作を1つ消すと差として見つかる", () => {
    const ce = parseCeCsv(loadCeCsv());
    const screen = loadScreen();
    screen.interlocks![0].actions.pop();
    expect(compareInterlocks(screen.interlocks!, ce)).toEqual(["IL-101：動作が C&E表と違う"]);
  });

  it("使えない動作名はエラー", () => {
    const bad = loadCeCsv().replace("P-101:停止", "P-101:減速");
    expect(() => parseCeCsv(bad)).toThrow(/減速/);
  });
});

describe("画面定義の検査（§9）", () => {
  const s = loadSettings();
  it("例の画面定義は検査に通る（C&E表の突き合わせも含む）", () => {
    expect(validateScreen(loadScreen(), s, { ce: parseCeCsv(loadCeCsv()) })).toEqual([]);
  });

  it.each([
    ["C-1", (d: ReturnType<typeof loadScreen>) => (d.instances[0].template = "Nothing")],
    ["C-2", (d: ReturnType<typeof loadScreen>) => (d.instances[1].tag = d.instances[0].tag)],
    ["C-3", (d: ReturnType<typeof loadScreen>) => (d.layout[0].x = 245)],
    // 中心は 180 離れているが、LT-101 の値・バーが LIC-101 の丸にかかる（中心どうしの距離だけでは見逃す）
    ["C-3", (d: ReturnType<typeof loadScreen>) => (d.layout.find((l) => l.tag === "LIC-101")!.x = 1240)],
    // 遮断弁がタンクの中に入る
    ["C-3", (d: ReturnType<typeof loadScreen>) => (d.layout.find((l) => l.tag === "XV-101")!.x = 720)],
    // 調節弁の下のタグが警報バナーにかかる
    ["C-3", (d: ReturnType<typeof loadScreen>) => (d.layout.find((l) => l.tag === "LV-101")!.y = 840)],
    ["C-4", (d: ReturnType<typeof loadScreen>) => (d.statics.find((x) => x.id === "line-xv-tk")!.via = [[600, 600], [650, 340]])],
    // 置かれていない機器・出力の調節弁
    ["C-3", (d: ReturnType<typeof loadScreen>) => (d.layout = d.layout.filter((l) => l.tag !== "TT-101"))],
    ["C-3", (d: ReturnType<typeof loadScreen>) => (d.layout = d.layout.filter((l) => l.tag !== "LV-101"))],
    // 信号線の先が無い・計器の取り出し線が斜め
    ["C-4", (d: ReturnType<typeof loadScreen>) => (d.statics.find((x) => x.id === "sig-lic-lv")!.to = "FV-999")],
    ["C-4", (d: ReturnType<typeof loadScreen>) => (d.layout.find((l) => l.tag === "PT-101")!.tap = [400, 600])],
    // タンクの液面の参照先が接点
    ["C-7", (d: ReturnType<typeof loadScreen>) => (d.statics.find((x) => x.id === "TK-101")!.levelFrom = "LSHH-101")],
    // テンプレートに合わないシンボル・弁でないものに body
    ["C-1", (d: ReturnType<typeof loadScreen>) => (d.layout.find((l) => l.tag === "P-101")!.symbol = "onOffValve")],
    ["C-1", (d: ReturnType<typeof loadScreen>) => (d.layout.find((l) => l.tag === "P-101")!.body = "ball")],
    // 合流の先の配管の上に無い点
    ["C-4", (d: ReturnType<typeof loadScreen>) => d.statics.push({ id: "br", type: "pipe", from: "XV-101", to: { x: 520, y: 700 }, joinTo: "line-p-xv" })],
    // 弁の配管が上に出る・信号線が計器の値の上を通る・取り出し線が自分の値の上を通る
    ["C-4", (d: ReturnType<typeof loadScreen>) => (d.statics.find((x) => x.id === "line-xv-tk")!.via = [[520, 340]])],
    ["C-4", (d: ReturnType<typeof loadScreen>) => (d.statics.find((x) => x.id === "sig-lt-lic")!.via = undefined)],
    ["C-4", (d: ReturnType<typeof loadScreen>) => (d.layout.find((l) => l.tag === "PT-101")!.tap = [600, 460])],
    // 配管の名前が機器に重なる（払い出しの名前の端を調節弁のすぐ横にする）
    ["C-3", (d: ReturnType<typeof loadScreen>) => (d.statics.find((x) => x.id === "line-dis")!.to = { x: 1400, y: 780 })],
    ["C-5", (d: ReturnType<typeof loadScreen>) => (d.instances[0].params.alarms!.h!.limit = 4.8)],
    ["C-6", (d: ReturnType<typeof loadScreen>) => (d.instances[0].params.alarms!.h!.priority = 12)],
    ["C-7", (d: ReturnType<typeof loadScreen>) => (d.instances.find((i) => i.tag === "LIC-101")!.params.pvSource = "LSHH-101")],
    ["C-8", (d: ReturnType<typeof loadScreen>) => (d.interlocks![0].actions[0].tag = "XV-999")],
  ])("%s の違反を見つける", (id, mutate) => {
    const d = loadScreen();
    mutate(d);
    expect(validateScreen(d, s).map((f) => f.id)).toContain(id);
  });
});

describe("解説ピンの文章（spec/06 → annotations.ja.json）", () => {
  const md = readFileSync(resolve(__dirname, "../spec/06_ISA101解説.md"), "utf8");
  const json = JSON.parse(readFileSync(resolve(__dirname, "../spec/annotations.ja.json"), "utf8"));

  it("JSON は md から作り直したものと一致する（md を直したら node scripts/annotations.mjs を実行）", () => {
    expect(json).toEqual(parseAnnotationsMd(md));
  });

  it("11 項目すべてにピン・本文・出どころがある", () => {
    expect(json).toHaveLength(11);
    for (const a of json) {
      expect(a.pin.length).toBeGreaterThan(30);
      expect(a.body.length).toBeGreaterThan(150);
      expect(a.source).not.toBe("");
    }
  });

  it("画面定義の解説ピンは、すべて文章があり対象も存在する（C-12）", () => {
    const ids = json.map((a: { id: string }) => a.id);
    expect(validateScreen(loadScreen(), loadSettings(), { annotationIds: ids })).toEqual([]);
    expect(new Set(loadScreen().annotations!.map((a) => a.topic))).toEqual(new Set(ids));
  });
});
