import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MemoryStore, ProxyBridge, type ModbusWrite, type Out, type ProxyMap } from "../src/bridge";
import { TankSimulator } from "../src/sim/tankSimulator";
import type { ServerMessage } from "../src/core/protocol";
import type { AlarmEntry, InterlockState } from "../src/core/types";
import { loadScreen } from "./fixtures";

/**
 * 代行モード（HMI 06 の 12 章）。既存システム風の PLC の代わりに、番地を試験から直接置く偽の PLC を使う。
 */
const map = JSON.parse(readFileSync(new URL("../projects/tank/node-red/tank-legacy.json", import.meta.url), "utf8")) as ProxyMap;

/** REAL を下位ワードが先で置く */
function putReal(regs: Map<number, number>, a: number, v: number) {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, v);
  regs.set(a, dv.getUint16(2));
  regs.set(a + 1, dv.getUint16(0));
}
const real = putReal;

function rig(store?: MemoryStore) {
  const regs = new Map<number, number>();
  let accept = true;
  const real = (a: number, v: number) => putReal(regs, a, v);
  // 起動直後の既存の PLC：液面 49.6 %、運転・開、AUT
  regs.set(0, 496).set(1, 352).set(2, 463).set(3, 0b00110).set(10, 1).set(11, 1).set(12, 1);
  real(2048, 50); real(2050, 44.6); real(2052, 120); real(2054, 300); real(2056, 0);
  let clock = new Date(2026, 10, 25, 9, 0, 0);
  const b = new ProxyBridge(loadScreen(), map, { now: () => clock, store });
  const sent: ServerMessage[] = [];
  const writes: ModbusWrite[] = [];
  const apply = (o: Out) => {
    for (const w of o.writes) {
      writes.push(w);
      if (accept) w.values.forEach((v, k) => regs.set(w.address + k, v));
    }
    for (const c of o.toClient) sent.push(c.msg);
  };
  const cycle = (s = 1) => {
    for (let k = 0; k < s; k++) {
      clock = new Date(clock.getTime() + 1000);
      for (const r of b.readRanges()) b.onRead(r.address, Array.from({ length: r.quantity }, (_, j) => regs.get(r.address + j) ?? 0));
      apply(b.poll());
    }
  };
  const screen = () => {
    const v = new Map<string, unknown>();
    for (const m of sent) if (m.t === "snapshot" || m.t === "update") for (const x of m.values) v.set(`${x.i}.${x.a}`, x.v);
    return v;
  };
  let id = 0;
  const write = (instance: string, attribute: string, value: unknown, as = "operator") => {
    const my = ++id;
    apply(b.onClient(JSON.stringify({ t: "write", id: my, ref: { instance, attribute }, value, as })));
    for (let k = 0; k < 4 && !sent.some((m) => m.t === "writeResult" && m.id === my); k++) cycle();
    const r = sent.find((m) => m.t === "writeResult" && m.id === my) as Extract<ServerMessage, { t: "writeResult" }>;
    return r.ok ? { ok: true } : { ok: false, reason: r.reason };
  };
  const hello = () => apply(b.onClient(JSON.stringify({ t: "hello", v: 1 })));
  return { b, regs, sent, writes, cycle, screen, write, hello, setAccept: (x: boolean) => (accept = x) };
}

describe("ProxyBridge（代行モード）", () => {
  it("読む値から、シミュレーターと同じ属性の組を作る（既存の PLC に無い値は null）。判定：Node-RED の印が付く", () => {
    const r = rig();
    r.cycle(2);
    r.hello();
    const v = r.screen();
    const sim = new TankSimulator(loadScreen()) as unknown as { values: Map<string, unknown> };
    // 既存の PLC には調節弁の出力ブロック（PB_AnaOut）が無いので、弁の開度の属性だけはシミュレーターにしか無い
    expect([...sim.values.keys()].filter((k) => !v.has(k))).toEqual(["LIC-101.valveOpen", "LIC-101.valvePos", "LIC-101.valveMode"]);
    expect([...v.keys()].filter((k) => !sim.values.has(k))).toEqual(["$system.alarmJudge"]);
    expect(v.get("$system.alarmJudge")).toBe("node-red");
    expect(v.get("LT-101.pv")).toBeCloseTo(49.6, 3);
    expect(v.get("PT-101.pv")).toBeCloseTo(0.463, 4);
    expect(v.get("LIC-101.mode")).toBe("AUT");
    expect(v.get("LIC-101.sp")).toBe(50);
    expect(v.get("P-101.state")).toBe("on");
    expect(v.get("XV-101.state")).toBe("on");
    expect(v.get("P-101.runHours")).toBeNull();
    expect(v.get("XV-101.travel")).toBeNull();
    expect((v.get("IL-101.state") as InterlockState).active).toBe(false);
  });

  it("警報（H・HH・ヒステリシス）と計器故障を Blocks の PB_AnaMon で判定する", () => {
    const r = rig();
    r.cycle(2);
    r.regs.set(0, 805); // 80.5 %（H 80）
    r.cycle(2);
    let al = r.screen().get("$system.alarms") as AlarmEntry[];
    expect(al.map((a) => [a.tag, a.kind, a.by])).toEqual([["LT-101", "H", "node-red"]]);
    r.regs.set(0, 795); // 79.5 %：ヒステリシス 1 % の中なのでまだ戻らない
    r.cycle(2);
    expect((r.screen().get("$system.alarms") as AlarmEntry[])[0].kind).toBe("H");
    r.regs.set(0, 785); // 78.5 %：戻る（未確認なので（復帰）で残る）
    r.cycle(2);
    expect((r.screen().get("$system.alarms") as AlarmEntry[])[0].kind).toBe("H（復帰）");
    r.regs.set(0, (-50) & 0xffff); // 3.2 mA 相当（−5 %）
    r.cycle(10);
    al = r.screen().get("$system.alarms") as AlarmEntry[];
    expect(al.some((a) => a.tag === "LT-101" && a.kind === "故障" && a.by === "node-red")).toBe(true);
    expect(r.screen().get("LT-101.quality")).toBe("bad");
    expect(r.screen().get("LIC-101.blockStatus")).toBe("IOP");
  });

  it("許可リスト：snapshot で書ける属性を知らせ、許可していない書き込みは断る", () => {
    const r = rig();
    r.cycle(2);
    r.hello();
    const snap = r.sent.find((m) => m.t === "snapshot") as Extract<ServerMessage, { t: "snapshot" }>;
    expect(snap.writable).toContain("LIC-101.sp");
    expect(snap.writable).toContain("P-101.command");
    expect(snap.writable).toContain("LT-101.ack");
    expect(snap.writable).not.toContain("LIC-101.mode");
    expect(snap.writable).not.toContain("XV-101.command");
    for (const [i, a, v, as] of [["LIC-101", "mode", "MAN", "operator"], ["LIC-101", "pb", 100, "engineer"], ["XV-101", "command", "off", "operator"], ["IL-101", "resetRequest", true, "operator"], ["LT-101", "limitH", 85, "engineer"]] as const) {
      expect([i, a, r.write(i, a, v, as)]).toEqual([i, a, { ok: false, reason: "この項目は書き込みを許可していません" }]);
    }
    expect(r.writes).toEqual([]);
  });

  it("SP とポンプの指令は直接書き、読み戻した値が出る。画面と同じ検査は先に行う", () => {
    const r = rig();
    r.cycle(2);
    expect(r.write("LIC-101", "sp", 55.5)).toEqual({ ok: true });
    expect(r.writes.at(-1)!.address).toBe(2048);
    expect(r.screen().get("LIC-101.sp")).toBe(55.5);
    expect(JSON.stringify(r.screen().get("LIC-101.changeLog"))).toContain('"to":55.5');
    expect(r.write("LIC-101", "sp", 150)).toEqual({ ok: false, reason: "SP はレンジ（0〜100 %）内で入力してください" });
    expect(r.write("P-101", "command", "off")).toEqual({ ok: true });
    expect(r.writes.at(-1)).toEqual({ address: 11, values: [0] });
    expect(r.screen().get("P-101.state")).toBe("transit"); // 指令は停止、まだ運転のアンサー
    r.regs.set(3, 0b00100);
    r.cycle();
    expect(r.screen().get("P-101.state")).toBe("off");
  });

  it("PLC が値を採用しなければ（読み戻しが変わらない）2 秒で断る", () => {
    const r = rig();
    r.cycle(2);
    r.setAccept(false);
    expect(r.write("LIC-101", "sp", 52)).toEqual({ ok: false, reason: "PLC が値を採用しませんでした（読み戻した値が変わりません）" });
  });

  it("インターロック：トリップのビットと原因（LSHH）から状態を作る。ファーストアウトは無い", () => {
    const r = rig();
    r.cycle(2);
    r.regs.set(3, 0b11001); // LSHH 動作・XV 閉・トリップ
    r.regs.set(11, 0).set(12, 0);
    r.cycle(2);
    const s = r.screen().get("IL-101.state") as InterlockState;
    expect(s).toEqual({ active: true, causes: { "LSHH-101": true }, firstOut: null, firstOutTime: null, resetReady: false });
    expect(r.screen().get("P-101.interlock")).toBe(true);
    expect((r.screen().get("$system.alarms") as AlarmEntry[]).some((a) => a.tag === "LSHH-101" && a.kind === "動作" && a.by === "node-red")).toBe(true);
    r.regs.set(3, 0b11000); // LSHH 戻り
    r.cycle(2);
    expect((r.screen().get("IL-101.state") as InterlockState).resetReady).toBe(true);
  });

  it("デモの筋書き：既存の HMI の操作の代わりに書く（許可リストとは別）", () => {
    const r = rig();
    r.cycle(1);
    const w = (act: string, value?: unknown) => r.b.onClient(JSON.stringify({ t: "demo", act, value })).writes;
    expect(w("fault")).toEqual([{ address: 20, values: [2] }]);
    expect(w("speed", 10)).toEqual([{ address: 21, values: [10] }]);
    expect(w("high")).toEqual([{ address: 10, values: [0] }, { address: 2050, values: [0, 16544] }]);
  });

  it("記録：SP の変更（画面から・既存の HMI から）、Node-RED が判定した警報、インターロックの動作が残る（HMI 07）", () => {
    const store = new MemoryStore("v1");
    const r = rig(store);
    r.cycle(2);
    expect(r.write("LIC-101", "sp", 55)).toEqual({ ok: true });
    r.cycle();
    real(r.regs, 2048, 48); // 既存の HMI が SP を変える
    r.cycle();
    expect(store.events({ kind: "change" }).map((e) => [e.to, e.by])).toEqual([[48, "external"], [55, "operator"]]);
    r.regs.set(3, 0b11001).set(11, 0).set(12, 0); // LSHH 動作・トリップ
    r.cycle(2);
    expect(store.events({ kind: "interlock" })[0].text).toBe("IL-101 動作（原因 LSHH-101）");
    expect(store.events({ kind: "alarm", tag: "LSHH-101" })[0]).toMatchObject({ to: "発生", by: "node-red" });
  });
});
