#!/usr/bin/env node
/**
 * flows.json を作る（function ノードの中身を読める形で書くため）。手で flows.json を直さず、ここを直して node make-flows.mjs。
 * Node-RED のエディターで直した場合は、その差分をここに戻す。
 *
 * 使い方：node make-flows.mjs [プロジェクトフォルダー]（既定は picot-hmi/projects/tank）
 *   → <プロジェクト>/node-red/flows.json。PLC の一覧は picot-project.json の connections（HMI 07 の 2 章）
 *
 * PLC 1 台ごとにタブを 1 つ作る（HMI 06 の 11.3・12 章）：
 *   500 ms ごと → 読む範囲 → Modbus（FC3）→ 読めた値 → 全部そろったら bridge.poll()
 *   1 s ごと → bridge.tick()（通信の状態・返事の時間切れ）
 *   WebSocket（画面）→ bridge.onClient()
 *   bridge の答え → 画面（WebSocket）と Modbus（FC16、書かれた順）
 * 変換・判定・書き込みの順番待ち・記録（SQLite）は lib/picot-bridge.cjs（picot-hmi の src/node）。ここは呼ぶだけ。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectDir = resolve(process.argv[2] ?? join(here, "../../projects/tank"));
const project = JSON.parse(readFileSync(join(projectDir, "picot-project.json"), "utf8"));

const MODE = {
  standard: { label: "標準", info: "HMI 06 の 11 章。判定は PLC のブロック、書き込みは受付箱" },
  proxy: { label: "代行", info: "HMI 06 の 12 章。判定は Node-RED（Blocks の JS）、書き込みは許可リストの点だけ" },
};
/** PLC ごとのタブ（ノードの id は接続の名前から作る。名前を変えなければ id も変わらない） */
const PLCS = project.connections.map((c) => ({
  key: c.name, name: c.name, label: `${MODE[c.mode].label}：${c.name}（Modbus ${c.modbus.port}）`, host: c.modbus.host, port: c.modbus.port,
  unit: c.modbus.unitId ?? 1, path: c.ws, info: MODE[c.mode].info,
}));

function tab({ key, name, label, host, port, unit, path, info }) {
  const TAB = `${key}_tab`;
  const id = (s) => `${key}_${s}`;
  const BR = `bridge_${key}`;
  const UNIT = unit;
  /** bridge の答え（Out）を、出口 1：画面、出口 2：Modbus の書き込みに分ける */
  const SEND = `
function send(out) {
  const ws = out.toClient.map((c) => {
    const m = { payload: JSON.stringify(c.msg) };
    if (c.session) m._session = { type: "websocket", id: c.session };
    return m;
  });
  const mb = out.writes.map((w) => ({ topic: "write " + w.address, payload: { fc: 16, unitid: ${UNIT}, address: w.address, quantity: w.values.length, value: w.values } }));
  return [ws.length ? ws : null, mb.length ? mb : null];
}
`;
  const fn = (fid, fname, func, { x, y, outputs = 2, wires = [], initialize = "", finalize = "" }) => ({
    id: id(fid), type: "function", z: TAB, name: fname, func: (outputs === 2 ? SEND : "") + func.trim() + "\n", outputs, timeout: 0, noerr: 0,
    initialize: initialize.trim(), finalize: finalize.trim(), libs: [], x, y, wires,
  });
  const toWs = [[id("ws_out")], [id("mb_write")]];
  return [
    { id: TAB, type: "tab", label, disabled: false, info: `${info}。flows.json は make-flows.mjs が作る` },
    {
      id: id("mb_client"), type: "modbus-client", name: `PLC ${port}`, clienttype: "tcp", bufferCommands: true, stateLogEnabled: false, queueLogEnabled: false,
      failureLogEnabled: false, tcpHost: host, tcpPort: String(port), tcpType: "DEFAULT", serialPort: "", serialType: "RTU-BUFFERD", serialBaudrate: "9600",
      serialDatabits: "8", serialStopbits: "1", serialParity: "none", serialConnectionDelay: "100", serialAsciiResponseStartDelimiter: "0x3A",
      unit_id: String(UNIT), commandDelay: "1", clientTimeout: "1000", reconnectOnTimeout: true, reconnectTimeout: "2000", parallelUnitIdsAllowed: true,
      showErrors: false, showWarnings: false, showLogs: false,
    },
    { id: id("ws_listener"), type: "websocket-listener", path, wholemsg: "false" },

    fn("init", "bridge を作る（記録つき）", `return null;`, {
      x: 170, y: 40, outputs: 1,
      initialize: `
const P = global.get("picot");
const pr = global.get("project");
const b = P.createBridge(pr, "${name}");
global.set("${BR}", b);
node.status({ fill: "grey", shape: "dot", text: b.constructor.name + "・記録 records/${name}.db・版 " + pr.version });
`,
      finalize: `
const b = global.get("${BR}");
if (b) b.close();
global.set("${BR}", undefined);
`,
    }),

    { id: id("i_poll"), type: "inject", z: TAB, name: "500 ms ごと", props: [], repeat: "0.5", crontab: "", once: true, onceDelay: "1", topic: "", x: 150, y: 120, wires: [[id("ranges")]] },
    fn("ranges", "読む範囲", `
const b = global.get("${BR}");
if (!b) return null;
const rs = b.readRanges();
flow.set("pending", rs.length);
if (!rs.length) return null;
return [rs.map((r) => ({ topic: "read " + r.address, payload: { fc: 3, unitid: ${UNIT}, address: r.address, quantity: r.quantity } }))];
`, { x: 340, y: 120, outputs: 1, wires: [[id("mb_get")]] }),
    {
      id: id("mb_get"), type: "modbus-flex-getter", z: TAB, name: "保持レジスタを読む（FC3）", showStatusActivities: false, showErrors: false, showWarnings: false,
      logIOActivities: false, server: id("mb_client"), useIOFile: false, ioFile: "", useIOForPayload: false, emptyMsgOnFail: false, keepMsgProperties: false,
      delayOnStart: false, enableDeformedMessages: false, startDelayTime: "", x: 560, y: 120, wires: [[id("read")], []],
    },
    fn("read", "読めた値 → poll", `
const b = global.get("${BR}");
if (!b || !msg.modbusRequest) return null;
b.onRead(Number(msg.modbusRequest.address), msg.payload);
const left = (flow.get("pending") || 0) - 1;
flow.set("pending", left);
if (left !== 0) return null;
return send(b.poll());
`, { x: 800, y: 120, wires: toWs }),

    { id: id("i_tick"), type: "inject", z: TAB, name: "1 s ごと", props: [], repeat: "1", crontab: "", once: true, onceDelay: "1.5", topic: "", x: 140, y: 200, wires: [[id("tick")]] },
    fn("tick", "tick（通信の状態・時間切れ）", `
const b = global.get("${BR}");
if (!b) return null;
return send(b.tick());
`, { x: 370, y: 200, wires: toWs }),

    { id: id("ws_in"), type: "websocket in", z: TAB, name: `画面から（${path}）`, server: id("ws_listener"), client: "", x: 160, y: 280, wires: [[id("client")]] },
    fn("client", "画面のメッセージ", `
const b = global.get("${BR}");
if (!b) return null;
return send(b.onClient(String(msg.payload), msg._session && msg._session.id));
`, { x: 380, y: 280, wires: toWs }),

    { id: id("ws_out"), type: "websocket out", z: TAB, name: "画面へ", server: id("ws_listener"), client: "", x: 1060, y: 200, wires: [] },
    {
      id: id("mb_write"), type: "modbus-flex-write", z: TAB, name: "書く（FC16、順に）", showStatusActivities: false, showErrors: true, showWarnings: true,
      server: id("mb_client"), emptyMsgOnFail: false, keepMsgProperties: false, delayOnStart: false, startDelayTime: "", x: 1080, y: 280, wires: [[], []],
    },
  ];
}

const nodes = PLCS.flatMap((p) => tab(p));
const out = join(projectDir, "node-red/flows.json");
writeFileSync(out, JSON.stringify(nodes, null, 2) + "\n");
console.log(`${out}：${PLCS.length} タブ、${nodes.length} 個のノード`);
