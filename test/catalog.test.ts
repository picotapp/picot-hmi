import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildCatalog } from "../scripts/catalog";

describe("部品カタログ（HMI 08 の 3.2）", () => {
  it("ai/02_部品カタログ.md は今のテンプレート・Schema から作ったものと同じ（違えば npm run catalog）", () => {
    expect(readFileSync(resolve(__dirname, "../ai/02_部品カタログ.md"), "utf8")).toBe(buildCatalog());
  });
});
