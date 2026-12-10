#!/usr/bin/env node
/**
 * 给生成的 Android 工程打补丁（gen/ 不入库，每次 tauri android init 都会重新生成，所以要在构建前补一遍）：
 *   · 主 Activity 加 windowSoftInputMode=adjustResize（API 30 以下靠它让窗口随软键盘缩小）；
 *   · MainActivity.kt 换成 scripts/android/templates 里的版本：API 30+ 在 edge-to-edge 下监听键盘高度、
 *     把内容抬起来——输入框下面的按钮（连接 / 创建…）不会被键盘盖住。
 * 幂等：已经补过就什么都不做。tauri.conf.json 的 beforeBuildCommand 会自动调用。
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = join(root, "src-tauri", "gen", "android", "app", "src", "main", "AndroidManifest.xml");
if (!existsSync(manifest)) {
  console.log("[manifest] 跳过：gen/android 还没生成（先跑 tauri android init）");
  process.exit(0);
}
let xml = readFileSync(manifest, "utf8");
if (/android:windowSoftInputMode=/.test(xml)) {
  console.log("[manifest] windowSoftInputMode 已设置");
} else {
  const patched = xml.replace(/<activity\b/, '<activity\n            android:windowSoftInputMode="adjustResize"');
  if (patched === xml) { console.error("[manifest] 没找到 <activity>，未打补丁"); process.exit(1); }
  writeFileSync(manifest, patched);
  console.log("[manifest] 已给主 Activity 加 windowSoftInputMode=adjustResize");
}
// MainActivity.kt：用仓库里的模板覆盖（内容一样就不动）
const tpl = join(root, "scripts", "android", "templates", "MainActivity.kt");
const act = join(root, "src-tauri", "gen", "android", "app", "src", "main", "java", "com", "hghubx", "app", "MainActivity.kt");
if (existsSync(tpl) && existsSync(dirname(act))) {
  if (!existsSync(act) || readFileSync(act, "utf8") !== readFileSync(tpl, "utf8")) {
    copyFileSync(tpl, act);
    console.log("[manifest] 已更新 MainActivity.kt（键盘抬起内容）");
  } else console.log("[manifest] MainActivity.kt 已是最新");
}
