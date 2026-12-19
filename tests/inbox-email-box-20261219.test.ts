import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const admin = readFileSync("client/src/Admin.tsx", "utf8");

describe("inbox email delivery box", () => {
  test("band box, click par khulta hai, failed badge band mein bhi dikhta hai", () => {
    expect(admin).toContain("const [open, setOpen] = useState(false)");
    expect(admin).toContain("aria-expanded={open}");
    expect(admin).toContain("{open && (<>");
    expect(admin).toContain("emails did not go");
  });
  test("public support aur user help alag sections, page 50", () => {
    expect(admin).toContain("Public Support");
    expect(admin).toContain("User Help");
    expect(admin).toContain("const ADMIN_PAGE_SIZE = 50");
  });
});
