import { createRoot } from "react-dom/client";
import SourceGate from "../src/components/SourceGate";
import { useEffect } from "react";
import { AppProvider, useStore } from "../src/store";
import "../src/index.css";

// 门牌页 + 连接码：Tauri IPC 被 mock，记录收到的 gate_open / api_login 调用。
const w = window as unknown as { __calls: { cmd: string; args: unknown }[]; __unauthFeed?: number; __feedLoads?: number };
w.__calls = [];
let activated = false;
let loggedIn = false;   // 模拟服务器：没登录的业务请求一律「未授权」
let nasEnabled = true; // 模拟这台机器之前启用过内置 NAS 服务
const nasStatus = () => ({ state: nasEnabled ? "ready" : "disabled", enabled: nasEnabled, message: "", port: 17680, media_dir: "/Volumes/share2/misc", base: "http://127.0.0.1:17680/", videos: 0, categories: 0, log: [] });
Object.assign(window, {
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: () => 1,
    invoke(cmd: string, args: Record<string, unknown> = {}) {
      if (!["gate_state", "app_boot", "debug_log", "plugin:event|listen", "nas_status"].includes(cmd)) w.__calls.push({ cmd: cmd === "data_call" ? `data:${(args.command as { cmd?: string })?.cmd}` : cmd, args });
      switch (cmd) {
        case "gate_state": return Promise.resolve({ base: "", adapter: "edge_v1", activated });
        case "gate_open": activated = true; return Promise.resolve({ base: String(args.address).includes("://") ? String(args.address) : `https://${args.address}/`, adapter: "edge_v1", activated: true });
        case "gate_reset": activated = false; loggedIn = false; return Promise.resolve({ base: "", adapter: "edge_v1", activated: false });
        case "data_call": {
          const c = (args.command || {}) as Record<string, unknown>;
          if (c.cmd === "boot") return Promise.resolve({ user: null, logged_in: false, base: "" });
          if (c.cmd === "login") {
            if (c.password === "9AGZ469SDH4D") { loggedIn = true; return Promise.resolve({ user: { id: 1, username: "设备", nickname: "设备", media_key: "k".repeat(40) } }); }
            if (c.password === "NNNNNNNNNNNN") return Promise.reject("error sending request ← dns error ← DNS 解析失败");
            return Promise.reject("连接码不正确");
          }
          if (c.cmd === "feed") { if (!loggedIn) { w.__unauthFeed = (w.__unauthFeed || 0) + 1; return Promise.reject("未授权"); } return Promise.resolve({ items: [], pagination: { page: 1, pages: 0, size: 20, total: 0 } }); }
          return Promise.resolve({});
        }
        case "app_boot": return Promise.resolve({ user: null, logged_in: false, base: "" });
        case "nas_status": return Promise.resolve(nasStatus());
        case "nas_configure": nasEnabled = Boolean(args.enabled); return Promise.resolve(nasStatus());
        case "debug_log": return Promise.resolve();
        case "plugin:event|listen": return Promise.resolve(1);
        default: return Promise.resolve({});
      }
    },
  },
});

/** 模拟「片库」：门牌一激活（界面切到片库）就立刻发请求，和真实应用的挂载时序一致。 */
function Probe() {
  const { gate } = useStore();
  useEffect(() => {
    if (!gate.activated) return;
    w.__feedLoads = (w.__feedLoads || 0) + 1;
    void (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__.invoke("data_call", { command: { cmd: "feed" } }).catch(() => {});
  }, [gate.activated]);
  return null;
}

createRoot(document.querySelector("#root")!).render(
  <AppProvider>
    <div style={{ position: "relative", width: "100vw", height: "100vh" }}><SourceGate /><Probe /></div>
  </AppProvider>,
);
