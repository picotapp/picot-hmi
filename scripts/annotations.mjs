// ISA-101 解説の文章（spec/06_ISA101解説.md）を JSON にする。元データは md の1か所だけ。
// 使い方：node scripts/annotations.mjs  → spec/annotations.ja.json を書き出す
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** md から解説を取り出す。見出し「## N. 題名（`id`）」の節だけを対象にする */
export function parseAnnotationsMd(md) {
  const out = [];
  const sections = md.split(/\n(?=## )/);
  for (const sec of sections) {
    const m = sec.match(/^## (\d+)\. (.+?)（`([a-z0-9-]+)`）/);
    if (!m) continue;
    const para = (label) => {
      const i = sec.indexOf(`**${label}**`);
      if (i < 0) return "";
      const rest = sec.slice(i + label.length + 4).replace(/^\s*\n/, "");
      return rest.split(/\n\s*\n/)[0].trim().replace(/\n/g, "");
    };
    const src = sec.match(/^出どころ：(.+)$/m);
    out.push({ no: Number(m[1]), id: m[3], title: m[2].trim(), pin: para("ピン"), body: para("本文"), source: src ? src[1].trim() : "" });
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = new URL("../spec/", import.meta.url);
  const list = parseAnnotationsMd(readFileSync(new URL("06_ISA101解説.md", dir), "utf8"));
  writeFileSync(new URL("annotations.ja.json", dir), JSON.stringify(list, null, 2) + "\n");
  console.log(`annotations: ${list.length} 件`);
}
