import schema from "../../schema/screen.schema.json";
import { checkSchema } from "./schemaCheck";
import { validateScreen, type Finding } from "./validate";
import type { Settings } from "./settings";
import type { InterlockDef, ScreenDef } from "./types";
import type { TemplateRegistry } from "./templates";

/**
 * 画面定義の検査の入口（HMI 08 の 3.1）。貼られた文字 → JSON として読む → 形（Schema）→ 中身（C-1〜C-12）。
 * 形が崩れていると中身の検査は意味がないので、形が通ったものだけ中身を見る。
 * 「画面定義を試す」ページと、AI の試し（HMI 08 の 4 章）が同じものを使う。
 */

export interface ScreenFinding extends Finding {
  /** 場所（例：instances[3]（LT-101）.params.rangeHi）。中身の検査はタグで場所を言うので無い */
  where?: string;
}

export interface ScreenCheck {
  ok: boolean;
  /** どこまで進んだか。json：JSON として読めない、schema：形の誤り、rules：中身の誤り、ok：合格 */
  stage: "json" | "schema" | "rules" | "ok";
  findings: ScreenFinding[];
  /** JSON として読めたときの中身（形が通ったときは ScreenDef として使える） */
  def?: ScreenDef;
}

/** AI の出力の前後にある説明や ```json の囲みを外して、最初の { から最後の } までを取り出す */
export function extractJson(text: string): string {
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  const body = fence ? fence[1] : text;
  const a = body.indexOf("{"), b = body.lastIndexOf("}");
  return a >= 0 && b > a ? body.slice(a, b + 1) : body.trim();
}

/**
 * JSON の最初の誤りの位置（文字の番号）。JSON.parse の文は実行環境ごとに違い、位置が無いこともあるので自分で探す
 */
export function jsonErrorAt(t: string): number {
  let i = 0;
  const ws = () => {
    while (i < t.length && " \t\n\r".includes(t[i])) i++;
  };
  const fail = (): never => {
    throw i;
  };
  const str = () => {
    i++;
    while (i < t.length && t[i] !== '"') {
      if (t[i] === "\n") fail();
      i += t[i] === "\\" ? 2 : 1;
    }
    if (i >= t.length) fail();
    i++;
  };
  const val = (): void => {
    ws();
    const c = t[i];
    if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      i++;
      ws();
      if (t[i] === close) return void i++;
      for (;;) {
        ws();
        if (c === "{") {
          if (t[i] !== '"') fail();
          str();
          ws();
          if (t[i] !== ":") fail();
          i++;
        }
        val();
        ws();
        if (t[i] === ",") i++;
        else if (t[i] === close) return void i++;
        else fail();
      }
    }
    if (c === '"') return str();
    const m = t.slice(i).match(/^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)/);
    if (!m) fail();
    i += m![0].length;
  };
  try {
    val();
    ws();
    return i < t.length ? i : -1;
  } catch (at) {
    return at as number;
  }
}

function jsonError(text: string): string {
  const at = jsonErrorAt(text);
  if (at < 0) return "JSON として読めません";
  const before = text.slice(0, at).split("\n");
  const near = text.slice(at, at + 12).split("\n")[0];
  return `JSON として読めません（${before.length} 行目 ${before[before.length - 1].length + 1} 文字目のあたり${near ? `：${near}` : "：終わり"}）`;
}

/** JSON Pointer を読みやすい場所にする。配列の要素にはタグか id を添える */
export function describePointer(def: unknown, pointer: string): string {
  if (!pointer) return "（全体）";
  let cur: unknown = def;
  let out = "";
  for (const raw of pointer.slice(1).split("/")) {
    const k = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) {
      const item = cur[Number(k)] as Record<string, unknown> | undefined;
      const name = item && typeof item === "object" ? (item.tag ?? item.id) : undefined;
      out += `[${k}]${typeof name === "string" ? `（${name}）` : ""}`;
    } else if (cur === undefined && /^\d+$/.test(k)) out += `[${k}]`;
    else out += out ? `.${k}` : k;
    cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[k] : undefined;
  }
  return out;
}

export function checkScreen(
  input: string | unknown,
  settings: Settings,
  opts: { templates?: TemplateRegistry; ce?: InterlockDef[]; annotationIds?: string[] } = {},
): ScreenCheck {
  let value: unknown = input;
  if (typeof input === "string") {
    const text = extractJson(input);
    try {
      value = JSON.parse(text);
    } catch {
      return { ok: false, stage: "json", findings: [{ id: "JSON", message: jsonError(text) }] };
    }
  }
  const se = checkSchema(schema as Record<string, unknown>, value);
  if (se.length) {
    return { ok: false, stage: "schema", def: value as ScreenDef, findings: se.map((e) => ({ id: "形", where: describePointer(value, e.pointer), message: e.message })) };
  }
  const def = value as ScreenDef;
  const findings = validateScreen(def, settings, opts);
  return { ok: findings.length === 0, stage: findings.length ? "rules" : "ok", def, findings };
}

/** 検査の結果を、AI に貼り返す文にする（HMI 08 の 3.3 の直しの指示） */
export function findingsText(r: ScreenCheck): string {
  if (r.ok) return "検査の結果：すべて合格です。";
  const lines = r.findings.map((f) => `- [${f.id}] ${f.where ? `${f.where}：` : ""}${f.message}`);
  const head =
    r.stage === "json"
      ? "検査の結果：JSON として読めませんでした。"
      : r.stage === "schema"
        ? `検査の結果：形（screen.schema.json）の誤りが ${r.findings.length} 件あります。`
        : `検査の結果：画面作成基準 §9 の誤りが ${r.findings.length} 件あります。`;
  return `${head}\n${lines.join("\n")}\n\n入力にない機器・値を足さずに、上の誤りだけを直して、画面定義 JSON 全体をもう一度出してください。直し方がわからない項目は「不足情報」に書いてください。`;
}
