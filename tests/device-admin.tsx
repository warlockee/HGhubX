import { createRoot } from "react-dom/client";
import DeviceAdmin from "../src/components/DeviceAdmin";
import { AppProvider, useStore } from "../src/store";
import "../src/index.css";

// 设置里的「设备管理」：Tauri IPC 被 mock，成为一台管理员设备；设备接口由测试脚本在网络层模拟。
Object.assign(window, {
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: () => 1,
    invoke(cmd: string, args: Record<string, unknown> = {}) {
      const user = { id: 1, username: "Erik Mac", nickname: "Erik Mac", avatar: "", avatar_color: "#0b6e99", counts: {}, media_key: "k".repeat(40), is_admin: true };
      if (cmd === "gate_state") return Promise.resolve({ base: "https://media.example/", adapter: "edge_v1", activated: true });
      if (cmd === "data_call") {
        const c = (args.command || {}) as Record<string, unknown>;
        if (c.cmd === "boot") return Promise.resolve({ user, logged_in: true, base: "https://media.example/" });
        return Promise.resolve({});
      }
      if (cmd === "nas_status") return Promise.resolve({ state: "disabled", enabled: false, message: "", port: 17680, media_dir: "", base: "", videos: 0, categories: 0, log: [] });
      if (cmd === "debug_log") return Promise.resolve();
      if (cmd === "plugin:event|listen") return Promise.resolve(1);
      if (cmd === "plugin:clipboard-manager|write_text") { (window as unknown as { __copied?: string }).__copied = String(args.text); return Promise.resolve(); }
      return Promise.resolve({});
    },
  },
});

/** 和设置页一致：只有管理员设备才显示 */
function Mount() {
  const { user } = useStore();
  return user?.is_admin ? <div style={{ width: 460, padding: 16 }}><DeviceAdmin /></div> : <div>等待登录状态…</div>;
}

createRoot(document.querySelector("#root")!).render(<AppProvider><Mount /></AppProvider>);
