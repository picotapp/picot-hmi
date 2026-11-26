import { describe, expect, it } from "vitest";
import { TankSimulator } from "../src/sim/tankSimulator";
import { PlcBridge, type ModbusWrite, type Out } from "../src/bridge";
import { FakePlc, map } from "./fakePlc";
import type { ServerMessage } from "../src/core/protocol";
import { loadScreen } from "./fixtures";

/**
 * Node-RED の部品（PlcBridge）を、番地の表どおりの Modbus の像を通して確かめる（HMI 06 の 11.4）。
 * PLC の代わりにシミュレーターを置き（偽の PLC）、直接動かしたシミュレーター（双子）と同じ画面の値・同じ答えになるかを見る。
 */
const start = new Date(2026, 10, 22, 14, 30, 0);


function rig() {
  const plcSim: any = new TankSimulator(loadScreen(), { start });
  const twin: any = new TankSimulator(loadScreen(), { start });
  const plc = new FakePlc(plcSim);
  const b = new PlcBridge(loadScreen(), map, { now: () => plcSim.clock });
  const sent: ServerMessage[] = [];
  const order: number[] = [];
  const apply = (o: Out) => {
    for (const w of o.writes) {
      order.push(w.address);
      plc.write(w);
    }
    for (const c of o.toClient) sent.push(c.msg);
  };
  const cycle = () => {
    plc.sync();
    for (const r of b.readRanges()) b.onRead(r.address, plc.read(r.address, r.quantity));
    apply(b.poll());
  };
  /** 両方を dt 秒進めて、1 回読む */
  const run = (s: number) => {
    for (let k = 0; k < s; k++) {
      plcSim.tick(1);
      twin.tick(1);
      cycle();
    }
  };
  let id = 0;
  /** 画面から書き込み → 1 回読む → 返事。双子にも同じ書き込みをして答えを返す */
  const write = async (instance: string, attribute: string, value: unknown, as = "operator") => {
    const myId = ++id;
    apply(b.onClient(JSON.stringify({ t: "write", id: myId, ref: { instance, attribute }, value, as })));
    for (let k = 0; k < 3 && !sent.some((m) => m.t === "writeResult" && m.id === myId); k++) cycle();
    const got = sent.find((m) => m.t === "writeResult" && m.id === myId) as Extract<ServerMessage, { t: "writeResult" }> | undefined;
    const expected = await twin.write({ instance, attribute }, value, as);
    return { got: got ? (got.ok ? { ok: true } : { ok: false, reason: got.reason }) : undefined, expected };
  };
  /** 画面が受け取った値（snapshot と update を順に重ねたもの） */
  const screen = () => {
    const v = new Map<string, unknown>();
    for (const m of sent) if (m.t === "snapshot" || m.t === "update") for (const x of m.values) v.set(`${x.i}.${x.a}`, x.v);
    return v;
  };
  /** 数は有効数字 6 桁で比べる（Modbus の REAL は 32 bit、PlcBridge は 7 桁に丸める） */
  const norm = (x: unknown): unknown => JSON.parse(JSON.stringify(x ?? null), (_k, y) => (typeof y === "number" ? Number(y.toPrecision(6)) : y));
  const same = () => {
    const v = screen();
    for (const [k, x] of twin.values as Map<string, { value: unknown }>) {
      if (k.endsWith(".history")) continue; // トレンドは取る時刻が違う（Node-RED は自分の時計で 10 s ごと）
      expect([k, norm(v.get(k))]).toEqual([k, norm(x.value)]);
    }
    expect([...v.keys()].filter((k) => !twin.values.has(k))).toEqual([]);
  };
  /** 故障を入れる・直す（双子と同じく、時間を進めずにすぐ読む） */
  const fault = (on: boolean) => {
    plcSim.setTransmitterFault(on);
    twin.setTransmitterFault(on);
    cycle();
  };
  return { b, plc, plcSim, twin, sent, order, apply, cycle, run, write, screen, same, fault };
}

describe("PlcBridge（Node-RED の部品）", () => {
  it("読む範囲は 125 ワード以内にまとまり、番地の表の読む行をすべて含む", () => {
    const b = new PlcBridge(loadScreen(), map);
    const rs = b.readRanges();
    expect(rs.every((r) => r.quantity <= 125)).toBe(true);
    for (const r of map.rows.filter((x) => x.dir === "read")) {
      expect(rs.some((x) => r.modbus >= x.address && r.modbus < x.address + x.quantity)).toBe(true);
    }
  });

  it("シミュレーターの記録の項目は番地の表と同じ（ST の写しとそろっている）", () => {
    const rec = new TankSimulator(loadScreen()).records();
    for (const tag of new Set(map.rows.filter((r) => r.tag !== "$system").map((r) => r.tag))) {
      expect([tag, Object.keys(rec[tag]).sort()]).toEqual([tag, map.rows.filter((r) => r.tag === tag && r.dir === "read").map((r) => r.field).sort()]);
    }
  });

  it("つないで hello を送ると、snapshot と通信の状態が返り、画面の値はシミュレーターと同じ", () => {
    const r = rig();
    r.run(2);
    r.apply(r.b.onClient(JSON.stringify({ t: "hello", v: 1 }), "s1"));
    expect(r.sent.some((m) => m.t === "snapshot" && m.values.length > 50)).toBe(true);
    expect(r.sent.filter((m) => m.t === "status").at(-1)).toEqual({ t: "status", status: "connected" });
    r.same();
  });

  it("書き込みは値を先に、Tag〜Seq を 1 回で後に書き、返事の文はシミュレーターと同じ", async () => {
    const r = rig();
    r.run(2);
    const cases: [string, string, unknown, string?][] = [
      ["LIC-101", "sp", 55],
      ["LIC-101", "pb", 80], // 運転員は書けない
      ["LIC-101", "pb", 80, "engineer"],
      ["LIC-101", "mv", 10], // AUT 中は断る
      ["LT-101", "limitH", 95, "engineer"], // HH より上
      ["LT-101", "limitH", 85, "engineer"],
      ["P-101", "command", "off"],
      ["IL-101", "resetRequest", true], // 動作していない
      ["P-101", "opeMark", "点検"],
    ];
    for (const [i, a, v, as] of cases) {
      const res = await r.write(i, a, v, as);
      expect([i, a, v, res.got]).toEqual([i, a, v, res.expected]);
    }
    const box = (f: string) => map.rows.find((x) => x.tag === "$system" && x.field === f)!.modbus;
    expect(r.order.slice(0, 2)).toEqual([box("BoxValue"), box("BoxTag")]);
    r.run(5);
    r.same();
  });

  it("計器故障・液面を上げてトリップ・リセットまで、画面の値と答えがシミュレーターと同じ", async () => {
    const r = rig();
    r.run(5);
    r.fault(true);
    r.run(5);
    r.same();
    expect((await r.write("LIC-101", "mode", "AUT")).got).toMatchObject({ ok: false, reason: "PV が異常（BAD）のため AUT にできません" });
    await r.write("LT-101", "ack", true);
    r.fault(false);
    r.run(5);
    r.same();
    await r.write("LIC-101", "mode", "MAN");
    await r.write("LIC-101", "mv", 5);
    let t = 0;
    while (!(r.screen().get("IL-101.state") as { active: boolean }).active && t++ < 4000) r.run(1);
    r.run(3);
    r.same();
    const refused = await r.write("P-101", "command", "on");
    expect(refused.got).toEqual(refused.expected);
    expect(refused.got).toMatchObject({ ok: false, reason: "インターロック IL-101 動作中のため操作できません" });
    await r.write("LIC-101", "mode", "AUT");
    while (!(r.screen().get("IL-101.state") as { resetReady: boolean }).resetReady && t++ < 8000) r.run(1);
    const reset = await r.write("IL-101", "resetRequest", true);
    expect(reset.got).toEqual({ ok: true });
    r.run(3);
    r.same();
  }, 20000);

  it("生存カウンターが 3 秒止まると通信断、待っている書き込みは断る。デモの「通信断」でも同じ", () => {
    const r = rig();
    r.run(2);
    // PLC が止まった（時計は進むが、生存カウンターが変わらない）
    for (let k = 0; k < 4; k++) {
      r.plcSim.clock = new Date(r.plcSim.clock.getTime() + 1000);
      r.cycle();
    }
    expect(r.sent.filter((m) => m.t === "status").at(-1)).toEqual({ t: "status", status: "disconnected" });
    r.apply(r.b.onClient(JSON.stringify({ t: "write", id: 99, ref: { instance: "LIC-101", attribute: "sp" }, value: 50, as: "operator" })));
    expect(r.sent.at(-1)).toEqual({ t: "writeResult", id: 99, ok: false, reason: "通信断のため操作できません" });
    r.run(2);
    expect(r.sent.filter((m) => m.t === "status").at(-1)).toEqual({ t: "status", status: "connected" });
    r.apply(r.b.onClient(JSON.stringify({ t: "demo", act: "comm" })));
    expect(r.b.readRanges()).toEqual([]);
    expect(r.sent.filter((m) => m.t === "status").at(-1)).toEqual({ t: "status", status: "disconnected" });
    r.apply(r.b.onClient(JSON.stringify({ t: "demo", act: "comm" })));
    r.run(2);
    expect(r.sent.filter((m) => m.t === "status").at(-1)).toEqual({ t: "status", status: "connected" });
  });

  it("PLC が返事をしなければ 2 秒で「PLC が応答しません」", () => {
    const r = rig();
    r.run(2);
    // 書き込みを PLC に届けない
    r.b.onClient(JSON.stringify({ t: "write", id: 7, ref: { instance: "LIC-101", attribute: "sp" }, value: 52, as: "operator" }), "s");
    r.run(3);
    expect(r.sent.find((m) => m.t === "writeResult" && m.id === 7)).toMatchObject({ ok: false, reason: expect.stringContaining("PLC が応答しません") });
  });

  it("デモの筋書き：加熱・故障は %MW20 のビット、速さは %MW21", () => {
    const r = rig();
    r.run(1);
    const reg = (f: string) => map.rows.find((x) => x.tag === "$system" && x.field === f)!.modbus;
    const w: ModbusWrite[] = [];
    for (const [act, value] of [["heat"], ["fault"], ["cool"], ["speed", 10]] as [string, unknown][]) w.push(...r.b.onClient(JSON.stringify({ t: "demo", act, value })).writes);
    expect(w).toEqual([
      { address: reg("Scenario"), values: [1] },
      { address: reg("Scenario"), values: [3] },
      { address: reg("Scenario"), values: [2] },
      { address: reg("Speed"), values: [10] },
    ]);
  });
});
