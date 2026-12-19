// Server-side perceptual dHash (#14, owner order 2026-12-18): the
// "milti photo" fingerprint is computed HERE from the uploaded
// photo bytes — never taken from the phone/client, which could send
// any number and dodge the Admin duplicate warning. The photo is
// decoded with Bun.Image (the server runtime), shrunk to a small
// PNG, and the 9x8 grayscale-gradient dHash is derived from those
// pixels, same shape as the old client hash (16 hex chars) so the
// existing distance/band warning code keeps working unchanged.
// Any failure (runtime without Bun.Image, undecodable photo) returns
// null: the exact SHA-256 hash still guards identical photos, and a
// client-sent number is never used as a fallback.
import { inflateSync } from "node:zlib";

interface BunImageLike {
  resize(
    width: number,
    height?: number,
    options?: { fit?: "fill" | "inside"; withoutEnlargement?: boolean },
  ): BunImageLike;
  png(): { bytes(): Promise<Uint8Array> };
  webp(options?: { quality?: number }): { bytes(): Promise<Uint8Array> };
  metadata(): Promise<{ width: number; height: number; format: string }>;
}
type BunImageCtor = new (bytes: Uint8Array) => BunImageLike;

/** Grayscale rows of an 8-bit non-interlaced PNG, or null. Only the
 *  small PNG Bun.Image just produced is parsed here (colour types
 *  0/2/4/6, bit depth 8; 16-bit takes the high byte). */
function pngGrayRows(png: Buffer): number[][] | null {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) return null;
  let width = 0, height = 0, bitDepth = 0, colorType = -1, interlace = 0;
  const idat: Buffer[] = [];
  let i = 8;
  while (i + 12 <= png.length) {
    const len = png.readUInt32BE(i);
    const type = png.toString("ascii", i + 4, i + 8);
    const data = png.subarray(i + 8, i + 8 + len);
    if (data.length < len) return null;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
    } else if (type === "IDAT") idat.push(Buffer.from(data));
    else if (type === "IEND") break;
    i += 12 + len;
  }
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!width || !height || interlace !== 0 || channels === 0) return null;
  if (bitDepth !== 8 && bitDepth !== 16) return null;
  const bytesPerSample = bitDepth / 8;
  const bpp = channels * bytesPerSample;
  const stride = width * bpp;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  if (raw.length < height * (stride + 1)) return null;
  const rows: number[][] = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? line[x - bpp]! : 0;
      const up = prev[x]!;
      const upLeft = x >= bpp ? prev[x - bpp]! : 0;
      let v = line[x]!;
      if (filter === 1) v = (v + left) & 255;
      else if (filter === 2) v = (v + up) & 255;
      else if (filter === 3) v = (v + ((left + up) >> 1)) & 255;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
        v = (v + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 255;
      } else if (filter !== 0) return null;
      line[x] = v;
    }
    const gray: number[] = [];
    for (let x = 0; x < width; x++) {
      const o = x * bpp;
      const s = (c: number) => line[o + c * bytesPerSample]!;
      let lum: number;
      let alpha = 255;
      if (colorType === 0) lum = s(0);
      else if (colorType === 4) { lum = s(0); alpha = s(1); }
      else {
        lum = 0.299 * s(0) + 0.587 * s(1) + 0.114 * s(2);
        if (colorType === 6) alpha = s(3);
      }
      gray.push((lum * alpha + 255 * (255 - alpha)) / 255);
    }
    rows.push(gray);
    prev = line;
  }
  return rows;
}

/**
 * 64-bit dHash (16 hex) of the photo, computed on the server.
 * centreCrop: face scans hash the centre 60% (the face), like the
 * old client hash did; proof screenshots hash the whole frame.
 */
export async function serverPerceptualHash(
  bytes: Buffer,
  opts: { centreCrop?: boolean } = {},
): Promise<string | null> {
  try {
    const ctor = (globalThis as { Bun?: { Image?: unknown } }).Bun?.Image as
      | BunImageCtor
      | undefined;
    if (typeof ctor !== "function" || bytes.length === 0) return null;
    // 90x80 working size: each dHash cell averages a 10x10 block,
    // so recompression noise does not flip bits.
    const small = await new ctor(bytes).resize(90, 80).png().bytes();
    const rows = pngGrayRows(Buffer.from(small));
    if (!rows || rows.length !== 80 || rows[0]?.length !== 90) return null;
    const x0 = opts.centreCrop ? 18 : 0; // centre 60% of 90 = 54 wide
    const y0 = opts.centreCrop ? 16 : 0; // centre 60% of 80 = 48 high
    const cellW = (opts.centreCrop ? 54 : 90) / 9;
    const cellH = (opts.centreCrop ? 48 : 80) / 8;
    const gray: number[] = [];
    for (let cy = 0; cy < 8; cy++) {
      for (let cx = 0; cx < 9; cx++) {
        let sum = 0, n = 0;
        for (let y = Math.floor(y0 + cy * cellH); y < y0 + (cy + 1) * cellH; y++)
          for (let x = Math.floor(x0 + cx * cellW); x < x0 + (cx + 1) * cellW; x++) {
            sum += rows[y]![x]!;
            n++;
          }
        gray.push(n ? sum / n : 0);
      }
    }
    let bits = 0n;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++)
        bits = (bits << 1n) | (gray[y * 9 + x]! > gray[y * 9 + x + 1]! ? 1n : 0n);
    return bits.toString(16).padStart(16, "0");
  } catch {
    return null;
  }
}

/**
 * #102 (owner-approved 2026-12-19): shrink an avatar photo to at
 * most 256px on its longest side, WebP — the same size new uploads
 * already get in the browser. Aspect ratio is preserved (fit
 * "inside", never enlarged, auto-orient first), so the picture
 * shows exactly as before in its fixed-size circle; only the file
 * gets smaller. Returns null when the photo is already small
 * enough, cannot be decoded, or the result would not be smaller —
 * the original then stays untouched.
 */
export async function shrinkAvatarBytes(
  bytes: Uint8Array,
): Promise<{ bytes: Buffer; mimeType: "image/webp"; width: number; height: number } | null> {
  try {
    const ctor = (globalThis as { Bun?: { Image?: unknown } }).Bun?.Image as
      | BunImageCtor
      | undefined;
    if (typeof ctor !== "function" || bytes.length === 0) return null;
    const meta = await new ctor(bytes).metadata();
    if (!meta.width || !meta.height) return null;
    if (Math.max(meta.width, meta.height) <= 256) return null;
    const out = await new ctor(bytes)
      .resize(256, 256, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 })
      .bytes();
    if (out.length === 0 || out.length >= bytes.length) return null;
    const outMeta = await new ctor(out).metadata();
    if (Math.max(outMeta.width, outMeta.height) > 256) return null;
    // Aspect ratio must survive (rounding to whole pixels aside) —
    // a stretched picture would look different on screen.
    const inRatio = meta.width / meta.height;
    const outRatio = outMeta.width / outMeta.height;
    if (Math.abs(inRatio - outRatio) / inRatio > 0.02) return null;
    return {
      bytes: Buffer.from(out),
      mimeType: "image/webp",
      width: outMeta.width,
      height: outMeta.height,
    };
  } catch {
    return null;
  }
}

/**
 * #111: asal camera photo ki pixel jaanch — dimensions, roshni aur
 * variation. Khaali/kaali/solid photo (nakli landmark ke saath
 * bheji gayi) yahan rukti hai. Null = decode nahi hua.
 */
export async function facePhotoStats(
  bytes: Uint8Array,
): Promise<{ width: number; height: number; mean: number; stddev: number } | null> {
  try {
    const ctor = (globalThis as { Bun?: { Image?: unknown } }).Bun?.Image as
      | BunImageCtor
      | undefined;
    if (typeof ctor !== "function" || bytes.length === 0) return null;
    const meta = await new ctor(bytes).metadata();
    if (!meta.width || !meta.height) return null;
    const small = await new ctor(bytes).resize(64, 64).png().bytes();
    const rows = pngGrayRows(Buffer.from(small));
    if (!rows?.length) return null;
    let sum = 0, n = 0;
    for (const row of rows) for (const v of row) { sum += v; n++; }
    const mean = sum / n;
    let varSum = 0;
    for (const row of rows) for (const v of row) varSum += (v - mean) ** 2;
    return { width: meta.width, height: meta.height, mean, stddev: Math.sqrt(varSum / n) };
  } catch {
    return null;
  }
}
