import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { ScreenDef } from "../core/types";
import type { BridgeOptions } from "../bridge/bridgeBase";
import { PlcBridge, type BlockMap } from "../bridge/plcBridge";
import { ProxyBridge, type ProxyMap } from "../bridge/proxyBridge";
import { SqliteStore } from "./sqliteStore";

/**
 * プロジェクトフォルダー（HMI 07 の 2 章、基本設計 7.3）。復元に要るものはこのフォルダー 1 つにまとめる。
 *   picot-project.json  名前・画面定義・つなぐ PLC の一覧
 *   screens/  node-red/  plc/  params/  records/（記録。Git・既定のバックアップに入れない）
 */

export const PROJECT_FILE = "picot-project.json";
export const BACKUP_MANIFEST = "picot-backup.json";
/** バックアップに入れないフォルダー（records は --with-records のときだけ入れる） */
const SKIP_DIRS = new Set([".git", "node_modules", "backups", "records"]);

export interface Connection {
  name: string;
  /** standard：Blocks の PLC（判定は PLC・受付箱）、proxy：既存システム（判定は Node-RED・許可リスト） */
  mode: "standard" | "proxy";
  /** 画面がつなぐ WebSocket のパス */
  ws: string;
  modbus: { host: string; port: number; unitId?: number };
  /** 対応表（プロジェクトからの相対パス） */
  map: string;
  /** PLC のプログラム（program.zip と ST 一式）を置くフォルダー */
  plc?: string;
}

export interface ProjectFile {
  format: "picot-hmi-project";
  formatVersion: 1;
  name: string;
  title?: string;
  /** 画面定義（プロジェクトからの相対パス） */
  screen: string;
  settings?: string;
  connections: Connection[];
}

export interface Project {
  dir: string;
  file: ProjectFile;
  screen: ScreenDef;
  version: string;
  connection(name?: string): Connection;
  map(name?: string): BlockMap | ProxyMap;
  /** 記録のファイル */
  recordPath(name?: string): string;
  /** パラメーターセーブのファイル（最初の接続は params/parameters.json、ほかは params/parameters-<名前>.json） */
  paramsPath(name?: string): string;
}

const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

export function loadProject(dir: string): Project {
  const root = resolve(dir);
  const pf = join(root, PROJECT_FILE);
  if (!existsSync(pf)) throw new Error(`プロジェクトフォルダーではありません（${PROJECT_FILE} がない）：${root}`);
  const file = readJson(pf) as ProjectFile;
  if (file.format !== "picot-hmi-project" || file.formatVersion !== 1) throw new Error(`${PROJECT_FILE} の形式が違います`);
  const connection = (name?: string) => {
    const c = name ? file.connections.find((x) => x.name === name) : file.connections[0];
    if (!c) throw new Error(`接続 ${name} はプロジェクトにありません（${file.connections.map((x) => x.name).join("、")}）`);
    return c;
  };
  return {
    dir: root,
    file,
    screen: readJson(join(root, file.screen)) as ScreenDef,
    version: projectVersion(root),
    connection,
    map: (name) => readJson(join(root, connection(name).map)),
    recordPath: (name) => join(root, "records", `${connection(name).name}.db`),
    paramsPath: (name) => {
      const c = connection(name);
      return join(root, "params", c === file.connections[0] ? "parameters.json" : `parameters-${c.name}.json`);
    },
  };
}

/** バックアップに入れるファイル（プロジェクトからの相対パス。区切りは /） */
export function projectFiles(dir: string, opts: { withRecords?: boolean } = {}): string[] {
  const root = resolve(dir);
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) && d === root && !(e.name === "records" && opts.withRecords)) continue;
        walk(p);
      } else if (e.isFile() && !(d === root && e.name === BACKUP_MANIFEST)) {
        // 記録は SQLite の作業中のファイル（-wal・-shm）を入れない（写しを別に取る）
        if (/\.db-(wal|shm)$/.test(e.name)) continue;
        out.push(relative(root, p).split(sep).join("/"));
      }
    }
  };
  walk(root);
  return out.sort();
}

const isParams = (path: string) => path.startsWith("params/");

export const sha256 = (buf: Buffer | Uint8Array) => createHash("sha256").update(buf).digest("hex");

export interface ManifestFile {
  path: string;
  size: number;
  sha256: string;
}
export interface BackupManifest {
  format: "picot-hmi-backup";
  formatVersion: 1;
  project: string;
  version: string;
  createdAt: string;
  withParams: boolean;
  withRecords: boolean;
  files: ManifestFile[];
}

/** 目録と中身を比べる（欠け・壊れ・足されたファイル） */
export function checkManifest(dir: string, m: BackupManifest): { missing: string[]; changed: string[] } {
  const missing: string[] = [];
  const changed: string[] = [];
  for (const f of m.files) {
    const p = join(dir, f.path);
    if (!existsSync(p)) missing.push(f.path);
    else if (sha256(readFileSync(p)) !== f.sha256) changed.push(f.path);
  }
  return { missing, changed };
}

const git = (dir: string, args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();

/**
 * プロジェクトの版（ST-7）。記録の各行・parameters.json・バックアップに付ける。
 * params/ は版に含めない（版は画面定義・対応表・PLC のプログラムの版。パラメーターセーブのたびに版が変わらないように）。
 * - Git の中：このフォルダーを最後に変えたコミット（変更が残っていれば -dirty）
 * - バックアップから戻したフォルダー：目録の版（中身が目録と違えば +changed）
 * - どちらでもない：中身のハッシュ（sha-…）
 */
export function projectVersion(dir: string): string {
  const root = resolve(dir);
  try {
    if (git(root, ["rev-parse", "--is-inside-work-tree"]) === "true") {
      const spec = ["--", ".", ":(exclude)params"];
      const h = git(root, ["log", "-1", "--format=%h", ...spec]);
      if (h) return git(root, ["status", "--porcelain", ...spec]) ? `${h}-dirty` : h;
    }
  } catch {
    /* Git でない */
  }
  const mf = join(root, BACKUP_MANIFEST);
  if (existsSync(mf)) {
    const m = readJson(mf) as BackupManifest;
    const { missing, changed } = checkManifest(root, { ...m, files: m.files.filter((f) => !isParams(f.path)) });
    return missing.length || changed.length ? `${m.version}+changed` : m.version;
  }
  const h = createHash("sha256");
  for (const f of projectFiles(root)) if (!isParams(f)) h.update(f).update(readFileSync(join(root, f)));
  return `sha-${h.digest("hex").slice(0, 10)}`;
}

/** Node-RED のフローから呼ぶ：接続 1 つ分の部品を、記録（SQLite）付きで作る */
export function createBridge(project: Project, name: string, opts: BridgeOptions = {}): PlcBridge | ProxyBridge {
  const c = project.connection(name);
  const store = opts.store ?? new SqliteStore(project.recordPath(c.name), project.version);
  const o = { ...opts, store, name: c.name };
  return c.mode === "proxy" ? new ProxyBridge(project.screen, project.map(c.name) as ProxyMap, o) : new PlcBridge(project.screen, project.map(c.name) as BlockMap, o);
}

/** ファイルの大きさ（目録用） */
export const sizeOf = (p: string) => statSync(p).size;
