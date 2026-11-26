/**
 * JSON Schema（2020-12）の小さな検査器。schema/ の Schema が使う語だけを扱う。
 * 外部の検査器を使わないのは、ブラウザーに載せる量を減らすことと、誤りを日本語で「どこが・何が」と出すため
 * （AI に貼り返して直させる：HMI 08 の 3.1・3.3）。結果が定番の検査器と一致することはテストで確かめる。
 * Schema に知らない語があれば、黙って通さずに例外を出す。
 */

export interface SchemaError {
  /** JSON Pointer（例：/instances/3/params/rangeHi） */
  pointer: string;
  message: string;
}

type Schema = Record<string, unknown> | boolean;

const IGNORED = new Set(["$schema", "$id", "$defs", "title", "description"]);
const KNOWN = new Set([
  ...IGNORED, "type", "properties", "required", "additionalProperties", "items", "prefixItems", "minItems", "maxItems",
  "enum", "const", "minimum", "maximum", "exclusiveMinimum", "minLength", "pattern", "allOf", "anyOf", "if", "then", "$ref",
]);

const TYPE_JA: Record<string, string> = { object: "オブジェクト { }", array: "配列 [ ]", string: "文字列", number: "数値", integer: "整数", boolean: "true か false", null: "null" };

const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const isType = (v: unknown, t: string) => (t === "integer" ? Number.isInteger(v) : t === "number" ? typeof v === "number" && Number.isFinite(v) : typeOf(v) === t);
const show = (v: unknown) => (typeof v === "string" ? `"${v}"` : JSON.stringify(v));

export function checkSchema(root: Schema, value: unknown): SchemaError[] {
  const errors: SchemaError[] = [];
  const resolveRef = (ref: string): Schema => {
    if (!ref.startsWith("#/")) throw new Error(`Schema の $ref ${ref} は扱えません`);
    let s: unknown = root;
    for (const k of ref.slice(2).split("/")) s = (s as Record<string, unknown>)?.[k];
    if (s === undefined) throw new Error(`Schema の $ref ${ref} が見つかりません`);
    return s as Schema;
  };

  const walk = (s: Schema, v: unknown, ptr: string, out: SchemaError[]): void => {
    const add = (message: string): void => void out.push({ pointer: ptr, message });
    if (s === true) return;
    if (s === false) return add("ここには何も書けません");
    for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`Schema の語 ${k} は扱えません（${ptr || "/"}）`);
    if (typeof s.$ref === "string") walk(resolveRef(s.$ref), v, ptr, out);

    if (s.type !== undefined) {
      const ts = (Array.isArray(s.type) ? s.type : [s.type]) as string[];
      if (!ts.some((t) => isType(v, t))) return add(`${ts.map((t) => TYPE_JA[t] ?? t).join("か")}にしてください（今は ${show(v)}）`);
    }
    if ("const" in s && JSON.stringify(v) !== JSON.stringify(s.const)) return add(`${show(s.const)} にしてください（今は ${show(v)}）`);
    if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) {
      return add(`使える値は ${s.enum.map(show).join("・")} です（今は ${show(v)}）`);
    }
    if (typeof v === "number") {
      if (typeof s.minimum === "number" && v < s.minimum) add(`${s.minimum} 以上にしてください（今は ${v}）`);
      if (typeof s.maximum === "number" && v > s.maximum) add(`${s.maximum} 以下にしてください（今は ${v}）`);
      if (typeof s.exclusiveMinimum === "number" && v <= s.exclusiveMinimum) add(`${s.exclusiveMinimum} より大きくしてください（今は ${v}）`);
    }
    if (typeof v === "string") {
      if (typeof s.minLength === "number" && v.length < s.minLength) add("空にしないでください");
      if (typeof s.pattern === "string" && !new RegExp(s.pattern, "u").test(v)) add(`形が違います（${s.pattern}）：${show(v)}`);
    }
    if (Array.isArray(v)) {
      if (typeof s.minItems === "number" && v.length < s.minItems) add(`${s.minItems} 個以上にしてください（今は ${v.length} 個）`);
      if (typeof s.maxItems === "number" && v.length > s.maxItems) add(`${s.maxItems} 個以下にしてください（今は ${v.length} 個）`);
      const pre = (s.prefixItems as Schema[] | undefined) ?? [];
      v.forEach((x, i) => {
        const item = i < pre.length ? pre[i] : (s.items as Schema | undefined);
        if (item !== undefined) walk(item, x, `${ptr}/${i}`, out);
      });
    }
    if (typeOf(v) === "object") {
      const o = v as Record<string, unknown>;
      const props = (s.properties as Record<string, Schema> | undefined) ?? {};
      for (const r of (s.required as string[] | undefined) ?? []) if (!(r in o)) add(`項目「${r}」がありません`);
      for (const [k, x] of Object.entries(o)) {
        if (k in props) walk(props[k], x, `${ptr}/${esc(k)}`, out);
        else if (s.additionalProperties === false) {
          const names = Object.keys(props);
          out.push({ pointer: `${ptr}/${esc(k)}`, message: `「${k}」は使えない項目です${names.length ? `（使える項目：${names.join("・")}）` : ""}` });
        } else if (s.additionalProperties && typeof s.additionalProperties === "object") walk(s.additionalProperties as Schema, x, `${ptr}/${esc(k)}`, out);
      }
    }
    for (const sub of (s.allOf as Schema[] | undefined) ?? []) walk(sub, v, ptr, out);
    if (Array.isArray(s.anyOf)) {
      const tries = (s.anyOf as Schema[]).map((sub) => {
        const e: SchemaError[] = [];
        walk(sub, v, ptr, e);
        return e;
      });
      if (!tries.some((e) => e.length === 0)) {
        // 型が合う候補があれば、その候補の誤りを出す（無ければまとめて）
        const typed = tries.find((e) => !e.some((x) => x.pointer === ptr && /にしてください（今は/.test(x.message)));
        if (typed) out.push(...typed);
        else add(`形が違います（今は ${show(v)}）`);
      }
    }
    if (s.if !== undefined) {
      const e: SchemaError[] = [];
      walk(s.if as Schema, v, ptr, e);
      if (e.length === 0 && s.then !== undefined) walk(s.then as Schema, v, ptr, out);
    }
  };

  walk(root, value, "", errors);
  return errors;
}

const esc = (k: string) => k.replace(/~/g, "~0").replace(/\//g, "~1");
