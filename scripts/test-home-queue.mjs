// 首页主播放器 + 片库抽屉 + 播放队列：边看边逛、加入 / 下一个 / 移除 / 清空 / 立即播放、播完自动接队列。
// 本地浏览器 fixture，Tauri IPC 被 mock；需要 ffmpeg 生成测试视频、本机有 Chrome（或 BROWSER_EXECUTABLE）。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.BROWSER_EXECUTABLE || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);
const tmp = await mkdtemp(join(tmpdir(), "hghubx-feed-"));
const clip = join(tmp, "clip.mp4");
// 60 秒、每秒一个关键帧，seek 精确
execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=60:size=640x360:rate=25", "-f", "lavfi", "-i", "sine=duration=60",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "25", "-c:a", "aac", "-movflags", "+faststart", clip]);
const media = await readFile(clip);

let vite, browser;
const pageErrors = [];
try {
  // 预先声明入口：否则 Vite 首次运行会在测试中途发现新依赖、重载页面，导致偶发失败
  vite = await createServer({ root, server: { host: "127.0.0.1", port: 0 }, logLevel: "error", optimizeDeps: { entries: ["tests/home-queue.html"] } });
  await vite.listen();
  const origin = vite.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, executablePath: chrome });
  // Windows UA：媒体基址是 http://hg.localhost，可被 page.route 接管（macOS UA 用的 hg:// 自定义协议浏览器接管不了）
  const ctx = await browser.newContext({
    viewport: { width: 1200, height: 780 },
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(origin).origin) return route.continue();
    if (url.hostname === "hg.localhost" && url.pathname === "/seg") {
      const m = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || "");
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(Number(m[2]), media.length - 1) : media.length - 1;
      return route.fulfill({
        status: m ? 206 : 200, body: media.subarray(start, end + 1),
        headers: { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*",
          ...(m ? { "Content-Range": `bytes ${start}-${end}/${media.length}` } : {}) },
      });
    }
    return route.abort();
  });

  await page.goto(`${origin}tests/home-queue.html`);
  await page.waitForFunction(() => { const v = document.querySelector("video"); return v && v.readyState >= 2 && v.duration > 50; }, null, { timeout: 20000 });
  const drawer = page.locator('aside[aria-label="片库与队列"]');
  await drawer.waitFor();
  const settle = (ms = 400) => page.waitForTimeout(ms);
  const rows = () => drawer.locator("button[title='立即播放']");
  const titles = async () => (await drawer.locator("div.clamp-2").allInnerTexts()).map((t) => t.replace(/正在播放$/, "").trim()); // 当前在播的那部会带「正在播放」小标记
  const curTitle = () => page.evaluate(() => (window).__plays.slice(-1)[0]);
  const queueTab = () => drawer.getByRole("button", { name: /^队列/ });

  // 00) 刚打开：停在第一帧，等用户点播放（不自动播）
  const isPaused = () => page.evaluate(() => document.querySelector("video").paused);
  await page.waitForTimeout(1200);
  assert.equal(await isPaused(), true, "启动时不自动播放");
  assert.equal(await page.evaluate(() => document.querySelector("video").currentTime < 0.3), true);
  await page.getByRole("button", { name: "播放", exact: true }).first().click({ timeout: 5000 });
  await page.waitForFunction(() => !document.querySelector("video").paused, null, { timeout: 5000 });
  await page.getByRole("button", { name: "暂停", exact: true }).first().waitFor({ timeout: 4000 }); // 点播放后变成暂停按钮
  await page.getByRole("button", { name: "暂停", exact: true }).first().click();
  await page.waitForFunction(() => document.querySelector("video").paused, null, { timeout: 5000 });

  // 0) 刚打开、鼠标没动过：播放 / 暂停按钮要一直在（以前 2.8 秒后会自己藏起来）
  await page.waitForTimeout(3600);
  const ctlOpacity = () => page.evaluate(() => Number(getComputedStyle(document.querySelector(".desktop-controls")).opacity));
  assert.ok(await ctlOpacity() > 0.95, "落地页的控制条不应隐藏");
  assert.ok(await page.getByRole("button", { name: /^(播放|暂停)$/ }).first().isVisible());
  // 鼠标在抽屉里晃动也会唤醒；静止后才会隐藏
  await page.mouse.move(1000, 300); await page.mouse.move(1010, 320);
  assert.ok(await ctlOpacity() > 0.95);
  await page.waitForTimeout(3300);
  assert.ok(await ctlOpacity() < 0.05, "鼠标静止 2.8 秒后隐藏");
  await page.mouse.move(1000, 340);
  await page.waitForTimeout(300);
  assert.ok(await ctlOpacity() > 0.95, "在抽屉上动鼠标会重新唤醒");

  // 1) 一打开：播放器在播，抽屉展开显示片库
  assert.equal(await rows().count(), 6, "片库默认显示全部 6 部");
  // 分类筛选
  await drawer.getByRole("tab", { name: "类甲" }).click(); await settle();
  assert.deepEqual((await titles()).sort(), ["Film 201", "Film 202"]);
  await drawer.getByRole("tab", { name: "全部" }).click(); await settle();
  // 搜索
  await drawer.getByPlaceholder("搜索片名").fill("204");
  await page.waitForFunction(() => document.querySelectorAll("aside div.clamp-2").length === 1, null, { timeout: 6000 })
    .catch(async (e) => { throw new Error(`搜索结果没出现：${(await drawer.innerText()).replace(/\n/g, " | ")}\n${e.message}`); });
  assert.deepEqual(await titles(), ["Film 204"]);
  // 总时长以服务器给的为准：边转边播的 HLS 元素自己报不出全长。这部服务器说 90 秒，视频文件其实只有 60 秒
  await drawer.locator("div.group", { hasText: "Film 204" }).locator("button[title='立即播放']").click();
  await page.waitForFunction(() => /\d\d:\d\d\s*\/\s*01:30/.test(document.body.innerText), null, { timeout: 10000 })
    .catch(() => { throw new Error("总时长应显示服务器给的 01:30，而不是元素的 01:00"); });
  await drawer.getByPlaceholder("搜索片名").fill(""); await settle(300);
  await drawer.getByRole("tab", { name: "全部" }).click(); await settle();
  await drawer.getByPlaceholder("搜索片名").fill("204");
  await page.waitForFunction(() => document.querySelectorAll("aside div.clamp-2").length === 1, null, { timeout: 6000 });
  await drawer.getByPlaceholder("搜索片名").fill(""); await settle();

  // 首页第一页是随机顺序，当前在播哪部不固定：挑四部“不是当前这部”的来测（当前这部本来就不会进队列）
  // 当前在播的是屏幕上那一段（__plays 里还有预取的邻居，不能用它判断）
  const nowId = await page.evaluate(() => {
    const sec = [...document.querySelectorAll(".snap-y section")].find((x) => { const r = x.getBoundingClientRect(); return r.top > -5 && r.top < 300; });
    return Number(/Film (\d+)/.exec(sec?.textContent || "")?.[1]);
  });
  assert.ok(nowId >= 201 && nowId <= 206, `找不到当前视频：${nowId}`);
  const [A, B, C, D] = [201, 202, 203, 204, 205, 206].filter((n) => n !== nowId);

  // 2) 加入队列：Film 203 到队尾，Film 205 设为下一个
  const addEnd = (n) => drawer.locator("div.group", { hasText: `Film ${n}` }).getByRole("button", { name: "加入队列" });
  const addNext = (n) => drawer.locator("div.group", { hasText: `Film ${n}` }).getByRole("button", { name: "下一个播放" });
  await addEnd(A).click(); await addNext(B).click(); await settle(200);
  assert.match(await queueTab().innerText(), /队列 · 2/);
  // 当前在播的那部带「正在播放」；它的「＋」不会入队（否则一轮到就被消掉，像是点了没反应）
  const nowRow = drawer.locator("div.group", { hasText: `Film ${nowId}` });
  assert.ok(await nowRow.getByText("正在播放").isVisible(), "当前在播的片带「正在播放」标记");
  await nowRow.getByRole("button", { name: "加入队列" }).click(); await settle(150);
  assert.match(await queueTab().innerText(), /队列 · 2/, "当前这部点「＋」不入队");
  // 「＋」是开关：已在队列的再点一次就拿掉，按钮名也跟着变
  await drawer.locator("div.group", { hasText: `Film ${A}` }).getByRole("button", { name: "从队列移除" }).click(); await settle(150);
  assert.match(await queueTab().innerText(), /队列 · 1/, "再点一次「＋」把它从队列里拿掉");
  await addEnd(A).click(); await settle(200);
  assert.match(await queueTab().innerText(), /队列 · 2/);
  await queueTab().click(); await settle(200);
  assert.deepEqual(await titles(), [`Film ${B}`, `Film ${A}`], "下一个排最前，加入排队尾");

  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  // 3) 移到最前 / 移除 / 清空
  await drawer.locator("div.bg-white\\/5", { hasText: `Film ${A}` }).getByRole("button", { name: "移到最前" }).click(); await settle(150);
  assert.deepEqual(await titles(), [`Film ${A}`, `Film ${B}`]);
  await drawer.locator("div.bg-white\\/5", { hasText: `Film ${B}` }).getByRole("button", { name: "从队列移除" }).click(); await settle(150);
  assert.deepEqual(await titles(), [`Film ${A}`]);
  await drawer.getByRole("button", { name: /^清空$/ }).click(); await settle(150);
  assert.deepEqual(await titles(), [`Film ${A}`], "清空要确认：第一次点只是变成「确认清空」");
  await drawer.getByRole("button", { name: /确认清空/ }).click(); await settle(150);
  assert.deepEqual(await titles(), []);
  assert.match(await drawer.innerText(), /队列是空的/);

  // 4) 立即播放：点片库里的一部，主播放器跳到它，队列里不留它
  await drawer.getByRole("button", { name: "片库" }).click(); await settle(200);
  await drawer.locator("div.group", { hasText: `Film ${C}` }).locator("button[title='立即播放']").click();
  // 轮到它（成了当前视频）后才会从队列里消掉；__plays 里还会有预取的邻居，不能用来判断当前
  const queueEmpty = (ms) => page.waitForFunction(() => /^队列\s*$/.test([...document.querySelectorAll("aside button")].find((b) => /^队列/.test(b.textContent))?.textContent || ""), null, { timeout: ms });
  await queueEmpty(8000);
  await page.waitForFunction(() => { const v = document.querySelector("video"); return v && v.readyState >= 2; }, null, { timeout: 8000 });
  await page.waitForFunction(() => !document.querySelector("video").paused, null, { timeout: 8000 }).catch(() => { throw new Error("从抽屉点“立即播放”后应该直接播放"); });

  // 5) 播完自动接队列：放一个 Film 202 在队列里，把视频拖到结尾
  await addEnd(D).click(); await settle(200);
  await page.evaluate(() => { const v = document.querySelector("video"); v.muted = true; v.currentTime = v.duration - 0.4; return v.play(); });
  assert.match(await queueTab().innerText(), /队列 · 1/, "刚加入的 D 在队列里等着");
  await queueEmpty(12000); // 播完后自动切到 D，D 成为当前视频、从队列消掉
  await page.waitForFunction((n) => window.__plays.includes(n), D, { timeout: 5000 });

  // 6) 收起 / 展开：按钮、Q、拖动（滑入 / 滑出）
  const hidden = (want) => page.waitForFunction((w) => (document.querySelector('aside[aria-label="片库与队列"]').getAttribute("aria-hidden") === "true") === w, want, { timeout: 4000 });
  const edge = () => page.evaluate(() => Math.round(document.querySelector('aside[aria-label="片库与队列"]').getBoundingClientRect().left));
  await drawer.getByRole("button", { name: "收起" }).click(); await hidden(true); await settle(450);
  assert.ok(await edge() >= 1190, `收起后整块滑出画面：left=${await edge()}`);
  assert.ok(await page.getByRole("button", { name: "片库与队列" }).isVisible());
  await page.keyboard.press("q"); await hidden(false); await settle(450);
  assert.ok(await edge() <= 822, `Q 展开后滑入：left=${await edge()}`);
  await page.keyboard.press("q"); await hidden(true); await settle(450);
  // 向左拖右缘的把手拉出来
  const grip = await page.getByRole("button", { name: "拉出片库" }).boundingBox();
  await page.mouse.move(grip.x + 8, grip.y + 30); await page.mouse.down();
  await page.mouse.move(grip.x - 120, grip.y + 30, { steps: 6 });
  assert.ok(await edge() < 1100, "拖动中抽屉跟手滑出来");
  await page.mouse.move(grip.x - 300, grip.y + 30, { steps: 6 }); await page.waitForTimeout(250); await page.mouse.up();
  await hidden(false); await settle(450);
  assert.ok(await edge() <= 822, "拖过一半松手：展开");
  // 向右拖标签栏的空白处收回去
  const head = await drawer.getByRole("button", { name: "片库" }).boundingBox();
  await page.mouse.move(head.x + 200, head.y + 16); await page.mouse.down();
  await page.mouse.move(head.x + 440, head.y + 16, { steps: 6 }); await page.waitForTimeout(250); await page.mouse.up();
  await hidden(true); await settle(450);
  assert.ok(await edge() >= 1190, "向右拖过一半松手：收起");
  // 拖一点点再放回去：弹回原位
  await page.getByRole("button", { name: "片库与队列" }).click(); await hidden(false); await settle(450);
  const head2 = await drawer.getByRole("button", { name: "片库" }).boundingBox();
  await page.mouse.move(head2.x + 200, head2.y + 16); await page.mouse.down();
  await page.mouse.move(head2.x + 240, head2.y + 16, { steps: 4 }); await page.waitForTimeout(700); await page.mouse.up();
  await settle(450);
  assert.ok(await edge() <= 822, "只拖了一点点：弹回展开状态");

  assert.deepEqual(pageErrors, [], `页面不应抛错：${pageErrors.join(" | ")}`);
  console.log("home-queue: all checks passed");
} finally {
  await browser?.close();
  await vite?.close();
  await rm(tmp, { recursive: true, force: true });
}
