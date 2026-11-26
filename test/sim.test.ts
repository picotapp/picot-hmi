import { describe, expect, it } from "vitest";
import { TankSimulator } from "../src/sim/tankSimulator";
import type { AlarmEntry, AttrValue, InterlockState } from "../src/core/types";
import { loadScreen } from "./fixtures";

const sim = () => new TankSimulator(loadScreen());
const alarms = (s: TankSimulator) => s.read("$system", "alarms") as AlarmEntry[];
const il = (s: TankSimulator) => s.read("IL-101", "state") as InterlockState;
const W = { instance: "", attribute: "" };
const ref = (instance: string, attribute: string) => ({ ...W, instance, attribute });

describe("定常状態", () => {
  it("初期状態では液面は SP 付近で安定し、警報もインターロックも出ていない", () => {
    const s = sim();
    s.tick(600);
    expect(Math.abs((s.read("LT-101", "pv") as number) - 50)).toBeLessThan(2);
    expect(alarms(s)).toEqual([]);
    expect(il(s).active).toBe(false);
  });

  it("トレンド用の履歴は起動直後から 60 点ある", () => {
    expect((sim().read("LT-101", "history") as number[]).length).toBe(60);
  });
});

describe("書き込みの調停（基本設計 H-4・H-7、DS-2）", () => {
  it("AUT 中の MV 変更は拒否され、MAN なら受け付ける", async () => {
    const s = sim();
    expect(await s.write(ref("LIC-101", "mv"), 30, "operator")).toMatchObject({ ok: false });
    expect(await s.write(ref("LIC-101", "mode"), "MAN", "operator")).toEqual({ ok: true });
    expect(await s.write(ref("LIC-101", "mv"), 30, "operator")).toEqual({ ok: true });
    expect(s.read("LIC-101", "mv")).toBe(30);
  });

  it("LIC-101 は PICOT Blocks の PB_Pid：MAN で SP を変えてから AUT にしても MV は跳ねない（速度形）", async () => {
    const s = sim();
    await s.write(ref("LIC-101", "mode"), "MAN", "operator");
    await s.write(ref("LIC-101", "sp"), 80, "operator");
    const mv = s.read("LIC-101", "mv") as number;
    expect(await s.write(ref("LIC-101", "mode"), "AUT", "operator")).toEqual({ ok: true });
    expect(s.read("LIC-101", "mv")).toBeCloseTo(mv, 5);
    expect(await s.write(ref("LIC-101", "mode"), "CAS", "operator")).toMatchObject({ ok: false, reason: expect.stringContaining("上位") });
  });

  it("運転員はエンジニアの属性（PB）とブロックの属性（PV）を書けない", async () => {
    const s = sim();
    expect(await s.write(ref("LIC-101", "pb"), 50, "operator")).toMatchObject({ ok: false });
    expect(await s.write(ref("LT-101", "pv"), 1, "operator")).toMatchObject({ ok: false });
  });

  it("レンジ外の SP は拒否する（OP-4）", async () => {
    expect(await sim().write(ref("LIC-101", "sp"), 150, "operator")).toMatchObject({ ok: false });
  });

  it("通信断の間は操作を受け付けない", async () => {
    const s = sim();
    s.setStatus("disconnected");
    expect(await s.write(ref("LIC-101", "sp"), 60, "operator")).toMatchObject({ ok: false });
  });
});

describe("受付箱（PB_ReqDispatch）", () => {
  it("画面の書き込みは受付箱を通る：1 件ごとに BoxAck が BoxSeq に追いつき、生存カウンターは毎スキャン進む", async () => {
    const s = sim();
    // 中身を見るため private を読む（Node-RED が Modbus で読む受付箱の値に当たる）
    const d = (s as unknown as { disp: { BoxAck: number; BoxResult: number; Alive: number }; box: { BoxSeq: number } });
    const seq0 = d.box.BoxSeq;
    expect(await s.write(ref("LIC-101", "sp"), 60, "operator")).toEqual({ ok: true });
    expect(d.box.BoxSeq).toBe(seq0 + 1);
    expect(d.disp.BoxAck).toBe(seq0 + 1);
    expect(d.disp.BoxResult).toBe(0);
    // 動作していないインターロックのリセットは PB_Intlk が断る（結果 10）。受付箱は結果を運ぶだけ
    expect(await s.write(ref("IL-101", "resetRequest"), true, "operator")).toMatchObject({ ok: false });
    expect(d.box.BoxSeq).toBe(seq0 + 2);
    expect(d.disp.BoxResult).toBe(10);
    const alive = d.disp.Alive;
    s.tick(3);
    expect(d.disp.Alive).toBe(alive + 3);
  });
});

describe("インターロック IL-101（C&E表どおり）", () => {
  // 払い出しを絞って液面を上げ、インターロックが動作した直後で止める
  const trip = () => {
    const s = sim();
    s.provokeHighLevel();
    for (let t = 0; t < 7200 && !il(s).active; t += 10) s.tick(10);
    s.tick(10); // 弁・ポンプが動き終わるまで
    return s;
  };

  it("液面が上がると LSHH-101 が動作し、XV-101 閉・P-101 停止。ファーストアウトは LSHH-101", () => {
    const s = trip();
    expect(s.read("LSHH-101", "active")).toBe(true);
    expect(il(s)).toMatchObject({ active: true, firstOut: "LSHH-101", resetReady: false });
    expect(s.read("XV-101", "state")).toBe("off");
    expect(s.read("P-101", "state")).toBe("off");
    expect(s.read("P-101", "interlock")).toBe(true);
    expect(alarms(s).map((a) => a.tag)).toEqual(expect.arrayContaining(["LSHH-101", "LT-101"]));
  });

  it("トリップしたスキャンで機器の目標が安全側になる（PB_Intlk を機器より先に呼ぶ）。時刻は LSHH-101 が動作した時刻", () => {
    const s = sim();
    s.provokeHighLevel();
    for (let t = 0; t < 72000 && !il(s).active; t++) s.tick(1);
    expect(il(s).active).toBe(true);
    expect(s.read("XV-101", "target")).toBe("off");
    expect(s.read("P-101", "target")).toBe("off");
    expect(il(s).causes["LSHH-101"]).toBe(true);
    expect(il(s).firstOutTime).toMatch(/^\d\d:\d\d:\d\d$/);
  });

  it("運転員がリセットを断られる理由：動作していない・原因が残っている", async () => {
    const s = sim();
    expect(await s.write(ref("IL-101", "resetRequest"), true, "operator")).toEqual({ ok: false, reason: "インターロックは動作していません" });
  });

  it("インターロック中は起動を拒否し、原因が復帰するまでリセットもできない", async () => {
    const s = trip();
    expect(await s.write(ref("P-101", "command"), "on", "operator")).toMatchObject({ ok: false, reason: expect.stringContaining("IL-101") });
    expect(await s.write(ref("IL-101", "resetRequest"), true, "operator")).toEqual({ ok: false, reason: "原因が復帰していないためリセットできません" });
  });

  it("液面を下げて原因が復帰したらリセットでき、その後は起動できる", async () => {
    const s = trip();
    await s.write(ref("LIC-101", "mv"), 100, "operator");
    s.tick(1800);
    expect(il(s).resetReady).toBe(true);
    expect(await s.write(ref("IL-101", "resetRequest"), true, "operator")).toEqual({ ok: true });
    expect(il(s).active).toBe(false);
    expect(await s.write(ref("P-101", "command"), "on", "operator")).toEqual({ ok: true });
    s.tick(3);
    expect(s.read("P-101", "state")).toBe("on");
  });
});

describe("警報（PLC 側で判定、ISA-18.2 の流儀）", () => {
  it("高温で TT-101 の H 警報（優先度 5）が出て、確認すると acked になる", async () => {
    const s = sim();
    s.setHeat(true);
    s.tick(600);
    const a = alarms(s).find((x) => x.tag === "TT-101" && x.kind === "H");
    expect(a).toMatchObject({ priority: 5, acked: false });
    await s.write(ref("TT-101", "ack"), true, "operator");
    expect(alarms(s).find((x) => x.tag === "TT-101" && x.kind === "H")?.acked).toBe(true);
  });

  it("未確認のまま復帰した警報は残り、確認すると消える", async () => {
    const s = sim();
    s.setHeat(true);
    s.tick(600);
    s.setHeat(false);
    s.tick(1800);
    expect(alarms(s).some((x) => x.tag === "TT-101" && x.kind === "H（復帰）")).toBe(true);
    await s.write(ref("TT-101", "ack"), true, "operator");
    expect(alarms(s).some((x) => x.tag === "TT-101")).toBe(false);
  });

  it("計器故障で LT-101 は BAD、LIC-101 は MAN に落ち、AUT に戻せない", async () => {
    const s = sim();
    s.setTransmitterFault(true);
    s.tick(1);
    expect(s.read("LT-101", "quality")).toBe("bad");
    expect(s.read("LT-101", "pv")).toBeNull();
    expect(s.read("LIC-101", "mode")).toBe("MAN");
    expect(await s.write(ref("LIC-101", "mode"), "AUT", "operator")).toMatchObject({ ok: false });
  });

  it("伝送器は PICOT Blocks の PB_AnaMon：故障の警報に入力の電流が出て、戻すと Good に戻る", async () => {
    const s = sim();
    s.setTransmitterFault(true);
    expect(alarms(s).find((x) => x.tag === "LT-101" && x.kind === "故障")?.text).toContain("3.2 mA");
    expect(s.read("LT-101", "qualityCause")).toBe("device");
    s.setTransmitterFault(false);
    s.tick(1);
    expect(s.read("LT-101", "quality")).toBe("good");
    expect(s.read("LT-101", "pv")).toBeCloseTo(49.6, 0);
  });

  it("伝送器の停止（mode）はエンジニアだけ。停止中は警報を出さない（Blocks M-4）", async () => {
    const s = sim();
    expect(await s.write(ref("TT-101", "mode"), "outOfService", "operator")).toMatchObject({ ok: false });
    expect(await s.write(ref("TT-101", "mode"), "outOfService", "engineer")).toEqual({ ok: true });
    expect(s.read("TT-101", "mode")).toBe("outOfService");
    s.setHeat(true);
    s.tick(600);
    expect(alarms(s).some((x) => x.tag === "TT-101")).toBe(false);
    expect(await s.write(ref("TT-101", "mode"), "on", "engineer")).toEqual({ ok: true });
    s.tick(1);
    expect(alarms(s).some((x) => x.tag === "TT-101" && x.kind === "H")).toBe(true);
  });
});

describe("通信断（DS-1）", () => {
  it("通信断にすると購読者に stale=true が届く", () => {
    const s = sim();
    const got: AttrValue[] = [];
    s.subscribe(ref("LT-101", "pv"), (v) => got.push(v));
    s.setStatus("disconnected");
    expect(got.at(-1)?.stale).toBe(true);
  });
});

describe("外の分野から取り入れた機能（①入力規制、②予測、③変更履歴）", () => {
  it("SP はレンジ内なら大きく変えても受け付け、レンジ外だけ拒否する（①）", async () => {
    const s = sim();
    expect(await s.write(ref("LIC-101", "sp"), 95, "operator")).toEqual({ ok: true });
    expect(await s.write(ref("LIC-101", "sp"), 1000, "operator")).toMatchObject({ ok: false, reason: expect.stringContaining("レンジ") });
  });

  it("変更幅の上限 max を設定したときだけ、超えると拒否する（①）", async () => {
    const def = loadScreen();
    def.instances.find((i) => i.tag === "LIC-101")!.params.changeLimits = { sp: { warn: 10, max: 30 } };
    const s = new TankSimulator(def);
    expect(await s.write(ref("LIC-101", "sp"), 85, "operator")).toMatchObject({ ok: false, reason: expect.stringContaining("30") });
    expect(await s.write(ref("LIC-101", "sp"), 70, "operator")).toEqual({ ok: true });
  });

  it("予測：SP を上げると、10 分後の液面は変更しない場合より高い（②）", async () => {
    const s = sim();
    s.tick(60);
    const p = await s.predict!(ref("LIC-101", "sp"), 70);
    expect(p).not.toBeNull();
    expect(p!.proposed.pv).toHaveLength(60);
    expect(p!.proposed.pv.at(-1)!).toBeGreaterThan(p!.current.pv.at(-1)! + 6);
    // 予測しても実際の状態は変わらない
    expect(s.read("LIC-101", "sp")).toBe(50);
  });

  it("SP とパラメーターの変更は履歴に残り、MV の操作は残らない（③）", async () => {
    const s = sim();
    await s.write(ref("LIC-101", "sp"), 60, "operator");
    await s.write(ref("LIC-101", "pb"), 100, "engineer");
    await s.write(ref("LIC-101", "mode"), "MAN", "operator");
    await s.write(ref("LIC-101", "mv"), 40, "operator");
    const log = s.read("LIC-101", "changeLog") as { attr: string; from: number; to: number; by: string }[];
    expect(log.map((e) => e.attr)).toEqual(["pb", "sp"]);
    expect(log[1]).toMatchObject({ from: 50, to: 60, by: "operator" });
    expect(log[0]).toMatchObject({ from: 120, to: 100, by: "engineer" });
  });
});

describe("動作の進み具合（案 11）", () => {
  it("弁を閉めると、遷移中は travel が 100 → 0 に進み、残り時間が減る。終わると 0・残り 0", async () => {
    const s = sim();
    expect(s.read("XV-101", "travel")).toBe(100);
    expect(await s.write(ref("XV-101", "command"), "off", "operator")).toEqual({ ok: true });
    expect(s.read("XV-101", "state")).toBe("transit");
    expect(s.read("XV-101", "target")).toBe("off");
    s.tick(3);
    expect(s.read("XV-101", "travel")).toBeCloseTo(50, 0);
    expect(s.read("XV-101", "transitRemaining")).toBeCloseTo(3, 0);
    s.tick(4);
    expect(s.read("XV-101", "state")).toBe("off");
    expect(s.read("XV-101", "travel")).toBe(0);
    expect(s.read("XV-101", "transitRemaining")).toBe(0);
  });

  it("ポンプは PICOT Blocks の PB_DevCore：起動回数は指令ではなく実際に運転になったときに 1 増える", async () => {
    const s = sim();
    const starts0 = s.read("P-101", "starts") as number;
    await s.write(ref("P-101", "command"), "off", "operator");
    s.tick(3);
    expect(s.read("P-101", "state")).toBe("off");
    await s.write(ref("P-101", "command"), "on", "operator");
    expect(s.read("P-101", "state")).toBe("transit");
    expect(s.read("P-101", "starts")).toBe(starts0);
    s.tick(3);
    expect(s.read("P-101", "state")).toBe("on");
    expect(s.read("P-101", "starts")).toBe(starts0 + 1);
  });

  it("途中で向きを変えると、今の位置から戻る", async () => {
    const s = sim();
    await s.write(ref("XV-101", "command"), "off", "operator");
    s.tick(2);
    await s.write(ref("XV-101", "command"), "on", "operator");
    expect(s.read("XV-101", "transitRemaining")).toBeCloseTo(2, 0);
  });
});

describe("受付箱の値と要求の記録（PLC と HMI の対比のページ用）", () => {
  it("起動時の指令は記録に残らず、画面の書き込みは口の番号・項目・結果つきで残る", async () => {
    const s = sim();
    expect(s.requestLog()).toEqual([]);
    const port = s.portOf("LIC-101");
    expect(port).toBeGreaterThan(0);
    // AUT 中の MV は画面側で断る（受付箱に届かない）。MAN にして MV、続けて SP
    expect(await s.write(ref("LIC-101", "mv"), 30, "operator")).toMatchObject({ ok: false });
    expect(s.requestLog()).toEqual([]);
    await s.write(ref("LIC-101", "mode"), "MAN", "operator");
    await s.write(ref("LIC-101", "mv"), 30, "operator");
    await s.write(ref("LIC-101", "sp"), 60, "operator");
    const [sp, mv, mode] = s.requestLog();
    expect(mode).toMatchObject({ tag: "LIC-101", port, item: 1, value: 0, writer: 1, result: 0 });
    expect(mv).toMatchObject({ item: 3, value: 30, result: 0 });
    expect(sp).toMatchObject({ item: 2, value: 60, result: 0 });
    const box = s.boxRecord();
    expect(box).toMatchObject({ BoxTag: port, BoxItem: 2, BoxValue: 60, BoxWriter: 1, BoxResult: 0 });
    expect(box.BoxAck).toBe(box.BoxSeq);
  });

  it("生存カウンターはスキャンごとに進む", () => {
    const s = sim();
    const a = s.boxRecord().Alive;
    s.tick(3);
    expect(s.boxRecord().Alive).toBe(a + 3);
  });
});

describe("調節弁の出力 LV-101（PICOT Blocks の PB_AnaOut）", () => {
  it("LIC-101 のフェースプレートに弁の指令開度と実開度。固着させて MV を動かすと、30 s 後に開度偏差の警報、直すと復帰", async () => {
    const s = sim();
    expect(s.read("LIC-101", "valveOpen")).toBeCloseTo(s.read("LIC-101", "mv") as number, 3);
    expect(s.read("LIC-101", "valvePos")).toBeCloseTo(44.6, 1);
    expect(s.read("LIC-101", "valveMode")).toBe("AUT");
    s.setValveStuck(true);
    await s.write(ref("LIC-101", "mode"), "MAN", "operator");
    await s.write(ref("LIC-101", "mv"), 20, "operator");
    s.tick(29);
    expect(alarms(s).some((a) => a.tag === "LV-101")).toBe(false);
    s.tick(2);
    const a = alarms(s).find((x) => x.tag === "LV-101" && x.kind === "開度偏差");
    expect(a?.text).toMatch(/TK-101 払い出し調節弁 開度偏差（指令 20\.0 %・開度 44\.6 %）/);
    // 調節計のフェースプレートの警報にも入る
    expect((s.read("LIC-101", "alarms") as AlarmEntry[]).some((x) => x.tag === "LV-101")).toBe(true);
    s.setValveStuck(false);
    s.tick(5);
    expect(alarms(s).find((x) => x.tag === "LV-101")?.kind).toBe("開度偏差（復帰）");
    expect(s.read("LIC-101", "valvePos")).toBeCloseTo(20, 1);
  });
});
