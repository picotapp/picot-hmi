/**
 * 画面と Node-RED のやり取り（基本設計 DS-3）。WebSocket で JSON を送る。
 * Node-RED 側（40_NodeRED連携）も同じ型を使う。
 */
import type { AttrRef, SourceStatus, Writer } from "./types";

export const PROTOCOL_VERSION = 1;

/** 値 1 件。i = タグ、a = 属性名、v = 値、ts = 時刻（ms） */
export interface WireValue {
  i: string;
  a: string;
  v: unknown;
  ts: number;
}

/** Node-RED → 画面 */
export type ServerMessage =
  /** 接続した直後に全部 */
  | { t: "snapshot"; v?: number; values: WireValue[]; writable?: string[] }
  /** 変わったものだけ */
  | { t: "update"; values: WireValue[] }
  /** PLC との通信の状態（Node-RED と画面の間の状態ではない） */
  | { t: "status"; status: SourceStatus }
  /** 書き込みの結果。reason は PLC が断った理由（対応表で文にしたもの） */
  | { t: "writeResult"; id: number; ok: boolean; reason?: string };

/** 画面 → Node-RED */
export type ClientMessage =
  /** つないだ直後に送る（Node-RED の WebSocket の部品は「つながった」を知らせないので、これを合図に snapshot を返す） */
  | { t: "hello"; v: number }
  | { t: "write"; id: number; ref: AttrRef; value: unknown; as: Writer }
  /** デモの筋書き（加熱・故障・速さ・通信断など。模擬の PLC だけ）。通信断の間も送れる */
  | { t: "demo"; act: string; value?: unknown };

const isValue = (x: unknown): x is WireValue => {
  const o = x as WireValue;
  return !!o && typeof o.i === "string" && typeof o.a === "string" && typeof o.ts === "number" && "v" in o;
};
const STATUSES: readonly string[] = ["connected", "connecting", "disconnected"];

/** 受け取った文字列を確かめて型を付ける。形が違えば null（壊れたメッセージで画面を落とさない） */
export function parseServerMessage(text: string): ServerMessage | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  switch (m.t) {
    case "snapshot":
    case "update":
      return Array.isArray(m.values) && m.values.every(isValue) ? (m as ServerMessage) : null;
    case "status":
      return STATUSES.includes(m.status as string) ? (m as ServerMessage) : null;
    case "writeResult":
      return typeof m.id === "number" && typeof m.ok === "boolean" ? (m as ServerMessage) : null;
    default:
      return null;
  }
}

const WRITERS: readonly string[] = ["block", "operator", "engineer", "program"];

/** Node-RED 側で使う：画面から来た文字列を確かめる */
export function parseClientMessage(text: string): ClientMessage | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (m?.t === "hello") return typeof m.v === "number" ? (m as unknown as ClientMessage) : null;
  if (m?.t === "demo") return typeof m.act === "string" ? (m as unknown as ClientMessage) : null;
  const ref = m?.ref as AttrRef | undefined;
  if (m?.t !== "write" || typeof m.id !== "number" || !ref || typeof ref.instance !== "string" || typeof ref.attribute !== "string") return null;
  if (!WRITERS.includes(m.as as string) || !("value" in m)) return null;
  return m as unknown as ClientMessage;
}
