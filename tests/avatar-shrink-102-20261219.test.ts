// #102 (owner-approved 2026-12-19): purani bari avatar photo
// shrink — dikhne mein size same, file choti.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { shrinkAvatarBytes } from "../server/src/imageHash";

const src = (p: string) => readFileSync(p, "utf8");

async function bigPhoto(width: number, height: number): Promise<Uint8Array> {
  const seed = new Uint8Array(
    await Bun.file("client/src/assets/squirrel-logo-small.webp").arrayBuffer(),
  );
  return await new Bun.Image(seed).resize(width, height).png().bytes();
}

describe("#102 avatar shrink", () => {
  test("bari photo 256px WebP ho jati hai, aspect ratio same", async () => {
    const big = await bigPhoto(1024, 768);
    const out = await shrinkAvatarBytes(big);
    expect(out).not.toBeNull();
    expect(out!.mimeType).toBe("image/webp");
    expect(Math.max(out!.width, out!.height)).toBe(256);
    expect(out!.width).toBe(256);
    expect(out!.height).toBe(192);
    expect(out!.bytes.length).toBeLessThan(big.length);
    // WebP magic bytes.
    expect(out!.bytes.toString("ascii", 0, 4)).toBe("RIFF");
    expect(out!.bytes.toString("ascii", 8, 12)).toBe("WEBP");
  });

  test("choti photo chhui nahi jati", async () => {
    const small = await bigPhoto(128, 128);
    expect(await shrinkAvatarBytes(small)).toBeNull();
    const exact = await bigPhoto(256, 256);
    expect(await shrinkAvatarBytes(exact)).toBeNull();
  });

  test("kharab bytes par null, original safe", async () => {
    expect(await shrinkAvatarBytes(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(await shrinkAvatarBytes(new Uint8Array([]))).toBeNull();
  });

  test("boot par purani photos khud shrink, guarded DB update", () => {
    const server = src("server/src/server.ts");
    expect(server).toContain("shrinkExistingAvatars");
    expect(server).toContain("picture_url = ? WHERE id = ? AND picture_url = ?");
    expect(server).toContain('key.startsWith("avatars/")');
    // Display size kahin nahi badla — client avatar classes same.
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).toContain("h-10 w-10");
    expect(dash).toContain("h-16 w-16");
  });

  test("nayi upload bhi server par shrink hoti hai", () => {
    const actions = src("server/src/actions.ts");
    expect(actions).toContain("shrinkAvatarBytes(decoded.bytes)");
  });
});
