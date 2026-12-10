// 设置里的「设备管理」：列表、创建设备号（完整的码只显示一次）、两步撤销、错误提示、请求带会话前缀。
// 本地浏览器 fixture（Tauri IPC 与设备接口都被 mock），需要本机有 Chrome（或 BROWSER_EXECUTABLE）。
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.BROWSER_EXECUTABLE || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);
let vite, browser;
const pageErrors = [], requests = [];
// 模拟服务器状态
const devices = [
  { id: "aaaaaaa1", name: "Erik Mac", admin: true, created: "2026-12-09T00:00:00Z", last4: "dh4d" },
  { id: "bbbbbbb2", name: "平板", admin: false, created: "2026-12-10T00:00:00Z", last4: "zz12" },
  { id: "ccccccc3", name: "运维机", admin: true, created: "2026-12-11T00:00:00Z", last4: "7777" },
];
try {
  vite = await createServer({ root, server: { host: "127.0.0.1", port: 0 }, logLevel: "error", optimizeDeps: { entries: ["tests/device-admin.html"] } });
  await vite.listen();
  const origin = vite.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, executablePath: chrome });
  const ctx = await browser.newContext({
    viewport: { width: 520, height: 700 },
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(origin).origin) return route.continue();
    if (url.hostname === "hg.localhost" && url.pathname === "/seg") {
      const target = new URL(url.searchParams.get("u"));
      requests.push(target.pathname + target.search.replace(/[?&]_=\d+/, ""));
      const json = (body) => route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(body) });
      const p = target.pathname.replace(/^\/k\/k{40}/, "");
      if (p === "/admin/devices") return json({ status: 1, data: { devices: devices.filter((d) => !d.gone), self: "aaaaaaa1" } });
      if (p === "/admin/devices/create") {
        const name = target.searchParams.get("name");
        if (!name) return json({ status: 0, msg: "请填写设备名" });
        const d = { id: "ddddddd4", name, admin: target.searchParams.get("admin") === "1", created: "2026-12-12T00:00:00Z", last4: "jkmn" };
        devices.push(d);
        return json({ status: 1, data: { ...d, code: "ABCD-EFGH-JKMN", link: "hghubx://connect?c=ABCDEFGHJKMN" } });
      }
      if (p === "/admin/devices/code") {
        const d = devices.find((x) => x.id === target.searchParams.get("id"));
        return json(d ? { status: 1, data: { id: d.id, name: d.name, code: "WXYZ-2345-ABCD", link: "hghubx://connect?c=WXYZ2345ABCD" } } : { status: 0, msg: "没有这台设备" });
      }
      if (p === "/admin/devices/revoke") {
        const id = target.searchParams.get("id");
        if (id === "ccccccc3") return json({ status: 0, msg: "不能撤销最后一个管理员" });
        const d = devices.find((x) => x.id === id); if (d) d.gone = true;
        return json({ status: 1, data: { ok: true } });
      }
      return json({ status: 0, msg: "未实现" });
    }
    return route.abort();
  });

  await page.goto(origin + "tests/device-admin.html");
  const list = page.getByTestId("device-list");
  await list.getByText("平板").waitFor();
  const adminReqs = () => requests.filter((r) => r.includes("/admin/"));
  assert.ok(adminReqs().length > 0 && adminReqs().every((r) => r.startsWith("/k/" + "k".repeat(40) + "/admin/")), "所有设备接口请求都带会话路径前缀：" + requests.join(" | "));
  // 列表：名字、管理员徽标、后 4 位；当前设备标「这台设备」且没有撤销按钮
  const rowOf = (name) => list.locator("div.flex.items-center.gap-3", { hasText: name }).last();
  assert.ok(await rowOf("Erik Mac").getByText("这台设备").isVisible(), "当前设备有标记");
  assert.equal(await rowOf("Erik Mac").getByRole("button", { name: /撤销/ }).count(), 0, "自己这台不能撤销");
  assert.ok(await rowOf("Erik Mac").getByText("不能撤销").isVisible(), "自己这一行写明「当前设备不能撤销」，不是莫名其妙没按钮");
  assert.ok(await rowOf("平板").getByText("普通设备").isVisible(), "普通设备也有标签");
  // 忘了复制也不用撤销重建：「查看码」能再看到完整的码
  await rowOf("平板").getByRole("button", { name: "查看码" }).click();
  await page.getByTestId("shown-code").waitFor();
  assert.equal((await page.getByTestId("shown-code").innerText()).trim(), "WXYZ-2345-ABCD", "查看码显示完整的码");
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByTestId("shown-code").waitFor({ state: "detached" });
  assert.ok(await rowOf("平板").getByText("····-····-ZZ12").isVisible(), "只显示后 4 位");
  assert.equal(await page.getByText(/ABCD/).count(), 0, "列表里没有完整的码");

  // 创建：名字为空会提示；创建后显示完整的码，列表更新
  await page.getByRole("button", { name: "创建设备号" }).click();
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await page.getByText("给这台设备起个名字").waitFor();
  await page.getByLabel("设备名").fill("客厅电视");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await page.getByTestId("new-code").waitFor();
  assert.equal((await page.getByTestId("new-code").innerText()).trim(), "ABCD-EFGH-JKMN", "显示完整的码");
  assert.ok(requests.some((r) => r.includes("/admin/devices/create?name=%E5%AE%A2%E5%8E%85%E7%94%B5%E8%A7%86") && !r.includes("admin=1")), "默认创建普通设备");
  await page.getByRole("button", { name: "复制" }).click();
  await page.getByRole("button", { name: "完成" }).click();
  await rowOf("客厅电视").waitFor();
  assert.ok(await rowOf("客厅电视").getByText("····-····-JKMN").isVisible(), "新设备出现在列表里，只显示后 4 位");
  await page.getByTestId("new-code").waitFor({ state: "detached" });   // 弹窗有 200ms 淡出
  assert.equal(await page.getByText("ABCD-EFGH-JKMN").count(), 0, "关掉后不再显示完整的码");

  // 创建管理员设备：开关会带上 admin=1
  await page.getByRole("button", { name: "创建设备号" }).click();
  await page.getByLabel("设备名").fill("备用管理员");
  await page.getByRole("button", { name: "设为管理员", exact: true }).click();
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await page.getByTestId("new-code").waitFor();
  assert.ok(requests.some((r) => r.includes("admin=1")), "打开开关会创建管理员设备");
  await page.getByRole("button", { name: "完成" }).click();

  // 撤销要点两次：第一次只是变成「确认撤销」
  const before = requests.filter((r) => r.includes("/revoke")).length;
  await rowOf("平板").getByRole("button", { name: "撤销" }).click();
  await rowOf("平板").getByRole("button", { name: "确认撤销" }).waitFor();
  assert.equal(requests.filter((r) => r.includes("/revoke")).length, before, "第一次点击不会真的撤销");
  await rowOf("平板").getByRole("button", { name: "确认撤销" }).click();
  await page.waitForFunction(() => !document.body.innerText.includes("平板"), null, { timeout: 5000 });
  assert.ok(requests.some((r) => r.includes("/admin/devices/revoke?id=bbbbbbb2")), "按设备编号撤销");

  // 服务器拒绝（比如最后一个管理员）：把原因说清楚，设备还在
  await rowOf("运维机").getByRole("button", { name: "撤销" }).click();
  await rowOf("运维机").getByRole("button", { name: "确认撤销" }).click();
  await page.getByText("不能撤销最后一个管理员").waitFor();
  assert.ok(await rowOf("运维机").isVisible(), "被拒绝的撤销不会让设备从列表里消失");

  assert.deepEqual(pageErrors, [], `页面不应抛错：${pageErrors.join(" | ")}`);
  console.log("device-admin: all checks passed");
} finally {
  await browser?.close();
  await vite?.close();
}
