import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GenericSimulator, normalValue } from "../src/sim/genericSimulator";
import type { AlarmEntry, InterlockState, ScreenDef } from "../src/core/types";
import { loadScreen } from "./fixtures";
import { compareInterlocks, parseCeCsv } from "../src/core/ce";

/** どんな画面でも動く模擬（HMI 08 の 3.4）。タンクの画面と、AI が作った熱交換器の画面（試し 1）で確かめる */

const hx = (): ScreenDef => JSON.parse(readFileSync(resolve(__dirname, "../ai/trials/1_熱交換器/予備_画面定義.json"), "utf8"));
const alarms = (s: GenericSimulator) => (s.read("$system", "alarms") as AlarmEntry[]).filter((a) => !a.kind.includes("復帰"));
const num = (s: GenericSimulator, tag: string, attr = "pv") => s.read(tag, attr) as number;

describe("どんな画面でも動く模擬", () => {
  it("ふだんの値は正常範囲の中ほど（警報の内側）", () => {
    const i = (alarms: object, lo = 0, hi = 100) => ({ tag: "X-1", template: "AnalogInput", description: "", params: { rangeLo: lo, rangeHi: hi, alarms } });
    expect(normalValue(i({ h: { limit: 80, priority: 5 }, l: { limit: 20, priority: 5 } }))).toBe(50);
    expect(normalValue(i({ h: { limit: 95, priority: 5 }, hh: { limit: 105, priority: 8 } }, 0, 150))).toBe(47.5);
    expect(normalValue(i({ l: { limit: 10, priority: 5 }, ll: { limit: 5, priority: 8 } }, 0, 50))).toBe(30);
    expect(normalValue(i({}))).toBe(50);
  });

  it("熱交換器：起動から 10 分、警報なし。調節計は自動で、PV は SP の近く", () => {
    const s = new GenericSimulator(hx());
    s.tick(600);
    expect(alarms(s)).toEqual([]);
    expect(s.read("TIC-201", "mode")).toBe("AUT");
    expect(Math.abs(num(s, "TIC-201") - num(s, "TIC-201", "sp"))).toBeLessThan(2);
    expect(s.read("P-201", "state")).toBe("on");
    expect(s.read("XV-201", "state")).toBe("on");
  });

  it("熱交換器：SP を 80 → 90 ℃ にすると、PV がついていく（逆動作の調節計と、MV を上げると上がるプロセス）", async () => {
    const s = new GenericSimulator(hx());
    s.tick(60);
    expect((await s.write({ instance: "TIC-201", attribute: "sp" }, 90, "operator")).ok).toBe(true);
    const mv0 = num(s, "TIC-201", "mv");
    s.tick(900);
    expect(num(s, "TIC-201", "mv")).toBeGreaterThan(mv0);
    expect(Math.abs(num(s, "TT-201") - 90)).toBeLessThan(2);
  });

  it("熱交換器：出口温度を 110 ℃ にすると HH の警報、IL-201 で蒸気遮断弁が閉まる", () => {
    const s = new GenericSimulator(hx());
    s.tick(60);
    s.setValue("TT-201", 110);
    s.tick(20);
    expect(alarms(s).map((a) => `${a.tag} ${a.kind}`)).toEqual(expect.arrayContaining(["TT-201 HH", "TT-201 H"]));
    expect((s.read("IL-201", "state") as InterlockState).active).toBe(true);
    expect(s.read("XV-201", "state")).toBe("off");
    expect(s.read("XV-201", "interlock")).toBe(true);
    expect(s.read("P-201", "state")).toBe("on"); // C&E表にないポンプは止めない
  });

  it("熱交換器：伝送器の故障で、故障の警報と調節計の MAN", () => {
    const s = new GenericSimulator(hx());
    s.tick(60);
    s.setFault("TT-201", true);
    s.tick(2);
    expect(alarms(s).some((a) => a.tag === "TT-201" && a.kind === "故障")).toBe(true);
    expect(s.read("TIC-201", "mode")).toBe("MAN");
  });

  it("タンクの画面でも動く：接点を動作にすると IL-101 で受入ポンプ停止・遮断弁閉", () => {
    const s = new GenericSimulator(loadScreen());
    s.tick(60);
    expect(alarms(s)).toEqual([]);
    s.setDigital("LSHH-101", true);
    s.tick(10);
    expect(alarms(s).some((a) => a.tag === "LSHH-101")).toBe(true);
    expect(s.read("P-101", "state")).toBe("off");
    expect(s.read("XV-101", "state")).toBe("off");
  });

  it("C&E表の遅延：流量 LL が 5 秒続いてからトリップ。C&E表と遅延が違えば C-10", () => {
    const d = hx();
    const ce = parseCeCsv(readFileSync(resolve(__dirname, "../ai/trials/1_熱交換器/CE表.csv"), "utf8"));
    expect(ce[0].causes.find((c) => c.tag === "FT-201")?.delay).toBe(5);
    expect(compareInterlocks(d.interlocks!, ce)).toEqual(["IL-201：原因の遅延が C&E表と違う"]);
    d.interlocks![0].causes.find((c) => c.tag === "FT-201")!.delay = 5;
    expect(compareInterlocks(d.interlocks!, ce)).toEqual([]);
    const s = new GenericSimulator(d);
    s.tick(60);
    s.setValue("FT-201", 2);
    s.tick(4);
    expect(alarms(s).some((a) => a.tag === "FT-201" && a.kind === "LL")).toBe(true);
    expect((s.read("IL-201", "state") as InterlockState).active).toBe(false);
    s.tick(6);
    expect((s.read("IL-201", "state") as InterlockState).active).toBe(true);
  });

  it("値を動かすのをやめると、ふだんの動きに戻る", () => {
    const s = new GenericSimulator(hx());
    s.setValue("FT-201", 3);
    s.tick(10);
    expect(num(s, "FT-201")).toBeLessThan(5);
    s.setValue("FT-201", undefined);
    s.tick(300);
    expect(Math.abs(num(s, "FT-201") - 30)).toBeLessThan(2);
  });
});
