// 播放源的纯逻辑：服务器给的总时长 vs <video> 自己报的时长。Node 24 直接 import .ts。
import assert from "node:assert/strict";
import { test } from "node:test";
import { effectiveDuration, toPlaybackSource } from "../src/player/session.ts";

test("直连 mp4：元素报得准，以元素为准", () => {
  assert.equal(effectiveDuration(3756.2, 3756), 3756.2);
  assert.equal(effectiveDuration(60, 0), 60);
});
test("边转边播的 HLS：元素报无穷 / 0 / 只有已转好的一段，以服务器总长为准", () => {
  assert.equal(effectiveDuration(Infinity, 2871), 2871);
  assert.equal(effectiveDuration(NaN, 2871), 2871);
  assert.equal(effectiveDuration(0, 2871), 2871);
  assert.equal(effectiveDuration(912, 2871), 2871, "只转好了前 912 秒");
});
test("没有服务器时长时不乱补", () => {
  assert.equal(effectiveDuration(Infinity, 0), 0);
  assert.equal(effectiveDuration(0, 0), 0);
  assert.equal(effectiveDuration(120, NaN), 120);
});
test("播放信息里的 duration 进入播放源", () => {
  assert.equal(toPlaybackSource({ id: 1, ep_num: 1, duration: 2871, title: "t", video_url: "http://x/a.m3u8" }).duration, 2871);
  assert.equal(toPlaybackSource({ id: 1, ep_num: 1, duration: 0, title: "t", video_url: "http://x/a.mp4" }).duration, 0);
  assert.equal(toPlaybackSource({ id: 1, ep_num: 1, title: "t", video_url: "http://x/a.mp4" }).duration, 0);
});
