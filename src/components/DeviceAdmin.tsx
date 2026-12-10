import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { adminApi, type Device, type DeviceCode, type NewDevice } from "../admin";
import { copyText } from "../clipboard";
import { Modal, Toggle } from "./ui";

/** 服务器给的是 UTC 时间：按本机时区显示日期，免得「今天建的」显示成昨天或明天 */
const localDate = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** 设置里的「设备管理」：只有管理员设备才会渲染。列出设备、创建设备号、撤销设备。 */
export default function DeviceAdmin() {
  const { gate, toast } = useStore();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [self, setSelf] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState("");   // 撤销要点两次：第一次变成「确认撤销」
  const [busyId, setBusyId] = useState("");
  const [actionErr, setActionErr] = useState("");
  const [shown, setShown] = useState<DeviceCode | null>(null);   // 「显示连接码」弹窗
  const confirmTimer = useRef<number | undefined>(undefined);

  const load = useCallback(() => {
    adminApi.list(gate.base)
      .then((r) => { setDevices(r.devices); setSelf(r.self); setLoadErr(""); })
      .catch((e) => setLoadErr((e as Error).message || "读取设备列表失败"));
  }, [gate.base]);
  useEffect(load, [load]);
  useEffect(() => () => window.clearTimeout(confirmTimer.current), []);

  const revoke = async (d: Device) => {
    if (confirmId !== d.id) {
      setConfirmId(d.id);
      window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmId(""), 6000);
      return;
    }
    setBusyId(d.id); setConfirmId(""); setActionErr("");
    try { await adminApi.revoke(gate.base, d.id); toast(`已撤销「${d.name}」`, "ok"); load(); }
    catch (e) { const m = (e as Error).message || "撤销失败"; setActionErr(m); toast(m, "info"); }
    finally { setBusyId(""); }
  };

  return (
    <>
      <div className="flex items-center px-1 mt-4 mb-1.5">
        <div className="text-[10.5px] font-semibold text-dim tracking-wide">设备管理 · 管理员</div>
        <button onClick={() => setOpen(true)} className="ml-auto px-3 h-7 rounded-(--r-ctl) bg-primary text-on-primary text-[12px] font-semibold pressable">创建设备号</button>
      </div>
      {actionErr && <div role="alert" className="px-1 mb-2 text-[12px] text-danger">{actionErr}</div>}
      <div className="rounded-(--r-md) bg-s2 divide-y divide-s3" data-testid="device-list">
        {devices === null && !loadErr && <div className="px-3.5 py-3 text-[12px] text-mut">读取中…</div>}
        {loadErr && (
          <div className="px-3.5 py-3 text-[12px] text-danger">{loadErr}
            <button onClick={load} className="ml-2 underline pressable">重试</button>
          </div>
        )}
        {devices?.map((d) => (
          <div key={d.id} className="flex items-center gap-3 px-3.5 py-2.5">
            <div className="flex-1 min-w-0">
              <div className="text-[12.5px] text-on truncate">
                {d.name}
                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-s4 text-[10px] text-mut align-middle">{d.admin ? "管理员" : "普通设备"}</span>
                {d.id === self && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-s4 text-[10px] text-primary align-middle">这台设备</span>}
              </div>
              <div className="text-[10.5px] text-mut font-mono">····-····-{d.last4.toUpperCase()}　{localDate(d.created)}</div>
            </div>
            <button onClick={() => adminApi.code(gate.base, d.id).then(setShown).catch((e) => toast((e as Error).message || "读取失败", "info"))}
              className="px-3 h-8 rounded-(--r-ctl) bg-s3 text-[12px] text-on pressable">查看码</button>
            {d.id === self ? (
              <span className="w-[68px] text-center text-[10.5px] leading-tight text-dim">当前设备<br />不能撤销</span>
            ) : (
              <button disabled={busyId === d.id} onClick={() => void revoke(d)}
                className={`w-[68px] h-8 rounded-(--r-ctl) text-[12px] pressable disabled:opacity-50 ${confirmId === d.id ? "bg-danger text-white font-semibold" : "bg-s3 text-on"}`}>
                {confirmId === d.id ? "确认撤销" : "撤销"}
              </button>
            )}
          </div>
        ))}
        {devices?.length === 0 && <div className="px-3.5 py-3 text-[12px] text-mut">还没有设备</div>}
      </div>
      <CreateDialog open={open} base={gate.base} onClose={() => setOpen(false)} onCreated={load} />
      <Modal open={!!shown} onClose={() => setShown(null)} width={380}>
        {shown && (
          <div className="p-5">
            <div className="text-[15px] font-bold text-on">「{shown.name}」的设备号</div>
            <div className="mt-4 rounded-(--r-md) bg-s3 py-5 text-center font-mono text-[26px] font-semibold tracking-[0.12em] text-on select-all" data-testid="shown-code">{shown.code}</div>
            <div className="flex gap-2 mt-5">
              <button onClick={() => copyText(shown.code).then(() => toast("已复制设备号", "ok")).catch(() => toast("复制失败，请手动选中复制", "info"))}
                className="flex-1 h-10 rounded-(--r-ctl) bg-s3 border border-s4/70 text-[13px] text-on pressable">复制</button>
              <button onClick={() => setShown(null)} className="flex-1 h-10 rounded-(--r-ctl) bg-primary text-on-primary text-[13px] font-semibold pressable">关闭</button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}

/** 创建设备号：先填名字（可设为管理员），创建后只显示这一次完整的码。 */
function CreateDialog({ open, base, onClose, onCreated }: { open: boolean; base: string; onClose: () => void; onCreated: () => void }) {
  const { toast } = useStore();
  const [name, setName] = useState("");
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [made, setMade] = useState<NewDevice | null>(null);

  useEffect(() => { if (open) { setName(""); setAdmin(false); setErr(""); setMade(null); } }, [open]);

  const create = async () => {
    if (busy) return;
    if (!name.trim()) { setErr("给这台设备起个名字，比如「客厅电视」"); return; }
    setBusy(true); setErr("");
    try { setMade(await adminApi.create(base, name, admin)); onCreated(); }
    catch (e) { setErr((e as Error).message || "创建失败"); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} width={380}>
      <div className="p-5">
        {!made ? (
          <>
            <div className="text-[15px] font-bold text-on">创建设备号</div>
            <div className="text-[11.5px] text-mut mt-1.5 leading-relaxed">每台设备一个码。丢了设备或不再给某人用，撤销它的码就行，不影响别的设备。</div>
            <input value={name} onChange={(e) => { setName(e.target.value); setErr(""); }} maxLength={30} autoFocus
              onKeyDown={(e) => { if (e.key === "Enter") void create(); }}
              placeholder="设备名，如 客厅电视" aria-label="设备名"
              className="mt-4 w-full h-11 px-3.5 rounded-(--r-md) bg-s3 text-[14px] text-on placeholder-mut outline-none border border-transparent focus:border-primary/70" />
            <div className="flex items-center gap-3 mt-3.5">
              <div className="flex-1 min-w-0">
                <div className="text-[12.5px] text-on">设为管理员</div>
                <div className="text-[10.5px] text-mut">管理员设备也能创建和撤销设备号</div>
              </div>
              <Toggle on={admin} onChange={setAdmin} label="设为管理员" />
            </div>
            {err && <div className="text-[12px] text-danger mt-3">{err}</div>}
            <div className="flex gap-2 mt-5">
              <button onClick={onClose} className="flex-1 h-10 rounded-(--r-ctl) bg-s3 border border-s4/70 text-[13px] text-on pressable">取消</button>
              <button onClick={() => void create()} disabled={busy}
                className="flex-1 h-10 rounded-(--r-ctl) bg-primary text-on-primary text-[13px] font-semibold pressable disabled:opacity-50">{busy ? "创建中…" : "创建"}</button>
            </div>
          </>
        ) : (
          <>
            <div className="text-[15px] font-bold text-on">「{made.name}」的设备号</div>
            <div className="mt-4 rounded-(--r-md) bg-s3 py-5 text-center font-mono text-[26px] font-semibold tracking-[0.12em] text-on select-all" data-testid="new-code">{made.code}</div>
            <div className="text-[11.5px] text-mut mt-3 leading-relaxed">
              把它告诉使用这台设备的人：打开应用，在首屏输入这串码即可。之后忘了可以在设备列表里点「查看码」再看。
            </div>
            <div className="flex gap-2 mt-5">
              <button onClick={() => copyText(made.code).then(() => toast("已复制设备号", "ok")).catch(() => toast("复制失败，请手动选中复制", "info"))}
                className="flex-1 h-10 rounded-(--r-ctl) bg-s3 border border-s4/70 text-[13px] text-on pressable">复制</button>
              <button onClick={onClose} className="flex-1 h-10 rounded-(--r-ctl) bg-primary text-on-primary text-[13px] font-semibold pressable">完成</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
