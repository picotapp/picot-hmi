import { describe, expect, it } from "vitest";
import { WebSocketSource, type SocketLike } from "../src/core/webSocketSource";
import { parseClientMessage, parseServerMessage } from "../src/core/protocol";
import type { AttrValue } from "../src/core/types";

/** 試験用の WebSocket。サーバー役の操作（open・受信・切断）をテストから行う */
class FakeSocket implements SocketLike {
  readyState = 0;
  sent: unknown[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.drop();
  }
  up() {
    this.readyState = 1;
    this.onopen?.({});
  }
  recv(m: object) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({});
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; done: boolean }[] = [];
  const src = new WebSocketSource("ws://test", {
    connect: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    setTimer: (fn, ms) => {
      const t = { fn, ms, done: false };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => ((h as { done: boolean }).done = true),
  });
  const fire = (ms: number) => timers.filter((t) => !t.done && t.ms === ms).forEach((t) => ((t.done = true), t.fn()));
  const ready = (s = sockets.at(-1)!) => {
    s.up();
    s.recv({ t: "status", status: "connected" });
    s.recv({ t: "snapshot", values: [{ i: "LT-101", a: "pv", v: 49.6, ts: 1 }] });
  };
  return { src, sockets, fire, ready };
}

describe("メッセージ形式（DS-3）", () => {
  it("形の違うメッセージは null にして、画面を落とさない", () => {
    expect(parseServerMessage("not json")).toBeNull();
    expect(parseServerMessage('{"t":"update","values":[{"i":"X"}]}')).toBeNull();
    expect(parseServerMessage('{"t":"status","status":"weird"}')).toBeNull();
    expect(parseServerMessage('{"t":"writeResult","id":1,"ok":true}')).toEqual({ t: "writeResult", id: 1, ok: true });
    expect(parseClientMessage('{"t":"write","id":1,"ref":{"instance":"P-101","attribute":"command"},"value":"on","as":"operator"}')).toMatchObject({ id: 1 });
    expect(parseClientMessage('{"t":"write","id":1,"ref":{"instance":"P-101","attribute":"command"},"value":"on","as":"admin"}')).toBeNull();
  });
});

describe("WebSocketSource", () => {
  it("snapshot が来るまでは connecting、来たら connected で値が届く", () => {
    const { src, sockets, ready } = setup();
    const got: AttrValue[] = [];
    src.subscribe({ instance: "LT-101", attribute: "pv" }, (v) => got.push(v));
    expect(src.status).toBe("connecting");
    sockets[0].up();
    expect(src.status).toBe("connecting");
    ready();
    expect(src.status).toBe("connected");
    expect(got.at(-1)).toMatchObject({ value: 49.6, stale: false });
    sockets[0].recv({ t: "update", values: [{ i: "LT-101", a: "pv", v: 50.1, ts: 2 }] });
    expect(got.at(-1)).toMatchObject({ value: 50.1, timestamp: 2 });
  });

  it("PLC との通信が切れた（Node-RED が知らせる）ら値が stale になり、操作できない", async () => {
    const { src, sockets, ready } = setup();
    const got: AttrValue[] = [];
    ready();
    src.subscribe({ instance: "LT-101", attribute: "pv" }, (v) => got.push(v));
    sockets[0].recv({ t: "status", status: "disconnected" });
    expect(src.status).toBe("disconnected");
    expect(got.at(-1)).toMatchObject({ stale: true });
    expect(await src.write({ instance: "P-101", attribute: "command" }, "on", "operator")).toMatchObject({ ok: false, reason: expect.stringContaining("通信断") });
    expect(sockets[0].sent).toEqual([{ t: "hello", v: 1 }]); // 書き込みは送っていない
  });

  it("書き込みは id で返事と結び付き、PLC の断った理由がそのまま返る", async () => {
    const { src, sockets, ready } = setup();
    ready();
    const p1 = src.write({ instance: "LIC-101", attribute: "sp" }, 60, "operator");
    const p2 = src.write({ instance: "P-101", attribute: "command" }, "on", "operator");
    const [m1, m2] = sockets[0].sent.slice(1) as { id: number }[]; // 先頭は hello
    expect(m1).toMatchObject({ t: "write", ref: { instance: "LIC-101", attribute: "sp" }, value: 60, as: "operator" });
    sockets[0].recv({ t: "writeResult", id: m2.id, ok: false, reason: "インターロック IL-101 動作中のため操作できません" });
    sockets[0].recv({ t: "writeResult", id: m1.id, ok: true });
    expect(await p1).toEqual({ ok: true });
    expect(await p2).toEqual({ ok: false, reason: "インターロック IL-101 動作中のため操作できません" });
  });

  it("返事が来なければ時間切れで「確かめてください」と返す", async () => {
    const { src, ready, fire } = setup();
    ready();
    const p = src.write({ instance: "LIC-101", attribute: "sp" }, 60, "operator");
    fire(5000);
    expect(await p).toMatchObject({ ok: false, reason: expect.stringContaining("確かめて") });
  });

  it("Node-RED との接続が切れたら、待っている書き込みを失敗にし、つなぎ直して snapshot で戻る", async () => {
    const { src, sockets, ready, fire } = setup();
    ready();
    const p = src.write({ instance: "LIC-101", attribute: "sp" }, 60, "operator");
    sockets[0].drop();
    expect(await p).toMatchObject({ ok: false, reason: expect.stringContaining("切れました") });
    expect(src.status).toBe("disconnected");
    fire(2000);
    expect(sockets).toHaveLength(2);
    ready(sockets[1]);
    expect(src.status).toBe("connected");
  });

  it("close するとつなぎ直さない", () => {
    const { src, sockets, ready, fire } = setup();
    ready();
    src.close();
    fire(2000);
    expect(sockets).toHaveLength(1);
  });
});

describe("hello と demo（HMI 06 の 11.3）", () => {
  it("つながったら hello を送る（Node-RED はこれを合図に snapshot を返す）。demo は通信断の間も送れる", () => {
    const { src, sockets } = setup();
    sockets[0].up();
    expect(sockets[0].sent[0]).toEqual({ t: "hello", v: 1 });
    expect(src.status).toBe("connecting");
    expect(src.demo("heat")).toBe(true);
    expect(sockets[0].sent[1]).toEqual({ t: "demo", act: "heat" });
    expect(parseClientMessage(JSON.stringify({ t: "hello", v: 1 }))).toEqual({ t: "hello", v: 1 });
    expect(parseClientMessage(JSON.stringify({ t: "demo", act: 3 }))).toBeNull();
    sockets[0].drop();
    expect(src.demo("comm")).toBe(false);
  });
});
