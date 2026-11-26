import type { DataSource, ScreenDef } from "./types";
import { TemplateRegistry } from "./templates";
import { checkParam, savedParams } from "./paramRules";

/**
 * パラメーターセーブと読み込み（基本設計 ST-3・ST-5、フェーズ2.5 設計 3章）。
 * 鍵はタグ＋属性名。デモのボタンと、実機の `picot save-params` コマンドで同じ処理を使う。
 */

export const PARAM_FORMAT = "picot-hmi-parameters";

export interface ParamItem {
  tag: string;
  attribute: string;
  value: number;
  unit?: string;
}

export interface ParamFile {
  format: typeof PARAM_FORMAT;
  formatVersion: 1;
  /** 画面定義の id */
  project: string;
  /** 画面定義の版（Git の版番号など） */
  projectVersion?: string;
  savedAt: string;
  params: ParamItem[];
}

/** 今の値を読む関数（データ源が採用している値） */
export type Reader = (tag: string, attribute: string) => unknown;

export interface DiffRow {
  tag: string;
  attribute: string;
  label: string;
  unit: string;
  from: number | undefined;
  to: number;
  /** false なら反映しない（reason に理由） */
  ok: boolean;
  reason?: string;
}

export interface DiffResult {
  /** ファイルそのものが読めない・別のプロジェクトのとき false */
  ok: boolean;
  error?: string;
  /** 反映はできるが、知らせておくこと */
  notes: string[];
  /** 値が変わる項目と、反映できない項目だけ */
  rows: DiffRow[];
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** 今の値を集めて parameters.json の中身を作る */
export function collectParams(def: ScreenDef, read: Reader, opts: { projectVersion?: string; now?: Date; templates?: TemplateRegistry } = {}): ParamFile {
  const reg = opts.templates ?? new TemplateRegistry();
  const params: ParamItem[] = [];
  for (const inst of def.instances) {
    for (const s of savedParams(inst, reg)) {
      const v = num(read(inst.tag, s.attribute));
      if (v !== undefined) params.push({ tag: inst.tag, attribute: s.attribute, value: v, unit: s.unit });
    }
  }
  return {
    format: PARAM_FORMAT,
    formatVersion: 1,
    project: def.id,
    projectVersion: opts.projectVersion,
    savedAt: (opts.now ?? new Date()).toISOString(),
    params,
  };
}

/** ファイルを検査し、今の値との差分を出す（反映の前に人が確かめるための一覧） */
export function diffParams(file: unknown, def: ScreenDef, read: Reader, opts: { projectVersion?: string; templates?: TemplateRegistry } = {}): DiffResult {
  const reg = opts.templates ?? new TemplateRegistry();
  const f = file as Partial<ParamFile> | null;
  if (!f || typeof f !== "object" || f.format !== PARAM_FORMAT || !Array.isArray(f.params)) {
    return { ok: false, error: "パラメーターセーブのファイルではありません", notes: [], rows: [] };
  }
  if (f.formatVersion !== 1) return { ok: false, error: `対応していない形式の版です（${f.formatVersion}）`, notes: [], rows: [] };
  if (f.project !== def.id) return { ok: false, error: `別のプロジェクトのファイルです（ファイル：${f.project}、この画面：${def.id}）`, notes: [], rows: [] };
  const notes: string[] = [];
  if (opts.projectVersion && f.projectVersion && f.projectVersion !== opts.projectVersion) {
    notes.push(`保存したときと画面定義の版が違います（ファイル：${f.projectVersion}、今：${opts.projectVersion}）。項目の過不足に注意してください`);
  }
  if (f.savedAt) {
    const d = new Date(f.savedAt);
    notes.push(`保存日時：${Number.isNaN(d.getTime()) ? f.savedAt : d.toLocaleString("ja-JP")}`);
  }

  const insts = new Map(def.instances.map((i) => [i.tag, i]));
  // 同じ機器の値はまとめて検査する（HH と H を一緒に上げる場合など、途中の順序で落とさないため）
  const byTag = new Map<string, Map<string, number>>();
  for (const it of f.params) {
    if (it && typeof it.tag === "string" && typeof it.attribute === "string" && num(it.value) !== undefined) {
      (byTag.get(it.tag) ?? byTag.set(it.tag, new Map()).get(it.tag)!).set(it.attribute, it.value);
    }
  }
  const rows: DiffRow[] = [];
  for (const it of f.params) {
    const base = { tag: String(it?.tag), attribute: String(it?.attribute), label: String(it?.attribute), unit: it?.unit ?? "", from: undefined, to: Number(it?.value) };
    const inst = insts.get(base.tag);
    if (!inst) {
      rows.push({ ...base, ok: false, reason: "この画面にない機器です" });
      continue;
    }
    const spec = savedParams(inst, reg).find((s) => s.attribute === base.attribute);
    if (!spec) {
      rows.push({ ...base, ok: false, reason: "保存の対象ではない項目です" });
      continue;
    }
    const from = num(read(inst.tag, spec.attribute));
    const row = { ...base, label: spec.label, unit: spec.unit, from };
    if (num(it.value) === undefined) {
      rows.push({ ...row, ok: false, reason: "数値ではありません" });
      continue;
    }
    if (from === it.value) continue;
    const pending = byTag.get(inst.tag)!;
    const reason = checkParam(inst, spec.attribute, it.value, (a) => (pending.has(a) ? pending.get(a) : read(inst.tag, a)));
    rows.push(reason ? { ...row, ok: false, reason } : { ...row, ok: true });
  }
  return { ok: true, notes, rows };
}

/**
 * 差分をエンジニアの要求として書く（H-4：採用は PLC が決める）。
 * 警報設定値は順序の規則があるため、1 件ずつ書くと途中で拒否されることがある。進まなくなるまで繰り返す。
 */
export async function applyParams(rows: DiffRow[], source: Pick<DataSource, "write">): Promise<{ applied: DiffRow[]; failed: { row: DiffRow; reason: string }[] }> {
  let left = rows.filter((r) => r.ok);
  const applied: DiffRow[] = [];
  let last: Map<DiffRow, string> = new Map();
  for (let pass = 0; pass < 5 && left.length; pass++) {
    const next: DiffRow[] = [];
    last = new Map();
    for (const r of left) {
      const res = await source.write({ instance: r.tag, attribute: r.attribute }, r.to, "engineer");
      if (res.ok) applied.push(r);
      else {
        next.push(r);
        last.set(r, res.reason);
      }
    }
    if (next.length === left.length) break;
    left = next;
  }
  return { applied, failed: left.map((row) => ({ row, reason: last.get(row) ?? "反映できませんでした" })) };
}

export interface UnsavedRow {
  tag: string;
  attribute: string;
  label: string;
  unit: string;
  saved: number;
  now: number | undefined;
}

/**
 * 未保存の変更（案 A。Git の「まだコミットしていない変更」と同じ考え方）。
 * 最後にパラメーターセーブした内容と今の値を比べ、違う項目を返す。メンテナンスページに出す（運転画面には出さない）。
 */
export function unsavedParams(saved: ParamFile, def: ScreenDef, read: Reader, opts: { templates?: TemplateRegistry } = {}): UnsavedRow[] {
  const reg = opts.templates ?? new TemplateRegistry();
  const insts = new Map(def.instances.map((i) => [i.tag, i]));
  const rows: UnsavedRow[] = [];
  for (const it of saved.params) {
    const inst = insts.get(it.tag);
    const spec = inst && savedParams(inst, reg).find((s) => s.attribute === it.attribute);
    if (!inst || !spec) continue;
    const now = num(read(it.tag, it.attribute));
    if (now !== it.value) rows.push({ tag: it.tag, attribute: it.attribute, label: spec.label, unit: spec.unit, saved: it.value, now });
  }
  return rows;
}
