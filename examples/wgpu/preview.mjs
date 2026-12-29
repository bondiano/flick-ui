// The VM emits one RGBA8 texture per line. Check the rendered UI before saving it.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const width = 960;
const height = 600;
const frames = readFileSync(0, "utf8").trim().split("\n");
const output = new URL("./dist/", import.meta.url);

function chunk(type, data) {
  const block = Buffer.alloc(data.length + 12);
  block.writeUInt32BE(data.length);
  block.write(type, 4);
  data.copy(block, 8);
  block.writeUInt32BE(crc32(block.subarray(4, -4)), block.length - 4);
  return block;
}

function png(rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8); // 8-bit RGBA
  const stride = width * 4;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    // Each PNG scanline starts with a zero filter byte.
    rgba.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const names = ["day", "dusk", "night", "waves", "waves-plus", "counter"];
assert.equal(frames.length, names.length);
mkdirSync(output, { recursive: true });

function checkBay(pixel, i) {
  assert.equal(pixel(7, 1), [0x459adbff, 0x5d539aff, 0x111638ff][i], names[i] + " sky");
  for (const [j, accent] of [0xffdb79ff, 0xffa686ff, 0xa2befbff].entries()) {
    assert.equal(pixel(55 + j * 300, 541), i === j ? accent : 0x363552ff, names[i] + " button " + j);
  }
}

function checkWaves(pixel, i) {
  // At this local UV the yellow wave peaks at frequency 3. At 4 the purple band is visible.
  const color = pixel(301, 271);
  const red = color >>> 24;
  const blue = (color >>> 8) & 255;
  assert.ok(i === 3 ? red > 245 && blue < 155 : red < 175 && blue > 215, names[i]);
  assert.equal(pixel(37, 103), 0x1a183dff, "surface starts after padding and heading");
  assert.equal(pixel(37, 101), 0x19192eff, "top margin");
  assert.equal(pixel(i === 3 ? 481 : 796, 544), 0xfff6e5ff, "focus follows the clicked button");
}

for (const [i, name] of names.entries()) {
  const rgba = Buffer.from(frames[i], "base64url");
  assert.equal(rgba.length, width * height * 4);
  const pixel = (x, y) => rgba.readUInt32BE((y * width + x) * 4);
  if (i < 3) checkBay(pixel, i);
  else if (i < 5) checkWaves(pixel, i);
  else {
    assert.equal(pixel(410, 334), 0xfff6e5ff, "counter shows 1 after clicking +");
    assert.equal(pixel(761, 529), 0xfff6e5ff, "counter focus");
  }
  const file = new URL(name + ".png", output);
  writeFileSync(file, png(rgba));
  console.log(file.pathname);
}
