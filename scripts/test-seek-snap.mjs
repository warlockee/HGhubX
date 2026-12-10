// 转码片跳转落点：没缓冲的地方对齐到分片开头，已缓冲的照旧精确（纯逻辑，Node 直接 import .ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { fragmentStart, isBuffered } from "../src/player/seekSnap.ts";

const ranges = (...r) => ({ buffered: { length: r.length, start: (i) => r[i][0], end: (i) => r[i][1] } });
const hls = (n = 100, d = 6) => ({ currentLevel: 0, loadLevel: 0, levels: [{ details: { fragments: Array.from({ length: n }, (_, i) => ({ start: i * d, duration: i === n - 1 ? 2.5 : d })) } }] });

test("落在已缓冲范围里才算缓冲；快到缓冲尾巴（<0.3 秒）不算", () => {
  const v = ranges([100, 160]);
  assert.equal(isBuffered(v, 120), true);
  assert.equal(isBuffered(v, 99), false);
  assert.equal(isBuffered(v, 159.9), false);
  assert.equal(isBuffered(ranges(), 5), false);
});

test("对齐到目标所在分片的开头（稍微往后 0.05 秒）", () => {
  assert.equal(fragmentStart(hls(), 2702), null, "超出播放列表 → 取不到");
  assert.ok(Math.abs(fragmentStart(hls(), 302) - 300.05) < 1e-9);
  assert.ok(Math.abs(fragmentStart(hls(), 305.99) - 300.05) < 1e-9);
  assert.ok(Math.abs(fragmentStart(hls(), 306) - 306.05) < 1e-9);
  assert.ok(Math.abs(fragmentStart(hls(), 0) - 0.05) < 1e-9);
});

test("还没拿到播放列表细节时不对齐", () => {
  assert.equal(fragmentStart({ currentLevel: -1, loadLevel: 0, levels: [{ details: null }] }, 10), null);
  assert.equal(fragmentStart({ currentLevel: -1, loadLevel: -1, levels: [] }, 10), null);
});
