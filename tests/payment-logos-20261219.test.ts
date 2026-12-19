import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src=(p:string)=>readFileSync(p,"utf8");
describe("payment logos white box nahi 2026-12-19",()=>{
 test("MethodLogo sirf logo, box/ring/bg nahi (har country/method)",()=>{
  const l=src("client/src/lib.tsx");
  expect(l).not.toContain("bg-[#fff8f1] px-1.5 ring-1");
  expect(l).toContain("method-logo flex h-9 w-16");
  expect(l).toContain("mix-blend-multiply dark:mix-blend-normal");
 });
 test("built-in logos transparent webp",()=>{
  for(const n of ["easypaisa","jazzcash","binance","payoneer","paypal","wise","upi","bank"]){
   const b=readFileSync(`client/src/assets/logo-${n}.webp`);
   expect(b.subarray(0,4).toString()).toBe("RIFF");
   expect(b.includes(Buffer.from("ALPH"))||b.includes(Buffer.from("VP8L"))).toBe(true);
  }
 });
});
