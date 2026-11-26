import { describe, expect, it } from "vitest";
import { TankSimulator } from "../src/sim/tankSimulator";
import { MemoryStore, PlcBridge, type Out } from "../src/bridge";
import type { ServerMessage } from "../src/core/protocol";
import type { ChangeEntry } from "../src/core/types";
import { FakePlc, map } from "./fakePlc";
import { loadScreen } from "./fixtures";

/**
 * 記録（HMI 07 の 1 章）。変更は「PLC の値が変わったこと」から取り、画面から採用されたものでなければ「画面以外」（ST-4）。
 * PLC の代わりにシミュレーター（偽の PLC）、データベースの代わりに MemoryStore を使う。
 */
const start = new Date(2026, 10, 25, 9, 0, 0);

function rig(store = new MemoryStore("v1"), sim?: unknown) {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const plcSim: any = sim ?? new TankSimulator(loadScreen(), { start });
  const plc = new FakePlc(plcSim);
  const b = new PlcBridge(loadScreen(), map, { now: () => plcSim.clock, store, name: "tank" });
  const sent: ServerMessage[] = [];
  const apply = (o: Out) => {
    for (const w of o.writes) plc.write(w);
    for (const c of o.toClient) sent.push(c.msg);
  };
  const run = (s = 1) => {
    for (let k = 0; k < s; k++) {
      plcSim.tick(1);
      plc.sync();
      const rs = b.readRanges();
      if (!rs.length) {
        apply(b.tick());
        continue;
      }
      for (const r of rs) b.onRead(r.address, plc.read(r.address, r.quantity));
      apply(b.poll());
    }
  };
  let id = 0;
  const write = (instance: string, attribute: string, value: unknown, as = "operator") => {
    const my = ++id;
    apply(b.onClient(JSON.stringify({ t: "write", id: my, ref: { instance, attribute }, value, as })));
    for (let k = 0; k < 3 && !sent.some((m) => m.t === "writeResult" && m.id === my); k++) run();
    return sent.find((m) => m.t === "writeResult" && m.id === my) as Extract<ServerMessage, { t: "writeResult" }>;
  };
  /** PLC に直接書く（画面以外：書き込みツール・既存の HMI の代わり）。PB_Pid の項目 10 = PB、書いた人 2 = エンジニア */
  const external = (tag: string, item: number, value: number) => plcSim.request(tag, item, value, 2);
  const screen = () => {
    const v = new Map<string, unknown>();
    for (const m of sent) if (m.t === "snapshot" || m.t === "update") for (const x of m.values) v.set(`${x.i}.${x.a}`, x.v);
    return v;
  };
  const demo = (act: string) => apply(b.onClient(JSON.stringify({ t: "demo", act })));
  return { b, store, plcSim, run, write, external, screen, demo, sent };
}

describe("記録（HMI 07）", () => {
  it("画面から書いて PLC が採用した変更は、書いた人の区分で残る。操作も SOE に残る", () => {
    const r = rig();
    r.run(3);
    expect(r.write("LIC-101", "pb", 150, "engineer").ok).toBe(true);
    expect(r.write("LIC-101", "sp", 55).ok).toBe(true);
    r.run();
    const ch = r.store.events({ kind: "change" });
    expect(ch.map((e) => [e.tag, e.attr, e.from, e.to, e.by])).toEqual([
      ["LIC-101", "sp", 50, 55, "operator"],
      ["LIC-101", "pb", 120, 150, "engineer"],
    ]);
    expect(ch[1].text).toBe("LIC-101 PB（比例帯） 120 → 150 %（エンジニア）");
    const ops = r.store.events({ kind: "op" });
    expect(ops.map((e) => e.text)).toEqual(["LIC-101.sp ← 55（運転員）", "LIC-101.pb ← 150（エンジニア）"]);
    expect((r.screen().get("LIC-101.changeLog") as ChangeEntry[]).map((e) => [e.attr, e.by])).toEqual([["sp", "operator"], ["pb", "engineer"]]);
  });

  it("断った操作も、理由と一緒に SOE に残る（変更は残らない）", () => {
    const r = rig();
    r.run(3);
    const w = r.write("LIC-101", "mv", 30);
    expect(w.ok).toBe(false);
    expect(r.store.events({ kind: "op" })[0].text).toBe(`LIC-101.mv ← 30（運転員）断った：${w.ok ? "" : w.reason}`);
    expect(r.store.events({ kind: "change" })).toEqual([]);
  });

  it("画面を通さずに PLC の値が変わったら「画面以外」で残る", () => {
    const r = rig();
    r.run(3);
    expect(r.external("LIC-101", 10, 90)).toBe(0);
    r.run();
    const [e] = r.store.events({ kind: "change" });
    expect([e.attr, e.from, e.to, e.by, e.text]).toEqual(["pb", 120, 90, "external", "LIC-101 PB（比例帯） 120 → 90 %（画面以外）"]);
    expect((r.screen().get("LIC-101.changeLog") as ChangeEntry[])[0]).toMatchObject({ attr: "pb", by: "external" });
  });

  it("Node-RED を起動し直すと、変更履歴とトレンドが記録から戻り、止まっていた間の変更は「画面以外（Node-RED 停止中）」で残る", () => {
    const store = new MemoryStore("v1");
    const first = rig(store);
    first.run(25); // トレンドが 3 点ほど
    first.write("LIC-101", "pb", 150, "engineer");
    first.run();
    first.b.close();
    // 止まっている間に PLC の値が変わる
    first.external("LIC-101", 11, 200); // TI
    const again = rig(store, first.plcSim);
    again.sent.length = 0;
    again.run(2);
    again.b.onClient(JSON.stringify({ t: "hello", v: 1 }));
    const ch = store.events({ kind: "change" });
    expect(ch[0]).toMatchObject({ attr: "ti", to: 200, by: "external", text: expect.stringContaining("（画面以外：Node-RED 停止中）") });
    const log = again.screen().get("LIC-101.changeLog") as ChangeEntry[];
    expect(log.map((e) => [e.attr, e.by])).toEqual([["ti", "external"], ["pb", "engineer"]]);
    const hist = again.screen().get("LT-101.history") as number[];
    expect(hist.length).toBeGreaterThanOrEqual(4); // 前の 3 点＋起動後
    expect(store.events({ kind: "system" }).length).toBe(2);
  });

  it("通信断の間の変更は、戻ったときに「画面以外（通信断の間）」で残る。通信断・復帰も残る", () => {
    const r = rig();
    r.run(3);
    r.demo("comm");
    r.run(5);
    r.external("LIC-101", 12, 5); // TD
    r.demo("comm");
    r.run(2);
    expect(r.store.events({ kind: "change" })[0]).toMatchObject({ attr: "td", to: 5, by: "external", text: expect.stringContaining("通信断の間") });
    expect(r.store.events({ kind: "comm" }).map((e) => e.to)).toEqual(["接続", "通信断", "接続"]);
  });

  it("警報の発生・確認・復帰が SOE に残る（判定した側も）", () => {
    const r = rig();
    r.run(3);
    r.plcSim.setTransmitterFault(true);
    r.run(3);
    r.write("LT-101", "ack", true);
    r.plcSim.setTransmitterFault(false);
    r.run(3);
    const al = r.store.events({ kind: "alarm", tag: "LT-101" }).reverse();
    expect(al.map((e) => [e.attr, e.to, e.by])).toEqual([["故障", "発生", "plc"], ["故障", "確認", "operator"], ["故障", "復帰", "plc"]]);
  });

  it("記録の受け口が無ければ何も残さない（シミュレーターと同じ動き）", () => {
    const sim = new TankSimulator(loadScreen(), { start });
    sim.tick(5);
    expect(() => sim.tick(5)).not.toThrow();
  });
});
