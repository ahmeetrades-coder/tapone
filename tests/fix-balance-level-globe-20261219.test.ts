import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src=(p:string)=>readFileSync(p,"utf8");
describe("owner fix 2026-12-19 balance/level/globe",()=>{
 test("Balance text hamesha, box patla w-fit",()=>{
  const d=src("client/src/Dashboard.tsx");
  expect(d).toContain('{`${translate(lang, "Balance")} ${headerBalance}`}');
  expect(d).not.toContain("headerBalance.length + 8 > 16");
  expect(d).toContain("flex h-8 w-auto max-w-full flex-none");
 });
 test("level aage 10000 kahin nahi, level+rank pehle jaisa",()=>{
  const d=src("client/src/Dashboard.tsx");
  expect(d).not.toContain("maxTitleLevel");
  expect(d).toContain('Lv.{d ? fmtNumber(d.level) : "–"}');
  expect(d).toContain("{d?.title &&");
 });
 test("globe aur chota 28/36 icon 16",()=>{
  const a=src("client/src/App.tsx");
  expect(a).toContain("aspect-square h-7 w-7 min-h-0 min-w-0 flex-none");
  expect(a).toContain("min-[480px]:h-9 min-[480px]:w-9");
  expect(a).toContain('Icons.globe("block h-4 w-4 flex-none")');
 });
});
