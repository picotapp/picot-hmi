import type { InterlockDef, Writer } from "./types";

/**
 * C&E表（CSV）→ 画面定義の interlocks への変換と、突き合わせ（検査 C-10）。
 * 形式：spec/05_インターロック定義_CE表.md
 * AI も人もこの変換を通す。中身（原因・動作・解除条件）は C&E表だけが決める。
 */

const ACTION: Record<string, InterlockDef["actions"][number]["action"]> = {
  閉: "close", 全閉: "close", 開: "open", 全開: "open", 停止: "stop", 起動: "start",
};
const COND: Record<string, string> = { 動作: "active", HH: "hh", LL: "ll", H: "h", L: "l", 故障: "bad" };
const WRITER: Record<string, Writer> = { 運転員: "operator", エンジニア: "engineer" };

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "", q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === "," && !q) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/** 「# シート1」「# シート2」で区切られた CSV を読む */
export function parseCeCsv(text: string): InterlockDef[] {
  const sections: string[][][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) { sections.push([]); continue; }
    if (!sections.length) sections.push([]);
    sections[sections.length - 1].push(splitCsvLine(line));
  }
  if (sections.length < 2) throw new Error("C&E表には「インターロック一覧」と「C&E表」の2つのシートが必要です");
  const [list, matrix] = sections;
  const lh = list[0], mh = matrix[0];
  const col = (h: string[], name: string) => {
    const i = h.indexOf(name);
    if (i < 0) throw new Error(`列「${name}」がありません`);
    return i;
  };

  const defs = new Map<string, InterlockDef>();
  for (const r of list.slice(1)) {
    const id = r[col(lh, "IL番号")];
    defs.set(id, {
      id,
      description: r[col(lh, "名称")],
      causes: [],
      actions: [],
      reset: {
        mode: r[col(lh, "リセット方式")] === "自動" ? "auto" : "manual",
        by: WRITER[r[col(lh, "リセット権限")]] ?? "operator",
        text: r[col(lh, "リセット条件")],
      },
      firstOut: r[col(lh, "ファーストアウト")] === "あり",
    });
  }

  const effectCols = mh
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => h.includes(":"))
    .map(({ h, i }) => {
      const [tag, act] = h.split(":");
      const action = ACTION[act];
      if (!action) throw new Error(`動作「${act}」は使えません（開・閉・起動・停止・全開・全閉）`);
      return { tag, action, i };
    });

  for (const r of matrix.slice(1)) {
    const id = r[col(mh, "IL番号")];
    const d = defs.get(id);
    if (!d) throw new Error(`C&E表の ${id} がインターロック一覧にありません`);
    const cond = r[col(mh, "原因条件")];
    const di = mh.indexOf("遅延[s]");
    const delay = di >= 0 ? Number(r[di] || 0) : 0;
    d.causes.push({ tag: r[col(mh, "原因タグ")], condition: COND[cond] ?? cond, text: r[col(mh, "原因の説明")], ...(delay ? { delay } : {}) });
    for (const e of effectCols) {
      if (r[e.i].toUpperCase() === "X" && !d.actions.some((a) => a.tag === e.tag && a.action === e.action)) {
        d.actions.push({ tag: e.tag, action: e.action });
      }
    }
  }
  return [...defs.values()];
}

/** 画面定義の interlocks と C&E表の突き合わせ。差があれば文章で返す（空なら一致） */
export function compareInterlocks(screen: InterlockDef[], ce: InterlockDef[]): string[] {
  const diffs: string[] = [];
  const key = (o: unknown) => JSON.stringify(o);
  const byId = (xs: InterlockDef[]) => new Map(xs.map((x) => [x.id, x]));
  const s = byId(screen), c = byId(ce);
  for (const id of c.keys()) if (!s.has(id)) diffs.push(`${id}：C&E表にあるが画面定義にない`);
  for (const id of s.keys()) if (!c.has(id)) diffs.push(`${id}：画面定義にあるが C&E表にない`);
  for (const [id, a] of s) {
    const b = c.get(id);
    if (!b) continue;
    const causes = (d: InterlockDef) => d.causes.map((x) => key([x.tag, x.condition])).sort();
    const delays = (d: InterlockDef) => d.causes.map((x) => key([x.tag, x.condition, x.delay ?? 0])).sort();
    const actions = (d: InterlockDef) => d.actions.map((x) => key([x.tag, x.action])).sort();
    if (key(causes(a)) !== key(causes(b))) diffs.push(`${id}：原因が C&E表と違う`);
    else if (key(delays(a)) !== key(delays(b))) diffs.push(`${id}：原因の遅延が C&E表と違う`);
    if (key(actions(a)) !== key(actions(b))) diffs.push(`${id}：動作が C&E表と違う`);
    if (a.reset.mode !== b.reset.mode || a.reset.by !== b.reset.by || a.reset.text !== b.reset.text) diffs.push(`${id}：リセットが C&E表と違う`);
    if (a.firstOut !== b.firstOut) diffs.push(`${id}：ファーストアウトの有無が C&E表と違う`);
  }
  return diffs;
}
