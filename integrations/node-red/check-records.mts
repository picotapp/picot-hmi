/**
 * 記録（HMI 07 の 4 章 1・2）を、動いている OpenPLC と Node-RED で確かめる（標準の接続 tank）。
 *
 * 使い方（picot-hmi のフォルダーで）：
 *   npx vite-node integrations/node-red/check-records.mts a     画面から変える・画面以外（受付箱に直接）で変える
 *   （Node-RED を止める → mbtag.py で TD を変える → Node-RED を起動する）
 *   npx vite-node integrations/node-red/check-records.mts b     止まっていた間の変更・変更履歴とトレンドが戻ったか
 * プロジェクトは PICOT_PROJECT（既定は projects/tank）。
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadProject } from "../../src/node/project";
import { SqliteStore } from "../../src/node/sqliteStore";
import type { ServerMessage } from "../../src/core/protocol";
import type { ChangeEntry } from "../../src/core/types";

const require = createRequire(import.meta.url);
const WebSocket = require("./node_modules/ws") as typeof import("ws");
const phase = process.argv[2];
const project = loadProject(process.env.PICOT_PROJECT ?? fileURLToPath(new URL("../../projects/tank", import.meta.url)));
const MBTAG = fileURLToPath(new URL("../openplc/tank/mbtag.py", import.meta.url));
const licPort = (project.map("tank") as { rows: { tag: string; n: number }[] }).rows.find((r) => r.tag === "LIC-101" && r.n > 0)!.n;

const values = new Map<string, unknown>();
let status = "";
const results = new Map<number, { ok: boolean; reason?: string }>();
const ws = new WebSocket(`ws://127.0.0.1:1880${project.connection("tank").ws}`);
ws.on("message", (d) => {
  const m = JSON.parse(String(d)) as ServerMessage;
  if (m.t === "snapshot" || m.t === "update") for (const x of m.values) values.set(`${x.i}.${x.a}`, x.v);
  else if (m.t === "status") status = m.status;
  else if (m.t === "writeResult") results.set(m.id, m.ok ? { ok: true } : { ok: false, reason: m.reason });
});
await new Promise<void>((res, rej) => (ws.on("open", () => res()), ws.on("error", rej)));
ws.send(JSON.stringify({ t: "hello", v: 1 }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => boolean, ms: number) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`待ちきれなかった：${what}`);
    await sleep(100);
  }
};
let fails = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) fails++;
  console.log(`${ok ? "OK " : "NG "} ${name}${ok ? "" : `  ${JSON.stringify(detail)}`}`);
};
let id = 0;
const write = async (attribute: string, value: unknown, as = "operator") => {
  const my = ++id;
  ws.send(JSON.stringify({ t: "write", id: my, ref: { instance: "LIC-101", attribute }, value, as }));
  await until(`${attribute} の返事`, () => results.has(my), 6000);
  return results.get(my)!;
};
const changes = () => {
  const db = new SqliteStore(project.recordPath("tank"), project.version, { readonly: true });
  const e = db.events({ kind: "change", tag: "LIC-101", limit: 10 });
  db.close();
  return e;
};
const log = () => (values.get("LIC-101.changeLog") as ChangeEntry[]) ?? [];

await until("connected", () => status === "connected" && values.size > 0, 10000);

if (phase === "a") {
  check(`SP 53（運転員）：${JSON.stringify(await write("sp", 53))}`, true);
  check(`PB 110（エンジニア）：${JSON.stringify(await write("pb", 110, "engineer"))}`, true);
  // 画面以外：書き込みツールで受付箱に直接（PB_Pid の項目 11 = TI、書いた人 2 = エンジニア）
  const out = execFileSync("python3", [MBTAG, "--req", String(licPort), "11", "250", "2"]).toString().trim();
  await until("TI 250 が画面に出る", () => values.get("LIC-101.ti") === 250, 5000);
  check(`画面以外で TI 250：${out}`, true);
  await sleep(1200);
  const c = changes();
  check(`記録：${c.slice(0, 3).map((e) => e.text).join(" / ")}`, c[0]?.attr === "ti" && c[0].by === "external" && c[1]?.attr === "pb" && c[1].by === "engineer" && c[2]?.attr === "sp" && c[2].by === "operator", c.slice(0, 3));
  check(`変更履歴（画面）：${log().slice(0, 3).map((e) => `${e.attr} ${e.by}`).join("、")}`, log()[0]?.by === "external");
  // ほかの書き手が受付箱を使ったあとも、画面からの書き込みが通る（番号がぶつからない）
  const r = await write("sp", 50);
  check(`そのあと画面から SP 50：${JSON.stringify(r)}`, r.ok);
  console.log(`トレンド LT-101 ${(values.get("LT-101.history") as number[]).length} 点`);
} else if (phase === "b") {
  const c = changes();
  check(`止まっていた間の変更：${c[0]?.text}`, c[0]?.attr === "td" && c[0].by === "external" && /Node-RED 停止中/.test(c[0].text), c[0]);
  check(`変更履歴が戻る：${log().slice(0, 5).map((e) => `${e.attr} ${e.from}→${e.to} ${e.by}`).join("、")}`, log().length >= 5 && log()[0].attr === "td" && log().some((e) => e.attr === "pb" && e.by === "engineer"));
  const h = values.get("LT-101.history") as number[];
  check(`トレンドが戻る：LT-101 ${h.length} 点（起動し直した直後で、記録が無ければ 1 点）`, h.length >= 10, h.length);
} else {
  console.log("使い方：check-records.mts a | b");
  process.exit(2);
}
ws.close();
console.log(fails ? `\n${fails} 件 NG` : "\nすべて OK");
process.exit(fails ? 1 : 0);
