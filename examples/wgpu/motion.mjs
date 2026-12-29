// Encode the actual VM readbacks. Neither the pointer nor the effect is drawn here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";

const width = 720;
const height = 360;
const output = new URL("./dist/", import.meta.url);
mkdirSync(output, { recursive: true });

function brightness(frame, x, y) {
  const i = (y * width + x) * 4;
  return frame[i] + frame[i + 1] + frame[i + 2];
}

function checkBorder(idle, hover, later) {
  // Sample the top edge away from the focused underline and rounded corners.
  const colors = new Set();
  let motion = 0;
  let glow = 0;
  for (let x = 190; x < 530; x++) {
    for (let y = 114; y < 120; y++) {
      const i = (y * width + x) * 4;
      const rgb = hover.subarray(i, i + 3);
      if (Math.max(...rgb) > 180) colors.add(hover.readUIntBE(i, 3));
      if (rgb.some((c, j) => Math.abs(c - later[i + j]) > 15)) motion++;
    }
    if (brightness(hover, x, 108) > brightness(idle, x, 108) + 24) glow++;
  }
  assert.ok(colors.size > 12, "hover has a bright multicolor border");
  assert.ok(motion > 100, "the border moves during hover");
  assert.ok(glow > 50, "hover brightens pixels outside the button");
}

function checkGlow(idle, left, right) {
  // Sample two pixels outside each logical edge, above the pointer tip.
  for (const [x, near, far] of [[144, left, right], [576, right, left]]) {
    let lit = 0;
    for (let y = 156; y < 180; y++) {
      const base = Math.max(brightness(idle, x, y), brightness(far, x, y));
      if (brightness(near, x, y) > base + 24) lit++;
    }
    assert.ok(lit >= 16, `halo follows the pointer to x=${x}`);
  }
}

function checkRipple(early, late, x, y, direction) {
  // At 8 and 20 ticks the 800 ms ring reaches ~23 and ~58 logical pixels.
  // Probe along the button above or below the label, clear of the pointer.
  const peak = (frame, distance) => {
    const center = 3 * (x + direction * distance);
    let value = 0;
    for (let i = center - 9; i <= center + 9; i++) {
      value = Math.max(value, brightness(frame, i, 3 * y));
    }
    return value;
  };
  assert.ok(peak(early, 23) > peak(late, 23) + 35, `first wavefront from x=${x}`);
  assert.ok(peak(late, 58) > peak(early, 58) + 35, `expanding wave from x=${x}`);
}

// Each crest must be brighter than the gaps on both sides in the same frame.
// The probes stay outside the label, underline and pointer.
function checkCrests(frame, y, centers) {
  const at = x => brightness(frame, x * 3 + 1, y * 3 + 1);
  for (const x of centers) {
    const crest = Math.max(at(x - 1), at(x), at(x + 1));
    const gap = Math.max(at(x - 10), at(x + 10));
    assert.ok(crest > gap + 35, `missing simultaneous wavefront near (${x}, ${y})`);
  }
}

function checkWater([early, late, still, crest, trough, together, opposed]) {
  const at = (frame, x) => brightness(frame, x * 3 + 1, 60 * 3 + 1);
  // Both points are 8 px from the click. Only the return paths differ
  // (15 and 31 px), so the brighter point must switch as the echo travels.
  assert.ok(at(early, 53) > at(early, 69) + 35, "reflection returns from the left edge");
  assert.ok(at(late, 69) > at(late, 53) + 35, "reflection travels back across the face");

  // Sources 10 px either side of the detector. A 76 ms delay is half a cycle.
  const signal = frame => at(frame, 70) - at(still, 70);
  assert.ok(signal(crest) > 80 && signal(trough) < -15, "crest and trough have opposite signs");
  assert.ok(signal(together) > signal(crest) + 25, "matching crests reinforce");
  assert.ok(Math.abs(signal(opposed)) < signal(crest) * 0.65, "a trough cancels a crest");
}

function checkRefraction([still, active, settled]) {
  let newInk = 0;
  let oldInk = 0;
  let shifted = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (x < 50 * 3 || x >= 190 * 3 || y < 50 * 3 || y >= 94 * 3) {
        assert.equal(still.readUInt32LE(i), active.readUInt32LE(i), "refraction stays inside the button");
      } else if (y >= 63 * 3 && y < 79 * 3) {
        // Only the white glyphs have a high blue channel.
        if (still[i + 2] < 130 && active[i + 2] > 220) newInk++;
        if (still[i + 2] > 220 && active[i + 2] < 130) oldInk++;
      } else {
        // Neutral highlights and shadows cannot flip a red stripe to green.
        const before = still[i] - still[i + 1];
        const after = active[i] - active[i + 1];
        if (before * after < -2000) shifted++;
      }
    }
  }
  assert.ok(newInk > 30 && oldInk > 30, "white strokes move into and out of their resting pixels");
  assert.ok(shifted > 30, "stripe boundaries bend away from the label");
  assert.ok(settled.equals(still), "the undistorted face and text return when the wave expires");
}

async function* frames() {
  const waterProbes = [];
  const refractionProbes = [];
  let idle, left, hover, early;
  let index = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = Buffer.from(line, "base64url");
    assert.equal(frame.length, width * height * 4, `RGBA frame ${index}`);
    if (waterProbes.length < 7) {
      waterProbes.push(frame);
      if (waterProbes.length === 7) checkWater(waterProbes);
      continue;
    }
    if (refractionProbes.length < 3) {
      refractionProbes.push(frame);
      if (refractionProbes.length === 3) checkRefraction(refractionProbes);
      continue;
    }
    if (index === 0) idle = frame;
    if (index === 10 || index === 383) assert.ok(frame.equals(idle), `idle frame ${index}`);
    if (index === 48) left = frame;
    if (index === 158) hover = frame;
    if (index === 244) checkBorder(idle, hover, frame);
    if (index === 262) checkGlow(idle, left, frame);
    if (index === 176 || index === 296) early = frame;
    if (index === 188) checkRipple(early, frame, 85, 47, 1);
    // At frame 190 the three clicks at (85, 47) are 6, 14 and 22 ticks old.
    if (index === 190) checkCrests(frame, 47, [102, 125, 148]);
    if (index === 308) checkRipple(early, frame, 155, 71, -1);
    if (index === 316) {
      checkCrests(frame, 47, [137]); // From (85, 47), past the next click.
      checkCrests(frame, 71, [131]); // From (114, 71).
    }
    index++;
    yield frame;
  }
  assert.equal(index, 384, "eight seconds at 48 fps");
}

const encoder = spawn("ffmpeg", [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`,
  "-framerate", "48", "-i", "pipe:0",
  "-filter_complex", "[0:v]split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer:bayer_scale=3[gif]",
  "-map", "0:v", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "15", "-movflags", "+faststart", "glow.mp4",
  "-map", "[gif]", "-loop", "0", "glow.gif",
  "-map", "0:v", "-frames:v", "1", "-update", "1", "glow-idle.png",
  "-map", "0:v", "-vf", "select=eq(n\\,158)", "-frames:v", "1", "-update", "1", "glow-hover.png",
  "-map", "0:v", "-vf", "select=eq(n\\,72)", "-frames:v", "1", "-update", "1", "ripple.png",
  "-map", "0:v", "-vf", "select=eq(n\\,190)", "-frames:v", "1", "-update", "1", "overlap.png",
  "-map", "0:v", "-vf", "select=eq(n\\,316)", "-frames:v", "1", "-update", "1", "interference.png",
], { cwd: output, stdio: ["pipe", "ignore", "inherit"] });

const [[code]] = await Promise.all([once(encoder, "close"), pipeline(frames(), encoder.stdin)]);
assert.equal(code, 0, "ffmpeg failed");
console.log(output.pathname + "glow.gif");
console.log(output.pathname + "glow.mp4");
