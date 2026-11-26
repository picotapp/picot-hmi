import { describe, expect, it } from "vitest";
import { TankSimulator } from "../src/sim/tankSimulator";
import { TemplateRegistry } from "../src/core/templates";
import { checkParam, savedParams, tuningParams } from "../src/core/paramRules";
import { applyParams, collectParams, diffParams, unsavedParams } from "../src/core/params";
import type { AlarmEntry } from "../src/core/types";
import { loadScreen } from "./fixtures";

const def = loadScreen();
const reg = new TemplateRegistry();
const inst = (tag: string) => def.instances.find((i) => i.tag === tag)!;
const ref = (instance: string, attribute: string) => ({ instance, attribute });
const read = (s: TankSimulator) => (tag: string, attr: string) => s.read(tag, attr);

describe("調整項目と入力規制（OP-8）", () => {
  it("PID は PB・TI・TD・MV 上下限、アナログ入力は警報設定値とヒステリシス、ポンプは無し", () => {
    expect(tuningParams(inst("LIC-101"), reg).map((p) => p.attribute)).toEqual(["pb", "ti", "td", "mvLo", "mvHi"]);
    expect(tuningParams(inst("LT-101"), reg).map((p) => p.attribute)).toEqual(["limitHH", "limitH", "limitL", "limitLL", "hysteresis"]);
    expect(tuningParams(inst("P-101"), reg)).toEqual([]);
    expect(tuningParams(inst("LSHH-101"), reg)).toEqual([]);
  });

  it("保存の対象は SP を含み、モード・MV を含まない", () => {
    const a = savedParams(inst("LIC-101"), reg).map((p) => p.attribute);
    expect(a).toContain("sp");
    expect(a).not.toContain("mode");
    expect(a).not.toContain("mv");
  });

  it("あり得ない値だけ止める（警告は無い）", () => {
    const get = () => undefined;
    expect(checkParam(inst("LIC-101"), "pb", 0, get)).toMatch("1〜1000");
    expect(checkParam(inst("LIC-101"), "pb", 999, get)).toBeNull();
    expect(checkParam(inst("LIC-101"), "ti", 0, get)).toBeNull();
    expect(checkParam(inst("LIC-101"), "mvLo", 60, (a) => (a === "mvHi" ? 50 : undefined))).toMatch("上限");
    expect(checkParam(inst("LT-101"), "limitH", 95, get)).toMatch("LL < L < H < HH");
    expect(checkParam(inst("LT-101"), "limitH", 85, get)).toBeNull();
    expect(checkParam(inst("LT-101"), "limitHH", 120, get)).toMatch("0〜100");
  });
});

describe("シミュレーター（PLC 役）での調整", () => {
  it("運転員は PB を書けず、エンジニアは書ける。変更履歴に「エンジニア」で残る", async () => {
    const s = new TankSimulator(def);
    expect(await s.write(ref("LIC-101", "pb"), 80, "operator")).toMatchObject({ ok: false });
    expect(await s.write(ref("LIC-101", "pb"), 80, "engineer")).toEqual({ ok: true });
    expect(s.read("LIC-101", "changeLog")).toMatchObject([{ attr: "pb", from: 120, to: 80, by: "engineer" }]);
  });

  it("PLC 側でも同じ規則で止める（画面だけで止めない：H-7）", async () => {
    const s = new TankSimulator(def);
    expect(await s.write(ref("LIC-101", "pb"), 0, "engineer")).toMatchObject({ ok: false });
    expect(await s.write(ref("LT-101", "limitH"), 95, "engineer")).toMatchObject({ ok: false });
  });

  it("H の設定値を下げると、今の液面で H 警報が出る（警報判定は PLC が採用した値で行う）", async () => {
    const s = new TankSimulator(def);
    s.tick(10);
    expect((s.read("LT-101", "alarms") as AlarmEntry[]).length).toBe(0);
    expect(await s.write(ref("LT-101", "limitH"), 40, "engineer")).toEqual({ ok: true });
    s.tick(2);
    expect(s.read("LT-101", "limitH")).toBe(40);
    expect((s.read("LT-101", "alarms") as AlarmEntry[]).map((a) => a.kind)).toContain("H");
    expect(s.read("LT-101", "changeLog")).toMatchObject([{ attr: "limitH", from: 80, to: 40 }]);
  });
});

describe("パラメーターセーブと読み込み（ST-5）", () => {
  it("セーブ → 値を変える → 読み込みで元に戻る", async () => {
    const s = new TankSimulator(def);
    const saved = collectParams(def, read(s), { projectVersion: "v1", now: new Date("2026-11-23T06:00:00Z") });
    expect(saved).toMatchObject({ format: "picot-hmi-parameters", project: def.id, projectVersion: "v1" });
    expect(saved.params).toContainEqual({ tag: "LT-101", attribute: "limitHH", value: 90, unit: "%" });
    expect(saved.params.some((p) => p.attribute === "mode" || p.attribute === "mv")).toBe(false);

    await s.write(ref("LIC-101", "pb"), 60, "engineer");
    await s.write(ref("LIC-101", "sp"), 70, "operator");
    // HH と H を両方上げておく（戻すときは H から先に下げないと順序で拒否される）
    await s.write(ref("LT-101", "limitHH"), 95, "engineer");
    await s.write(ref("LT-101", "limitH"), 92, "engineer");

    const d = diffParams(JSON.parse(JSON.stringify(saved)), def, read(s), { projectVersion: "v1" });
    expect(d.ok).toBe(true);
    expect(d.rows.map((r) => `${r.tag}.${r.attribute}`).sort()).toEqual(["LIC-101.pb", "LIC-101.sp", "LT-101.limitH", "LT-101.limitHH"]);
    expect(d.rows.every((r) => r.ok)).toBe(true);

    const r = await applyParams(d.rows, s);
    expect(r.failed).toEqual([]);
    expect(s.read("LIC-101", "pb")).toBe(120);
    expect(s.read("LIC-101", "sp")).toBe(50);
    expect(s.read("LT-101", "limitHH")).toBe(90);
    expect(s.read("LT-101", "limitH")).toBe(80);
  });

  it("別のプロジェクトのファイル・形式違いは読み込まない", () => {
    const s = new TankSimulator(def);
    const saved = collectParams(def, read(s));
    expect(diffParams({ ...saved, project: "other" }, def, read(s))).toMatchObject({ ok: false, error: expect.stringContaining("別のプロジェクト") });
    expect(diffParams({ hello: 1 }, def, read(s))).toMatchObject({ ok: false });
  });

  it("おかしな値・無い機器・対象外の項目は「反映しない」として理由を出す。版の違いは注意だけ", () => {
    const s = new TankSimulator(def);
    const saved = collectParams(def, read(s), { projectVersion: "old" });
    saved.params.push({ tag: "LIC-101", attribute: "pb", value: 0 }, { tag: "XX-999", attribute: "pb", value: 1 }, { tag: "LIC-101", attribute: "mode", value: 1 });
    const d = diffParams(saved, def, read(s), { projectVersion: "new" });
    expect(d.ok).toBe(true);
    expect(d.notes.join()).toContain("版が違います");
    const bad = d.rows.filter((r) => !r.ok).map((r) => r.reason);
    expect(bad).toHaveLength(3);
    expect(bad.join()).toContain("1〜1000");
    expect(bad.join()).toContain("この画面にない機器");
    expect(bad.join()).toContain("保存の対象ではない");
  });
});

describe("未保存の変更（案 A）", () => {
  it("セーブした後に変えた項目だけが出て、もう一度セーブすると 0 件", async () => {
    const s = new TankSimulator(def);
    let saved = collectParams(def, read(s));
    expect(unsavedParams(saved, def, read(s))).toEqual([]);
    await s.write(ref("LIC-101", "ti"), 240, "engineer");
    await s.write(ref("LIC-101", "mv"), 30, "operator"); // MV は保存の対象ではないので出ない
    expect(unsavedParams(saved, def, read(s))).toEqual([{ tag: "LIC-101", attribute: "ti", label: "TI（積分時間）", unit: "s", saved: 300, now: 240 }]);
    saved = collectParams(def, read(s));
    expect(unsavedParams(saved, def, read(s))).toEqual([]);
  });
});
