import { Modal } from "./ui";
import { formatSize } from "../update";
import {
  backToAvailable, cancelDownload, closeInstalling, dismissUpdate, openInstallSettings, reopenInstaller, startUpdate, useUpdateState,
} from "../updateFlow";

const btn = "flex-1 h-10 rounded-(--r-ctl) text-[13px] pressable disabled:opacity-60";
const ghost = `${btn} bg-s2 text-on/80`;
const primary = `${btn} bg-primary font-semibold text-on-primary`;

/** 应用内更新对话框（Android）：新版本 / 下载中 / 需要授权 / 安装中 / 失败重试；强制更新没有「以后再说」。 */
export default function UpdateDialog() {
  const s = useUpdateState();
  const r = s.release;
  const open = s.phase !== "closed" && !!r;
  const pct = s.total > 0 ? Math.min(100, Math.floor((s.received / s.total) * 100)) : 0;
  const date = r?.releasedAt ? r.releasedAt.slice(0, 10) : "";
  const meta = [formatSize(r?.size ?? 0), date].filter(Boolean).join(" · ");
  return (
    <Modal open={open} onClose={() => { if (s.phase === "available" || s.phase === "error") dismissUpdate(); else if (s.phase === "installing") closeInstalling(); }} width={360}>
      <div className="p-5" data-testid="update-dialog" data-phase={s.phase}>
        {(s.phase === "available" || s.phase === "error") && (
          <>
            <div className="text-[15px] font-bold text-on">{s.forced ? "需要更新才能继续使用" : "发现新版本"}</div>
            <p className="text-[12px] text-mut mt-1.5">
              v{s.current?.version} → <b className="text-on">v{r?.version}</b>{meta ? ` · ${meta}` : ""}
            </p>
            {!!r?.notes && (
              <div className="mt-3 max-h-[160px] scroll-y rounded-(--r-sm) bg-s2 p-3 text-[11.5px] text-mut whitespace-pre-wrap leading-relaxed">{r.notes}</div>
            )}
            {s.phase === "error" && <div role="alert" className="mt-3 text-[12px] text-danger leading-relaxed">{s.error}</div>}
            <div className="flex gap-2 mt-4">
              {!s.forced && <button onClick={dismissUpdate} className={ghost}>以后再说</button>}
              <button onClick={() => void startUpdate()} className={primary}>{s.phase === "error" ? "重试" : "立即更新"}</button>
            </div>
          </>
        )}
        {s.phase === "downloading" && (
          <>
            <div className="text-[15px] font-bold text-on">正在下载 v{r?.version}</div>
            <div className="mt-4 h-2 rounded-full bg-s2 overflow-hidden" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
            </div>
            <div className="flex justify-between text-[11.5px] text-mut mt-2">
              <span data-testid="update-pct">{pct}%</span>
              <span>{formatSize(s.received) || "0 KB"} / {formatSize(s.total)}</span>
            </div>
            <p className="text-[11px] text-dim mt-2">下载完成后会自动校验，再打开系统安装界面。</p>
            <div className="flex gap-2 mt-4"><button onClick={() => void cancelDownload()} className={ghost}>取消下载</button></div>
          </>
        )}
        {s.phase === "permission" && (
          <>
            <div className="text-[15px] font-bold text-on">需要你允许安装</div>
            <p className="text-[12.5px] text-mut mt-2 leading-relaxed">
              新版本已经下载好了。手机要求你先在系统设置里，允许 HGhubX「安装未知应用」，才能把它装上去。
              点「去开启」，打开开关后返回这里，会自动继续安装。
            </p>
            <div className="flex gap-2 mt-4">
              <button onClick={backToAvailable} className={ghost}>先不装</button>
              <button onClick={() => void openInstallSettings()} className={primary}>去开启</button>
            </div>
          </>
        )}
        {s.phase === "installing" && (
          <>
            <div className="text-[15px] font-bold text-on">请在系统界面点「安装」</div>
            <p className="text-[12.5px] text-mut mt-2 leading-relaxed">
              已经打开系统安装界面。装好后应用会自动重启，进入新版本。没看到安装界面的话，点「重新打开」。
            </p>
            <div className="flex gap-2 mt-4">
              {!s.forced && <button onClick={closeInstalling} className={ghost}>关闭</button>}
              <button onClick={() => void reopenInstaller()} className={primary}>重新打开</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
