// 门牌页：输入设备连接码 → 接入内置服务器并登录；输错不留半接入状态；普通地址照旧。
// 本地浏览器 fixture（Tauri IPC mock），需要本机有 Chrome（或 BROWSER_EXECUTABLE）。
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.BROWSER_EXECUTABLE || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);
let vite, browser;
const pageErrors = [];
try {
  vite = await createServer({ root, server: { host: "127.0.0.1", port: 0 }, logLevel: "error", optimizeDeps: { entries: ["tests/gate-code.html"] } });
  await vite.listen();
  const origin = vite.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, executablePath: chrome });
  const page = await (await browser.newContext({ viewport: { width: 900, height: 700 } })).newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  const calls = () => page.evaluate(() => window.__calls.map((c) => c.cmd + ":" + JSON.stringify(c.args)));

  await page.goto(origin + "tests/gate-code.html");
  const input = () => page.getByLabel("连接码", { exact: true });
  await input().waitFor();
  await page.getByRole("heading", { name: "输入连接码" }).waitFor();

  // 边输边整理：大写、自动加横线、忽略空格和易混字符；还差几位有提示；没输满不会自动连接
  await input().fill("9agz 469s");
  assert.equal(await input().inputValue(), "9AGZ-469S", "自动大写并加横线");
  await page.getByText("还差 4 位").waitFor();
  assert.ok(!(await calls()).some((x) => x.startsWith("gate_open")), "没输满 12 位不连接");
  await page.getByRole("button", { name: "连接", exact: true }).isDisabled().then((d) => assert.ok(d, "没输满时「连接」不可点"));

  // 1) 错误的连接码：输满自动连接，失败后给出人话提示、保留输入便于改错，且不留下半接入状态
  await input().fill("ZZZZ-ZZZZ-ZZZZ");
  await page.getByText("连接码不正确，或已被停用").waitFor();
  let c = await calls();
  assert.ok(c.some((x) => x.startsWith("gate_open:") && x.includes("https://media.infer.ing")), "连接码走内置服务器地址：" + c.join(" | "));
  assert.ok(c.some((x) => x.startsWith("gate_reset")), "登录失败后复位门牌");
  assert.ok(await input().isVisible(), "仍停在输入页");
  assert.ok(!c.some((x) => x.startsWith("nas_configure")), "连接码错误：不动内置服务");
  await page.getByRole("button", { name: "再试一次" }).waitFor();
  // 改一位就清掉旧的错误提示
  await input().press("Backspace");
  await page.getByText("连接码不正确，或已被停用").waitFor({ state: "hidden" });

  // 1b) 网络不通：说「连不上服务器」，而不是让人以为是码错了
  await input().fill("NNNN-NNNN-NNNN");
  await page.getByText("连不上服务器，请检查网络后再试一次").waitFor();
  assert.equal(await page.getByText("连接码不正确，或已被停用").count(), 0, "网络问题不提示码错误");

  // 2) 正确的连接码：整串粘贴（小写、带空格），输满自动连接，不用点按钮
  await page.evaluate(() => { window.__calls.length = 0; });
  await input().fill(" 9agz 469s dh4d ");
  await page.waitForFunction(() => window.__calls.some((c) => c.cmd === "data:login"));
  c = await calls();
  assert.ok(c.some((x) => x.startsWith("gate_open:") && x.includes("https://media.infer.ing")), "接入内置服务器");
  const login = c.find((x) => x.startsWith("data:login:"));
  assert.ok(login.includes("9AGZ469SDH4D"), "用归一后的 12 位码登录：" + login);
  await page.waitForFunction(() => window.__calls.some((c) => c.cmd === "nas_configure"));
  c = await calls();
  const cfgIdx = c.findIndex((x) => x.startsWith("nas_configure:")), loginIdx = c.findIndex((x) => x.startsWith("data:login:"));
  assert.ok(c[cfgIdx].includes('"enabled":false'), "连接成功后停用内置 NAS 服务：" + c.join(" | "));
  assert.ok(cfgIdx > loginIdx, "登录成功之后才停用");

  // 2a) 时序：片库一挂载就发请求，此时必须已经登录完（否则请求被拒，用户得手动点刷新）
  await page.waitForFunction(() => (window.__feedLoads || 0) >= 1);
  assert.equal(await page.evaluate(() => window.__unauthFeed || 0), 0, "片库首次请求发出时已经登录：没有被「未授权」拒绝的请求");

  // 2b) 连接码被停用 / 会话失效（服务器返回「未授权」）：回到输码页并说明原因
  await page.evaluate(() => { window.__calls.length = 0; window.dispatchEvent(new Event("hghubx:auth-lost")); });
  await page.getByText("这台设备的连接码已失效，请重新输入").waitFor();
  assert.ok((await calls()).some((x) => x.startsWith("gate_reset")), "失效后复位门牌");

  // 3) 粘贴的是网址：自动换到「接入地址」，不会被当成连接码；原样交给 gate_open，不触发登录
  await page.reload(); await input().waitFor();
  await page.evaluate(() => { window.__calls.length = 0; });
  await input().fill("https://example.com:8080");
  const addr = page.getByLabel("接入地址");
  await addr.waitFor();
  assert.equal(await addr.inputValue(), "https://example.com:8080", "网址被带到地址框");
  await page.getByRole("button", { name: "进入" }).click();
  await page.waitForFunction(() => window.__calls.some((c) => c.cmd === "gate_open"));
  c = await calls();
  assert.ok(c.some((x) => x.includes("https://example.com:8080")), "地址原样交给 gate_open");
  assert.ok(!c.some((x) => x.startsWith("data:login")), "地址不触发连接码登录");

  // 4) 首屏不再提供「接入地址」入口
  await page.reload(); await input().waitFor();
  assert.equal(await page.getByText(/接入地址|没有连接码/).count(), 0, "首屏不出现接入地址的字样");

  assert.deepEqual(pageErrors, [], `页面不应抛错：${pageErrors.join(" | ")}`);
  console.log("gate-code: all checks passed");
} finally {
  await browser?.close();
  await vite?.close();
}
