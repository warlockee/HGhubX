// 更新对话框夹具测试（浏览器 + Tauri IPC mock）：有新版本 / 下载中（进度、取消）/ 失败重试 / 校验失败 /
// 需要授权 → 回到应用自动继续安装 / 以后再说 24 小时 / 强制更新不可跳过 / 已是最新。
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.BROWSER_EXECUTABLE || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);
let vite, browser;
const pageErrors = [];
const rel = (o = {}) => ({ android: { version: "1.4.0", versionCode: 1004000, url: "releases/HGhubX-1.4.0.apk", sha256: "a".repeat(64), size: 23_068_672, notes: "· 修复播放卡顿\n· 新增应用内更新", releasedAt: "2026-12-10T00:00:00Z", minVersionCode: 0, ...o }, ios: null, macos: null });
try {
  vite = await createServer({ root, server: { host: "127.0.0.1", port: 20000 + Math.floor(Math.random() * 20000), strictPort: false }, logLevel: "error", optimizeDeps: { entries: ["tests/update-dialog.html"] } });
  await vite.listen();
  const origin = vite.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, executablePath: chrome });
  const ctx = await browser.newContext({ viewport: { width: 400, height: 760 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  const url = origin + "tests/update-dialog.html";
  const dlg = page.getByTestId("update-dialog");
  const phase = () => dlg.getAttribute("data-phase");
  const waitPhase = (p) => page.waitForFunction((x) => document.querySelector('[data-testid="update-dialog"]')?.getAttribute("data-phase") === x, p, { timeout: 5000 });
  const setMock = (patch) => page.evaluate((p) => Object.assign(window.__mock, p), patch);
  const calls = (cmd) => page.evaluate((c) => window.__mock.calls.filter((x) => x.cmd === c), cmd);
  const check = (manual, now) => page.evaluate(([m, n]) => window.__flow.checkForUpdate(m, n ?? undefined), [manual, now ?? null]);
  const fresh = async (patch) => { await page.goto(url); await page.evaluate(() => { window.__flow.resetUpdateState(); }); await setMock(patch); };

  /* 1. 有新版本：版本、大小、日期、说明、两个按钮 */
  await page.goto(url);
  await setMock({ manifest: rel() });
  assert.equal((await check(true)).result, "available");
  await dlg.waitFor();
  const text = await dlg.innerText();
  for (const s of ["发现新版本", "v1.3.0", "v1.4.0", "22.0 MB", "2026-12-10", "修复播放卡顿", "以后再说", "立即更新"]) assert.ok(text.includes(s), `对话框应包含「${s}」：${text}`);

  /* 2. 下载中：进度条随进度更新；取消回到说明页 */
  await page.getByRole("button", { name: "立即更新" }).click();
  await waitPhase("downloading");
  await setMock({ progress: { received: 11_534_336, total: 23_068_672 } });
  await page.getByTestId("update-pct").getByText("50%").waitFor();
  assert.ok((await dlg.innerText()).includes("11.0 MB / 22.0 MB"));
  const dl = (await calls("update_download"))[0].args;
  assert.deepEqual(dl, { url: "releases/HGhubX-1.4.0.apk", sha256: "a".repeat(64), size: 23_068_672, versionCode: 1004000 });
  await page.getByRole("button", { name: "取消下载" }).click();
  await waitPhase("available");

  /* 3. 网络中断：人话 + 重试；重试后成功，已授权 → 直接调系统安装器 */
  await setMock({ downloadMode: "fail", downloadError: "update:network" });
  await page.getByRole("button", { name: "立即更新" }).click();
  await waitPhase("error");
  assert.ok((await dlg.innerText()).includes("网络不通或太慢"), "失败给人话");
  assert.ok(!/error|failed|tunnel/i.test(await dlg.innerText()), "不露出英文");
  await setMock({ downloadMode: "ok", installStatus: "started" });
  await page.getByRole("button", { name: "重试" }).click();
  await waitPhase("installing");
  assert.ok((await dlg.innerText()).includes("点「安装」"));
  assert.deepEqual((await calls("update_install")).at(-1).args, { path: "/cache/updates/HGhubX-1004000.apk" });
  // 安装界面被取消：可以重新打开
  await page.getByRole("button", { name: "重新打开" }).click();
  await page.waitForFunction(() => window.__mock.calls.filter((c) => c.cmd === "update_install").length >= 2);

  /* 4. 校验失败 */
  await fresh({ manifest: rel(), downloadMode: "fail", downloadError: "update:verify" });
  await check(true); await dlg.waitFor();
  await page.getByRole("button", { name: "立即更新" }).click();
  await waitPhase("error");
  assert.ok((await dlg.innerText()).includes("没有通过校验"));

  /* 5. 没开「安装未知应用」：解释 → 去开启 → 回到应用自动继续 */
  await fresh({ manifest: rel(), downloadMode: "ok", installStatus: "need_permission", canInstall: false });
  await check(true); await dlg.waitFor();
  await page.getByRole("button", { name: "立即更新" }).click();
  await waitPhase("permission");
  const ptext = await dlg.innerText();
  assert.ok(ptext.includes("安装未知应用") && ptext.includes("返回这里，会自动继续安装"), "用人话说明为什么");
  await page.getByRole("button", { name: "去开启" }).click();
  assert.equal((await calls("update_open_install_settings")).length, 1);
  await setMock({ canInstall: true, installStatus: "started" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));   // 从系统设置回到应用
  await waitPhase("installing");
  const installs = await calls("update_install");
  assert.equal(installs.length, 2, "授权后自动再次安装");

  /* 6. 以后再说：24 小时内不再弹；6 小时内自动检查被跳过；更新的版本照常 */
  await page.goto(url); await page.evaluate(() => { localStorage.clear(); window.__flow.resetUpdateState(); });
  await setMock({ manifest: rel() });
  const t0 = Date.now();
  assert.equal((await check(false, t0)).result, "available");
  await dlg.waitFor();
  await page.getByRole("button", { name: "以后再说" }).click();
  await dlg.waitFor({ state: "detached" });
  assert.equal((await check(false, t0 + 60_000)).result, "skipped", "6 小时内不重复检查");
  assert.equal((await check(false, t0 + 7 * 3600_000)).result, "snoozed", "超过 6 小时检查了，但同一版本 24 小时内不弹");
  await page.waitForTimeout(50);
  assert.equal(await dlg.count(), 0);
  assert.equal((await check(true, t0 + 7 * 3600_000)).result, "available", "手动检查不受冷却限制");
  await page.getByRole("button", { name: "以后再说" }).click(); await dlg.waitFor({ state: "detached" });
  assert.equal((await check(false, t0 + 25 * 3600_000)).result, "available", "24 小时后再弹");
  await dlg.waitFor();
  await setMock({ manifest: rel({ version: "1.4.1", versionCode: 1004001 }) });
  await page.getByRole("button", { name: "以后再说" }).click(); await dlg.waitFor({ state: "detached" });
  assert.equal((await check(false, t0 + 32 * 3600_000)).result, "available", "更新的版本不受上一个「以后再说」影响");
  await dlg.waitFor();

  /* 7. 强制更新：没有「以后再说」，点遮罩 / 按 Esc 关不掉 */
  await fresh({ manifest: rel({ minVersionCode: 1004000 }) });
  await page.evaluate(() => localStorage.clear());
  await check(true); await dlg.waitFor();
  const ftext = await dlg.innerText();
  assert.ok(ftext.includes("需要更新才能继续使用"));
  assert.equal(await page.getByRole("button", { name: "以后再说" }).count(), 0);
  await page.mouse.click(5, 5); await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert.equal(await phase(), "available", "强制更新关不掉");

  /* 8. 已是最新 / 网络失败 / 坏清单 */
  await fresh({ manifest: rel({ version: "1.3.0", versionCode: 1003000 }) });
  assert.equal((await check(true)).result, "latest");
  await fresh({ manifest: null, fetchError: "update:network" });
  const e1 = await check(true);
  assert.equal(e1.result, "error"); assert.ok(e1.message.includes("网络"));
  await fresh({ manifest: { android: { version: "9.9.9" } } });
  const e2 = await check(true);
  assert.equal(e2.result, "error"); assert.ok(!/[a-z]{4}/i.test(e2.message.replace(/HGhubX/g, "")), "坏清单也是人话：" + e2.message);
  assert.equal((await check(false, Date.now() + 99 * 3600_000)).result, "skipped", "自动检查遇到坏清单不打扰用户");

  assert.deepEqual(pageErrors, [], `页面不应抛错：${pageErrors.join(" | ")}`);
  console.log("update-ui: all checks passed");
} finally {
  await browser?.close();
  await vite?.close();
}
