// 发布流水线纯函数测试：版本号规则、升版本、清单生成（保留其他平台键）、badging 解析、旧版本清理。
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildManifest, bumpVersion, cmpVersion, parseBadging, pruneList, versionCodeOf } from "./android/release-lib.mjs";

test("versionCode：1.3.0 = 1003000，与 set-version 规则一致", () => {
  assert.equal(versionCodeOf("1.3.0"), 1003000);
  assert.equal(versionCodeOf("1.10.3"), 1010003);
  assert.throws(() => versionCodeOf("1.3"));
  assert.throws(() => versionCodeOf("1.1000.0"));
});
test("bump", () => {
  assert.equal(bumpVersion("1.3.0", "patch"), "1.3.1");
  assert.equal(bumpVersion("1.3.9", "minor"), "1.4.0");
  assert.equal(bumpVersion("1.3.9", "major"), "2.0.0");
  assert.throws(() => bumpVersion("1.3.0", "huge"));
  assert.equal(cmpVersion("1.10.0", "1.9.9"), 1);
});
test("latest.json 结构，保留 ios / macos 键", () => {
  const m = buildManifest({ version: "1.4.0", sha256: "a".repeat(64), size: 9, notes: "x", releasedAt: "2026-12-10T00:00:00Z" });
  assert.deepEqual(Object.keys(m), ["android", "ios", "macos"]);
  assert.deepEqual(m.android, { version: "1.4.0", versionCode: 1004000, url: "releases/HGhubX-1.4.0.apk?v=aaaaaaaaaaaa", sha256: "a".repeat(64), size: 9, notes: "x", releasedAt: "2026-12-10T00:00:00Z", minVersionCode: 0 });
  assert.equal(m.ios, null);
  const m2 = buildManifest({ version: "1.4.1", sha256: "b".repeat(64), size: 9, notes: "", releasedAt: "t", existing: { android: { version: "1.4.0" }, macos: { version: "9" } } });
  assert.deepEqual(m2.macos, { version: "9" });
  assert.equal(m2.android.version, "1.4.1");
});
test("aapt badging 解析", () => {
  const t = "package: name='com.hghubx.app' versionCode='1003000' versionName='1.3.0' platformBuildVersionName='16'\nsdkVersion:'24'\ntargetSdkVersion:'36'\nnative-code: 'arm64-v8a'\n";
  assert.deepEqual(parseBadging(t), { name: "com.hghubx.app", versionCode: 1003000, versionName: "1.3.0", minSdk: 24, targetSdk: 36, debuggable: false, abis: ["arm64-v8a"] });
  assert.equal(parseBadging(t + "application-debuggable\n").debuggable, true);
  assert.throws(() => parseBadging("nothing"));
});
test("只保留最近 5 个版本，当前版本永远保留，别的文件不动", () => {
  const files = ["1.0.0", "1.1.0", "1.2.0", "1.3.0", "1.4.0", "1.5.0", "1.10.0"].map((v) => `HGhubX-${v}.apk`).concat(["latest.json", ".upload-x"]);
  assert.deepEqual(pruneList(files, "1.10.0", 5).sort(), ["HGhubX-1.0.0.apk", "HGhubX-1.1.0.apk"]);
  // 发布的是较老的版本号（回滚）：它也不能被清掉
  assert.ok(!pruneList(files, "1.0.0", 5).includes("HGhubX-1.0.0.apk"));
});
