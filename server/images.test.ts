import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  normalizeImage,
  parseImage,
  byteHash,
  collectImages,
  PREVIEW_VERSION,
} from "./images.ts";

test("image preview corrects EXIF orientation, fits 1600 and keeps the original untouched", async () => {
  const original = await sharp({
    create: { width: 3200, height: 1600, channels: 3, background: "#bc1234" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const snapshot = Buffer.from(original);
  const normalized = await normalizeImage("image/jpeg", original);
  assert.deepEqual(original, snapshot);
  assert.deepEqual(normalized.original, {
    mime: "image/jpeg",
    size: original.length,
    sha256: byteHash(original),
    width: 3200,
    height: 1600,
  });
  assert.equal(normalized.preview.width, 800);
  assert.equal(normalized.preview.height, 1600);
  assert.equal(normalized.preview.version, PREVIEW_VERSION);
  const metadata = await sharp(normalized.bytes).metadata();
  assert.equal(metadata.orientation, undefined);
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.format, "png");
});
test("PNG/WebP keep aspect ratio and alpha without upscaling, invalid image content is rejected", async () => {
  for (const format of ["png", "webp"] as const) {
    const original = await sharp({
      create: {
        width: 40,
        height: 20,
        channels: 4,
        background: { r: 100, g: 50, b: 25, alpha: 0.25 },
      },
    })
      [format]({ lossless: true } as any)
      .toBuffer();
    const normalized = await normalizeImage("image/" + format, original);
    assert.equal(normalized.preview.width, 40);
    assert.equal(normalized.preview.height, 20);
    const pixel = await sharp(normalized.bytes)
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.equal(pixel.info.channels, 4);
    assert.ok(pixel.data[3] > 0 && pixel.data[3] < 255);
  }
  await assert.rejects(
    normalizeImage("image/png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    /损坏/,
  );
  assert.throws(() => parseImage("data:image/svg+xml;base64,PHN2Zz4="), /格式/);
  assert.throws(
    () =>
      parseImage(
        "data:image/png;base64," +
          Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64"),
      ),
    (e) => (e as any).status === 413,
  );
  const tooManyPixels = await sharp({
    create: { width: 7000, height: 6000, channels: 3, background: "#ffffff" },
  })
    .png()
    .toBuffer();
  await assert.rejects(
    normalizeImage("image/png", tooManyPixels),
    (e) => (e as any).status === 413,
  );
  const mismatch = await sharp({
    create: { width: 2, height: 2, channels: 3, background: "#ffffff" },
  })
    .jpeg()
    .toBuffer();
  await assert.rejects(normalizeImage("image/png", mismatch), /不一致/);
});
test("only typed image slots are collected; ordinary text is not interpreted as image bytes", () => {
  const value = "data:image/png;base64,AA==";
  assert.deepEqual(
    [
      ...collectImages({
        terms: value,
        products: [
          {
            image: value,
            extras: [
              { type: "image", value: "another" },
              { type: "text", value: "text-only" },
            ],
          },
        ],
      }),
    ],
    [value, "another"],
  );
});

test("10 MiB original boundary decodes while animated WebP is rejected", async () => {
  const jpeg = await sharp({
    create: { width: 3, height: 2, channels: 3, background: "#ffffff" },
  })
    .jpeg()
    .toBuffer();
  const boundary = Buffer.concat([
    jpeg,
    Buffer.alloc(10 * 1024 * 1024 - jpeg.length),
  ]);
  assert.equal(
    parseImage("data:image/jpeg;base64," + boundary.toString("base64")).bytes
      .length,
    10 * 1024 * 1024,
  );
  assert.equal(
    (await normalizeImage("image/jpeg", boundary)).original.size,
    10 * 1024 * 1024,
  );
  const python =
    process.env.QUOTE_PYTHON ||
    join(
      homedir(),
      ".cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3",
    );
  const animated = execFileSync(python, [
    "-c",
    "from PIL import Image; import io,sys; b=io.BytesIO(); Image.new('RGB',(2,2),'red').save(b,format='WEBP',save_all=True,append_images=[Image.new('RGB',(2,2),'blue')],duration=100,loop=0);sys.stdout.buffer.write(b.getvalue())",
  ]);
  await assert.rejects(normalizeImage("image/webp", animated), /多帧/);
});

test("EXIF mirror orientation transforms actual left/right pixels rather than only dimensions", async () => {
  const left = await sharp({
    create: { width: 80, height: 80, channels: 3, background: "#ff0000" },
  })
    .png()
    .toBuffer();
  const right = await sharp({
    create: { width: 80, height: 80, channels: 3, background: "#0000ff" },
  })
    .png()
    .toBuffer();
  const source = await sharp({
    create: { width: 160, height: 80, channels: 3, background: "#ffffff" },
  })
    .composite([
      { input: left, left: 0, top: 0 },
      { input: right, left: 80, top: 0 },
    ])
    .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
    .withMetadata({ orientation: 2 })
    .toBuffer();
  const normalized = await normalizeImage("image/jpeg", source);
  const decoded = await sharp(normalized.bytes)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const offset = (x: number, y: number) =>
    (y * decoded.info.width + x) * decoded.info.channels;
  const l = offset(10, 40),
    r = offset(150, 40);
  assert.ok(decoded.data[l + 2] > decoded.data[l]);
  assert.ok(decoded.data[r] > decoded.data[r + 2]);
  assert.equal(decoded.info.width, 160);
  assert.equal(decoded.info.height, 80);
});
