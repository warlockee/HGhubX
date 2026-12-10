// 应用内更新的纯逻辑测试：版本比较、清单解析（缺字段/坏数据）、24 小时冷却、6 小时检查间隔、SHA/大小校验、错误翻译。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHECK_INTERVAL_MS, SNOOZE_MS, emptyMemo, formatSize, friendlyUpdateError, isCancelled, isSnoozed, loadMemo, onLaunch,
  parseRelease, saveMemo, shouldAutoCheck, snooze, verdictFor, verifyDownload, versionCodeOf,
} from "../src/update.ts";

const sha = "a".repeat(64);
const good = { version: "1.4.0", versionCode: 1004000, url: "releases/HGhubX-1.4.0.apk", sha256: sha, size: 1234567, notes: "修了点东西", releasedAt: "2026-12-10T00:00:00Z", minVersionCode: 0 };
const manifest = (o = {}) => ({ android: { ...good, ...o }, ios: null, macos: null });

test("versionCode 规则与 1.3.0 = 1003000 一致", () => {
  assert.equal(versionCodeOf("1.3.0"), 1003000);
  assert.equal(versionCodeOf("1.10.3"), 1010003);
  assert.equal(versionCodeOf("2.0.0"), 2000000);
  assert.equal(versionCodeOf("abc"), null);
  assert.equal(versionCodeOf("1.1000.0"), null);
});

test("清单解析：正常、缺字段、坏数据", () => {
  const ok = parseRelease(manifest());
  assert.ok(ok.ok && ok.release.version === "1.4.0" && ok.release.minVersionCode === 0);
  // minVersionCode / notes / releasedAt 可缺省
  const lean = { ...good }; delete lean.minVersionCode; delete lean.notes; delete lean.releasedAt;
  const r = parseRelease({ android: lean });
  assert.ok(r.ok && r.release.minVersionCode === 0 && r.release.notes === "");
  // 哈希大写会被规范成小写
  assert.ok(parseRelease(manifest({ sha256: "A".repeat(64) })).release.sha256 === sha);
  for (const [name, bad] of [
    ["非对象", null], ["字符串", "x"], ["没有 android", { ios: null }], ["android 不是对象", { android: 3 }],
  ]) assert.equal(parseRelease(bad).ok, false, name);
  for (const patch of [
    { version: "1.4" }, { version: 5 }, { versionCode: "1004000" }, { versionCode: 0 }, { versionCode: 1004001 },
    { url: "" }, { url: undefined }, { sha256: "abc" }, { sha256: "g".repeat(64) }, { sha256: undefined },
    { size: 0 }, { size: -1 }, { size: "12" }, { size: 1.5 }, { minVersionCode: -1 }, { minVersionCode: "0" },
  ]) assert.equal(parseRelease(manifest(patch)).ok, false, JSON.stringify(patch));
  assert.equal(parseRelease(manifest(), "ios").ok, false);
});

test("版本比较：没有更新 / 可选 / 强制", () => {
  const rel = parseRelease(manifest()).release;
  assert.equal(verdictFor(rel, 1004000), "none");
  assert.equal(verdictFor(rel, 1005000), "none");
  assert.equal(verdictFor(rel, 1003000), "optional");
  const forced = parseRelease(manifest({ minVersionCode: 1004000 })).release;
  assert.equal(verdictFor(forced, 1003000), "forced");
  assert.equal(verdictFor(forced, 1004000), "none");
  // minVersionCode 不高于当前：不强制
  assert.equal(verdictFor(parseRelease(manifest({ minVersionCode: 1003000 })).release, 1003000), "optional");
});

test("自动检查至多每 6 小时一次", () => {
  const t0 = 1_800_000_000_000;
  assert.equal(shouldAutoCheck(emptyMemo(), t0), true);
  const m = { ...emptyMemo(), lastCheckAt: t0 };
  assert.equal(shouldAutoCheck(m, t0 + 1000), false);
  assert.equal(shouldAutoCheck(m, t0 + CHECK_INTERVAL_MS - 1), false);
  assert.equal(shouldAutoCheck(m, t0 + CHECK_INTERVAL_MS), true);
  assert.equal(shouldAutoCheck(m, t0 - 5000), true, "时钟被往回拨：不卡住");
});

test("以后再说：同一版本 24 小时内不再弹，更新的版本照常弹", () => {
  const t0 = 1_800_000_000_000;
  const m = snooze(emptyMemo(), 1004000, t0);
  assert.equal(isSnoozed(m, 1004000, t0 + 1000), true);
  assert.equal(isSnoozed(m, 1004000, t0 + SNOOZE_MS - 1), true);
  assert.equal(isSnoozed(m, 1004000, t0 + SNOOZE_MS), false);
  assert.equal(isSnoozed(m, 1004001, t0 + 1000), false, "更新的版本不受影响");
  assert.equal(isSnoozed(m, 1004000, t0 - 1), false, "时钟被往回拨：不会永远不弹");
});

test("升级后第一次启动清掉旧的「以后再说」", () => {
  const t0 = 1_800_000_000_000;
  let m = onLaunch(emptyMemo(), 1003000);
  m = snooze(m, 1004000, t0);
  assert.equal(onLaunch(m, 1003000), m, "版本没变：原样");
  const after = onLaunch(m, 1004000);
  assert.equal(after.snoozedCode, 0);
  assert.equal(isSnoozed(after, 1004000, t0 + 1), false);
  assert.equal(after.runCode, 1004000);
});

test("冷却状态落盘：坏数据 / 存不了都不抛错", () => {
  const mem = new Map();
  const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) };
  assert.deepEqual(loadMemo(store), emptyMemo());
  const m = { lastCheckAt: 5, snoozedCode: 6, snoozedUntil: 7, runCode: 8 };
  saveMemo(store, m);
  assert.deepEqual(loadMemo(store), m);
  mem.set("hg-update-memo", "{坏的");
  assert.deepEqual(loadMemo(store), emptyMemo());
  mem.set("hg-update-memo", JSON.stringify({ lastCheckAt: "x", snoozedCode: null }));
  assert.deepEqual(loadMemo(store), emptyMemo());
  const throwing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.deepEqual(loadMemo(throwing), emptyMemo());
  saveMemo(throwing, m);
  assert.deepEqual(loadMemo(null), emptyMemo());
});

test("下载校验：大小和 SHA-256 都要对（大小写不敏感）", () => {
  const exp = { sha256: sha, size: 100 };
  assert.deepEqual(verifyDownload(exp, { sha256: sha.toUpperCase(), size: 100 }), { ok: true });
  assert.deepEqual(verifyDownload(exp, { sha256: sha, size: 99 }), { ok: false, reason: "size" });
  assert.deepEqual(verifyDownload(exp, { sha256: "b".repeat(64), size: 100 }), { ok: false, reason: "sha256" });
});

test("错误翻译成人话，不露出英文", () => {
  assert.match(friendlyUpdateError("update:network"), /网络/);
  assert.match(friendlyUpdateError("update:verify"), /校验/);
  assert.match(friendlyUpdateError("update:disk"), /空间/);
  assert.match(friendlyUpdateError(new Error("update:server")), /服务器/);
  assert.match(friendlyUpdateError("error sending request for url (https://x)"), /^更新没有成功/);
  assert.doesNotMatch(friendlyUpdateError("tunnel error: failed"), /tunnel/);
  assert.equal(isCancelled("update:cancelled"), true);
  assert.equal(isCancelled("update:network"), false);
});

test("文件大小显示", () => {
  assert.equal(formatSize(0), "");
  assert.equal(formatSize(2048), "2 KB");
  assert.equal(formatSize(23_068_672), "22.0 MB");
  assert.equal(formatSize(200 * 1048576), "200 MB");
});
