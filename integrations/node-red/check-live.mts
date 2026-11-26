/**
 * 動いている OpenPLC（タンクのデモ）と Node-RED に、画面と同じく WebSocket でつないで確かめる（HMI 06 の 11.4 の 2）。
 *
 * 使い方（picot-hmi のフォルダーで。OpenPLC と Node-RED を先に動かしておく）：
 *   npx vite-node integrations/node-red/check-live.mts          起動直後の値・書き込み・計器故障
 *   npx vite-node integrations/node-red/check-live.mts --trip   さらに液面を上げてトリップ → リセット（速さ ×10 で数分）
 *
 * 比べる相手は、起動直後の状態のシミュレーター（同じ画面定義・同じ変換の部品）。
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { TankSimulator } from "../../src/sim/tankSimulator";
import type { ServerMessage } from "../../src/core/protocol";

const require = createRequire(import.meta.url);
const WebSocket = require("./node_modules/ws") as typeof import("ws");
const URL_WS = process.env.PICOT_WS ?? "ws://127.0.0.1:1880/ws/tank";
const trip = process.argv.includes("--trip");

const screenDef = JSON.parse(readFileSync(new URL("../../projects/tank/screens/02_画面定義例_タンク液面制御.json", import.meta.url), "utf8"));
const twin = new TankSimulator(screenDef);

const values = new Map<string, unknown>();
let status = "connecting";
const results = new Map<number, { ok: boolean; reason?: string }>();
const ws = new WebSocket(URL_WS);
ws.on("message", (d) => {
  const m = JSON.parse(String(d)) as ServerMessage;
  if (m.t === "snapshot" || m.t === "update") for (const x of m.values) values.set(`${x.i}.${x.a}`, x.v);
  else if (m.t === "status") status = m.status;
  else if (m.t === "writeResult") results.set(m.id, { ok: m.ok, ...(m.ok ? {} : { reason: m.reason }) });
});
await new Promise<void>((res, rej) => {
  ws.on("open", () => res());
  ws.on("error", rej);
});
ws.send(JSON.stringify({ t: "hello", v: 1 }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => boolean, ms: number) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`待ちきれなかった：${what}`);
    await sleep(100);
  }
};
const v = (k: string) => values.get(k);
let fails = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) fails++;
  console.log(`${ok ? "OK " : "NG "} ${name}${ok ? "" : `  ${JSON.stringify(detail)}`}`);
};
let id = 0;
const write = async (instance: string, attribute: string, value: unknown, as = "operator") => {
  const my = ++id;
  ws.send(JSON.stringify({ t: "write", id: my, ref: { instance, attribute }, value, as }));
  await until(`${instance}.${attribute} の返事`, () => results.has(my), 6000);
  return results.get(my)!;
};
/** 書き込みの答えが、同じ状態のシミュレーターと同じか */
const same = async (instance: string, attribute: string, value: unknown, as = "operator") => {
  const got = await write(instance, attribute, value, as);
  const exp = await twin.write({ instance, attribute }, value, as);
  check(`${instance}.${attribute} = ${JSON.stringify(value)}（${as}）→ ${got.ok ? "受け付け" : got.reason}`, JSON.stringify(got) === JSON.stringify(exp), { got, exp });
};
const demo = (act: string, value?: unknown) => ws.send(JSON.stringify({ t: "demo", act, value }));
const alarms = () => (v("$system.alarms") as { tag: string; kind: string; acked: boolean }[]) ?? [];

// ---- 1. つないだ直後 ----
await until("snapshot と connected", () => values.size > 0 && status === "connected", 10000);
const twinKeys = [...(twin as unknown as { values: Map<string, unknown> }).values.keys()].sort();
const keys = [...values.keys()].sort();
check(`属性の組がシミュレーターと同じ（${keys.length} 個）`, JSON.stringify(keys) === JSON.stringify(twinKeys), {
  noLive: twinKeys.filter((k) => !values.has(k)), extra: keys.filter((k) => !twinKeys.includes(k)),
});
check(`液面 ${v("LT-101.pv")} %（49.6 付近）`, Math.abs(Number(v("LT-101.pv")) - 49.6) < 0.5, v("LT-101.pv"));
check(`LIC-101 ${v("LIC-101.mode")}・MV ${v("LIC-101.mv")} %`, v("LIC-101.mode") === "AUT" && Math.abs(Number(v("LIC-101.mv")) - 44.6) < 1);
check(`P-101 ${v("P-101.state")}・XV-101 ${v("XV-101.state")}`, v("P-101.state") === "on" && v("XV-101.state") === "on");
check(`IL-101 動作していない`, (v("IL-101.state") as { active: boolean })?.active === false, v("IL-101.state"));

// ---- 2. 書き込み（答えの文がシミュレーターと同じ） ----
await same("LIC-101", "sp", 52);
await until("SP が 52 になる", () => v("LIC-101.sp") === 52, 3000);
check("SP の変更が変更履歴に残る", JSON.stringify(v("LIC-101.changeLog")).includes('"attr":"sp"'), v("LIC-101.changeLog"));
await same("LIC-101", "pb", 100);
await same("LIC-101", "mv", 10);
await same("LIC-101", "sp", 150);
await same("LT-101", "limitH", 95, "engineer");
await same("LIC-101", "sp", 50);
await same("P-101", "opeMark", "点検中");
await same("IL-101", "resetRequest", true);
await same("P-101", "command", "off");
await until("P-101 が止まる", () => v("P-101.state") === "off", 8000);
await same("P-101", "command", "on");
await until("P-101 が動く", () => v("P-101.state") === "on", 8000);

// ---- 3. 計器故障（デモの筋書き） ----
demo("fault");
await until("LT-101 が BAD", () => v("LT-101.quality") === "bad", 3000);
await until("LIC-101 が MAN に落ちる", () => v("LIC-101.mode") === "MAN", 3000);
check("警報の一覧に LT-101 故障", alarms().some((a) => a.tag === "LT-101" && a.kind === "故障"), alarms());
const r1 = await write("LIC-101", "mode", "AUT");
check(`故障中の AUT は断る：${r1.reason}`, r1.reason === "PV が異常（BAD）のため AUT にできません", r1);
demo("repair");
await until("LT-101 が戻る", () => v("LT-101.quality") === "good", 3000);
check("未確認のまま復帰した警報は「（復帰）」で残る", alarms().some((a) => a.tag === "LT-101" && a.kind === "故障（復帰）"), alarms());
await write("LT-101", "ack", true);
await until("確認で消える", () => !alarms().some((a) => a.tag === "LT-101"), 3000);
check("確認で消える", true);
check(`AUT に戻す：${JSON.stringify(await write("LIC-101", "mode", "AUT"))}`, v("LIC-101.mode") !== undefined);
await until("LIC-101 が AUT", () => v("LIC-101.mode") === "AUT", 3000);

// ---- 4. 液面を上げてトリップ → リセット ----
if (trip) {
  demo("speed", 10);
  demo("high");
  await until("LIC-101 が MAN・MV 5", () => v("LIC-101.mode") === "MAN" && v("LIC-101.mv") === 5, 5000);
  console.log("… 液面を上げています（×10）");
  await until("IL-101 がトリップ", () => (v("IL-101.state") as { active: boolean }).active, 600_000);
  const s = v("IL-101.state") as { firstOut: string; firstOutTime: string };
  check(`ファーストアウト ${s.firstOut}・${s.firstOutTime}（PLC の時計）`, s.firstOut === "LSHH-101" && /^\d\d:\d\d:\d\d$/.test(s.firstOutTime), s);
  const now = new Date().toTimeString().slice(0, 8);
  check(`ファーストアウトの時刻が今の時刻に近い（今 ${now}）`, Math.abs(toSec(s.firstOutTime) - toSec(now)) < 120, s);
  await until("P-101 停止・XV-101 閉", () => v("P-101.state") === "off" && v("XV-101.state") === "off", 20_000);
  const r2 = await write("P-101", "command", "on");
  check(`インターロック中の起動は断る：${r2.reason}`, r2.reason === "インターロック IL-101 動作中のため操作できません", r2);
  const r3 = await write("IL-101", "resetRequest", true);
  check(`原因が残っている間のリセットは断る：${r3.reason}`, r3.reason === "原因が復帰していないためリセットできません", r3);
  await write("LIC-101", "mode", "AUT");
  await until("リセットできる", () => (v("IL-101.state") as { resetReady: boolean }).resetReady, 600_000);
  check(`リセット：${JSON.stringify(await write("IL-101", "resetRequest", true))}`, (v("IL-101.state") as { active: boolean }).active === false);
  await write("P-101", "command", "on");
  await write("XV-101", "command", "on");
  await until("受入が戻る", () => v("P-101.state") === "on" && v("XV-101.state") === "on", 20_000);
  for (const a of alarms()) await write(a.tag, "ack", true);
  await write("LIC-101", "sp", 50);
  demo("speed", 1);
  check("受入が戻る", true);
}
function toSec(s: string) {
  const [h, m, x] = s.split(":").map(Number);
  return h * 3600 + m * 60 + x;
}

// ---- 5. 通信断（デモの筋書き） ----
demo("comm");
await until("disconnected", () => status === "disconnected", 3000);
const r4 = await write("LIC-101", "sp", 50);
check(`通信断の間は断る：${r4.reason}`, r4.reason === "通信断のため操作できません", r4);
demo("comm");
await until("connected に戻る", () => status === "connected", 5000);
check("通信が戻る", true);
await write("P-101", "opeMark", "");

ws.close();
console.log(fails ? `\n${fails} 件 NG` : "\nすべて OK");
process.exit(fails ? 1 : 0);
