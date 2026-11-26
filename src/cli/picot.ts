/**
 * picot コマンド（HMI 07 の 3 章、基本設計 ST-5・ST-6）。
 *
 *   picot save-params   [--conn 名前] [--yes]        PLC の今の値 → params/parameters.json（差分を見せてから書く）
 *   picot load-params   [--conn 名前] [--yes]        parameters.json → PLC（エンジニアの要求として書く。採用は PLC）
 *   picot backup        [--with-params] [--with-records] [--out フォルダー]   プロジェクトフォルダーを zip に
 *   picot restore       <zip> <フォルダー>            zip を空のフォルダーに戻し、目録で確かめる
 *   picot records       [--conn 名前] [--kind change|alarm|op|interlock|comm|system] [--tag タグ] [--limit 30]
 *
 * 共通：--project フォルダー（既定は PICOT_PROJECT、無ければ今のフォルダー）、--url ws://…（既定は ws://127.0.0.1:1880 ＋接続のパス）
 * PLC には直接つながず、動いている Node-RED に WebSocket でつなぐ（画面と同じ道。受付箱・許可リスト・検査がそのまま効く）。
 * 開発中は picot-hmi で：npm run picot -- save-params --project projects/tank
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { strToU8, unzipSync, zipSync } from "fflate";
import WebSocket from "ws";
import { applyParams, collectParams, diffParams, type ParamFile } from "../core/params";
import type { ServerMessage } from "../core/protocol";
import type { WriteResult, Writer } from "../core/types";
import { BACKUP_MANIFEST, checkManifest, loadProject, projectFiles, sha256, type BackupManifest, type Project } from "../node/project";
import { SqliteStore } from "../node/sqliteStore";
import type { SoeKind } from "../bridge/recordStore";

// ---------- 引数 ----------

const argv = process.argv.slice(2);
const cmd = argv[0];
const flags = new Map<string, string | true>();
const rest: string[] = [];
for (let k = 1; k < argv.length; k++) {
  const a = argv[k];
  if (a.startsWith("--")) {
    const next = argv[k + 1];
    if (next !== undefined && !next.startsWith("--") && !["--yes", "--with-params", "--with-records"].includes(a)) {
      flags.set(a.slice(2), next);
      k++;
    } else flags.set(a.slice(2), true);
  } else rest.push(a);
}
const flag = (n: string) => (typeof flags.get(n) === "string" ? (flags.get(n) as string) : undefined);

function fail(msg: string): never {
  console.error(`エラー：${msg}`);
  process.exit(1);
}

function openProject(): Project {
  const dir = flag("project") ?? process.env.PICOT_PROJECT ?? process.cwd();
  try {
    return loadProject(dir);
  } catch (e) {
    fail(String((e as Error).message));
  }
}

async function confirm(q: string): Promise<boolean> {
  if (flags.has("yes")) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${q} [y/N] `)).trim().toLowerCase();
  rl.close();
  return a === "y" || a === "yes";
}

const fmt = (v: unknown) => (v === undefined ? "—" : String(v));
const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - [...s].reduce((w, c) => w + (c.charCodeAt(0) > 0xff ? 2 : 1), 0)));

// ---------- Node-RED につなぐ ----------

interface Link {
  values: Map<string, unknown>;
  status: string;
  read: (tag: string, attr: string) => unknown;
  write: (tag: string, attr: string, value: unknown, as: Writer) => Promise<WriteResult>;
  refresh: () => Promise<void>;
  close: () => void;
}

async function connect(p: Project, conn?: string): Promise<Link> {
  const c = p.connection(conn);
  const url = flag("url") ?? `${process.env.PICOT_NODE_RED ?? "ws://127.0.0.1:1880"}${c.ws}`;
  const ws = new WebSocket(url);
  const values = new Map<string, unknown>();
  const results = new Map<number, WriteResult>();
  let status = "connecting";
  let snapshots = 0;
  ws.on("message", (d) => {
    const m = JSON.parse(String(d)) as ServerMessage;
    if (m.t === "snapshot") snapshots++;
    if (m.t === "snapshot" || m.t === "update") for (const x of m.values) values.set(`${x.i}.${x.a}`, x.v);
    else if (m.t === "status") status = m.status;
    else if (m.t === "writeResult") results.set(m.id, m.ok ? { ok: true } : { ok: false, reason: m.reason ?? "断られました" });
  });
  await new Promise<void>((res) => {
    ws.on("open", () => res());
    ws.on("error", () => fail(`Node-RED（${url}）につながりません。Node-RED が動いているか確かめてください`));
  });
  const wait = async (what: string, f: () => boolean, ms: number) => {
    const t0 = Date.now();
    while (!f()) {
      if (Date.now() - t0 > ms) fail(`${what}（${ms / 1000} 秒待ちました）`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const refresh = async () => {
    const n = snapshots;
    ws.send(JSON.stringify({ t: "hello", v: 1 }));
    await wait("Node-RED から値が届きません", () => snapshots > n && values.size > 0, 5000);
    await wait("PLC とつながっていません（Node-RED が PLC を読めていない）", () => status === "connected", 5000);
  };
  await refresh();
  let id = 0;
  return {
    values,
    get status() {
      return status;
    },
    read: (tag, attr) => values.get(`${tag}.${attr}`),
    write: async (tag, attr, value, as) => {
      const my = ++id;
      ws.send(JSON.stringify({ t: "write", id: my, ref: { instance: tag, attribute: attr }, value, as }));
      const t0 = Date.now();
      while (!results.has(my)) {
        if (Date.now() - t0 > 6000) return { ok: false, reason: "Node-RED から返事がありません" };
        await new Promise((r) => setTimeout(r, 50));
      }
      return results.get(my)!;
    },
    refresh,
    close: () => ws.close(),
  };
}

// ---------- パラメーターセーブ・読み込み（ST-5） ----------

async function saveParams(p: Project, conn: string | undefined, ask = true): Promise<boolean> {
  const c = p.connection(conn);
  const link = await connect(p, c.name);
  const next = collectParams(p.screen, link.read, { projectVersion: p.version });
  link.close();
  const path = p.paramsPath(c.name);
  const old = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ParamFile) : null;
  console.log(`パラメーターセーブ：${c.name}（${next.params.length} 項目）→ ${path}`);
  const before = new Map((old?.params ?? []).map((x) => [`${x.tag}.${x.attribute}`, x.value]));
  const changes = next.params.filter((x) => before.get(`${x.tag}.${x.attribute}`) !== x.value);
  const gone = [...before.keys()].filter((k) => !next.params.some((x) => `${x.tag}.${x.attribute}` === k));
  if (!old) console.log("  新しく作ります");
  else if (!changes.length && !gone.length) {
    console.log("  前のセーブから変わった項目はありません（ファイルは書きません）");
    return true;
  }
  for (const x of changes) console.log(`  ${pad(`${x.tag} ${x.attribute}`, 22)} ${pad(fmt(before.get(`${x.tag}.${x.attribute}`)), 10)} → ${x.value} ${x.unit ?? ""}`);
  for (const k of gone) console.log(`  ${pad(k, 22)} （PLC から読めないので外れます）`);
  if (ask && !(await confirm("この内容で書きますか？"))) {
    console.log("書きませんでした");
    return false;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2) + "\n");
  console.log(`書きました（版 ${p.version}）`);
  return true;
}

async function loadParams(p: Project, conn: string | undefined): Promise<void> {
  const c = p.connection(conn);
  const path = p.paramsPath(c.name);
  if (!existsSync(path)) fail(`パラメーターセーブのファイルがありません：${path}`);
  const file = JSON.parse(readFileSync(path, "utf8"));
  const link = await connect(p, c.name);
  const d = diffParams(file, p.screen, link.read, { projectVersion: p.version });
  if (!d.ok) fail(d.error!);
  console.log(`パラメーターの読み込み：${path} → ${c.name}`);
  for (const n of d.notes) console.log(`  ※ ${n}`);
  if (!d.rows.length) {
    console.log("  PLC の値はファイルと同じです（書くものはありません）");
    link.close();
    return;
  }
  for (const r of d.rows) console.log(`  ${pad(`${r.tag} ${r.label}`, 28)} ${pad(fmt(r.from), 10)} → ${pad(String(r.to), 8)} ${r.unit}${r.ok ? "" : `  反映しない：${r.reason}`}`);
  const ok = d.rows.filter((r) => r.ok);
  if (!ok.length) {
    link.close();
    return;
  }
  if (!(await confirm(`${ok.length} 項目を、エンジニアの要求として PLC に書きますか？（採用は PLC が決めます）`))) {
    console.log("書きませんでした");
    link.close();
    return;
  }
  const res = await applyParams(d.rows, { write: (ref, v, as) => link.write(ref.instance, ref.attribute, v, as) });
  for (const f of res.failed) console.log(`  ✕ ${f.row.tag} ${f.row.label}：${f.reason}`);
  // 書いたあと読み直し、PLC が採用した値がファイルと同じかを見る（H-4：読んだ値が正）
  await new Promise((r) => setTimeout(r, 1500));
  await link.refresh();
  const after = diffParams(file, p.screen, link.read, { projectVersion: p.version });
  const left = after.rows.filter((r) => r.ok);
  console.log(`反映：${res.applied.length} 項目、反映できない：${res.failed.length + d.rows.length - ok.length} 項目`);
  console.log(left.length ? `※ まだファイルと違う項目：${left.map((r) => `${r.tag} ${r.label}`).join("、")}` : "PLC の値は、反映できる項目すべてでファイルと同じになりました");
  link.close();
}

// ---------- バックアップ・復元（ST-6） ----------

const stamp = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${d.toTimeString().slice(0, 8).replaceAll(":", "")}`;

async function backup(p0: Project): Promise<void> {
  const withParams = flags.has("with-params");
  const withRecords = flags.has("with-records");
  if (withParams) {
    const conns = flag("conn") ? [flag("conn")!] : p0.file.connections.map((c) => c.name);
    for (const c of conns) if (!(await saveParams(p0, c, false))) fail("パラメーターセーブができなかったので、バックアップを止めました");
  }
  const p = loadProject(p0.dir); // セーブで版が変わることがある（-dirty）
  const files: Record<string, Uint8Array> = {};
  const list: BackupManifest["files"] = [];
  const add = (path: string, buf: Uint8Array) => {
    files[path] = buf;
    list.push({ path, size: buf.length, sha256: sha256(buf) });
  };
  for (const f of projectFiles(p.dir)) add(f, readFileSync(join(p.dir, f)));
  if (withRecords) {
    // 記録は使っている途中でも壊れない写しを取る（SQLite の backup）
    const tmp = join(tmpdir(), `picot-records-${process.pid}`);
    mkdirSync(tmp, { recursive: true });
    for (const c of p.file.connections) {
      const src = p.recordPath(c.name);
      if (!existsSync(src)) continue;
      const db = new SqliteStore(src, p.version, { readonly: true });
      const dest = join(tmp, `${c.name}.db`);
      await db.copyTo(dest);
      db.close();
      add(`records/${c.name}.db`, readFileSync(dest));
    }
    rmSync(tmp, { recursive: true, force: true });
  }
  const now = new Date();
  const m: BackupManifest = { format: "picot-hmi-backup", formatVersion: 1, project: p.file.name, version: p.version, createdAt: now.toISOString(), withParams, withRecords, files: list };
  files[BACKUP_MANIFEST] = strToU8(JSON.stringify(m, null, 2) + "\n");
  const outDir = resolve(flag("out") ?? join(p.dir, "backups"));
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${p.file.name}_${stamp(now)}_${p.version}.zip`);
  const zip = zipSync(files, { level: 6 });
  writeFileSync(out, zip);
  console.log(`バックアップ：${out}`);
  console.log(`  ${list.length} ファイル、${(zip.length / 1024).toFixed(0)} KB、版 ${p.version}${withParams ? "、パラメーターセーブ込み" : ""}${withRecords ? "、記録込み" : ""}`);
}

function restore(zipPath: string | undefined, dir: string | undefined): void {
  if (!zipPath || !dir) fail("使い方：picot restore <zip> <フォルダー>");
  const dest = resolve(dir);
  if (existsSync(dest) && readdirSync(dest).length) fail(`戻す先のフォルダーが空ではありません：${dest}`);
  const files = unzipSync(readFileSync(zipPath));
  const mf = files[BACKUP_MANIFEST];
  if (!mf) fail("PICOT のバックアップではありません（目録 picot-backup.json がない）");
  const m = JSON.parse(new TextDecoder().decode(mf)) as BackupManifest;
  if (m.format !== "picot-hmi-backup" || m.formatVersion !== 1) fail("対応していないバックアップの形式です");
  for (const [path, buf] of Object.entries(files)) {
    if (path.endsWith("/")) continue;
    const n = normalize(path);
    if (isAbsolute(n) || n.startsWith("..")) fail(`zip の中に、フォルダーの外を指すファイルがあります：${path}`);
    mkdirSync(dirname(join(dest, n)), { recursive: true });
    writeFileSync(join(dest, n), buf);
  }
  const { missing, changed } = checkManifest(dest, m);
  console.log(`復元：${zipPath} → ${dest}`);
  console.log(`  プロジェクト ${m.project}、版 ${m.version}、バックアップの日時 ${new Date(m.createdAt).toLocaleString("ja-JP")}、${m.files.length} ファイル`);
  if (missing.length || changed.length) fail(`目録と合いません（無い：${missing.join("、") || "なし"}、中身が違う：${changed.join("、") || "なし"}）`);
  console.log("  目録のハッシュと、すべてのファイルが一致しました");
  console.log("次にすること：");
  console.log(`  1. PLC にプログラムを送る：integrations/openplc/upload.sh ${join(dest, "plc/tank/program.zip")}`);
  console.log(`  2. Node-RED を起動する：PICOT_PROJECT=${dest} npm start（integrations/node-red で）`);
  console.log(`  3. パラメーターを PLC に戻す：picot load-params --project ${dest}`);
}

// ---------- 記録を見る ----------

function records(p: Project): void {
  const c = p.connection(flag("conn"));
  const path = p.recordPath(c.name);
  if (!existsSync(path)) fail(`記録がありません：${path}`);
  const db = new SqliteStore(path, p.version, { readonly: true });
  const evs = db.events({ kind: flag("kind") as SoeKind | undefined, tag: flag("tag"), limit: Number(flag("limit") ?? 30) });
  db.close();
  for (const e of evs.reverse()) {
    const t = new Date(e.ts);
    console.log(`${t.toLocaleDateString("ja-JP")} ${t.toTimeString().slice(0, 8)}  ${pad(e.kind, 9)} ${e.text}`);
  }
}


// ---------- 入口 ----------

switch (cmd) {
  case "save-params":
    await saveParams(openProject(), flag("conn"));
    break;
  case "load-params":
    await loadParams(openProject(), flag("conn"));
    break;
  case "backup":
    await backup(openProject());
    break;
  case "restore":
    restore(rest[0], rest[1]);
    break;
  case "records":
    records(openProject());
    break;
  default:
    console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 13).map((l) => l.replace(/^ \* ?/, "")).join("\n"));
    process.exit(cmd ? 2 : 0);
}
process.exit(0);
