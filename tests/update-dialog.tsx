import { createRoot } from "react-dom/client";
import UpdateDialog from "../src/components/UpdateDialog";
import * as flow from "../src/updateFlow";
import "../src/index.css";

// 更新对话框夹具：Tauri IPC 被 mock，下载 / 安装 / 授权的结果由测试脚本通过 window.__mock 控制。
type Mock = {
  manifest: unknown; fetchError: string; code: number;
  progress: { received: number; total: number };
  downloadMode: "hang" | "ok" | "fail"; downloadError: string;
  installStatus: string; canInstall: boolean;
  calls: { cmd: string; args: unknown }[];
  rejectDownload?: (e: string) => void; resolveDownload?: (p: string) => void;
};
const mock: Mock = {
  manifest: null, fetchError: "", code: 1003000, progress: { received: 0, total: 0 },
  downloadMode: "hang", downloadError: "update:network", installStatus: "started", canInstall: true, calls: [],
};
Object.assign(window, { __mock: mock, __flow: flow });
Object.assign(window, {
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: () => 1,
    invoke(cmd: string, args: Record<string, unknown> = {}) {
      mock.calls.push({ cmd, args });
      switch (cmd) {
        case "update_env": return Promise.resolve({ version: "1.3.0", versionCode: mock.code, native: true, canInstall: mock.canInstall });
        case "update_fetch": return mock.fetchError ? Promise.reject(mock.fetchError) : Promise.resolve(mock.manifest);
        case "update_cleanup": return Promise.resolve(0);
        case "update_progress": return Promise.resolve(mock.progress);
        case "update_cancel": mock.rejectDownload?.("update:cancelled"); return Promise.resolve();
        case "update_download":
          if (mock.downloadMode === "ok") return Promise.resolve("/cache/updates/HGhubX-1004000.apk");
          if (mock.downloadMode === "fail") return Promise.reject(mock.downloadError);
          return new Promise((res, rej) => { mock.resolveDownload = res; mock.rejectDownload = rej; });
        case "update_install": return Promise.resolve({ status: mock.installStatus });
        case "update_can_install": return Promise.resolve(mock.canInstall);
        case "update_open_install_settings": return Promise.resolve();
        default: return Promise.resolve({});
      }
    },
  },
});

createRoot(document.querySelector("#root")!).render(
  <div style={{ position: "relative", width: "100vw", height: "100vh", overflow: "hidden" }}>
    <div className="p-4 text-on">页面内容</div>
    <UpdateDialog />
  </div>,
);
