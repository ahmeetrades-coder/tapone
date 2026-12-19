import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const d = readFileSync("client/src/Dashboard.tsx", "utf8");
describe("More pehle wala setup 2026-12-19", () => {
  test("Surveys aur Level More mein nahi (owner order 2026-12-10)", () => {
    expect(d).toContain('t.id !== "surveys"');
    expect(d).toContain('t.id !== "level"');
    const order = d.slice(d.indexOf("const MORE_ORDER"), d.indexOf("const moreRank"));
    expect(order).not.toContain('"surveys"');
    expect(order).not.toContain('"level"');
    expect(d).not.toContain("Surveys and Level are back in More");
  });
  test("level ke aage 10,000 kahin nahi", () => {
    expect(d).not.toContain("maxTitleLevel");
    expect(d).not.toContain("/ 10,000");
    expect(d).not.toContain("/ 10,001");
  });
});
