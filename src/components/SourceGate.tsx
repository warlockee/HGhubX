import { useEffect, useRef, useState, type FormEvent } from "react";
import { APP_NAME } from "../branding";
import { useStore } from "../store";
import { isMobile } from "../api";
import { formatCode, looksLikeAddress, sanitizeCode } from "../connectCode";
import { pasteText } from "../clipboard";
import { ILink, Logo } from "../icons";
import NasDialog from "./NasDialog";

/**
 * 首屏：输入这台设备的连接码就够了。
 * - 一个大输入框，自动转大写、自动加横线、忽略空格 / 大小写 / 易混字符；
 * - 输满 12 位自动连接，不需要再点按钮；整串粘贴也一样；
 * - 出错用人话说明原因，并给「再试一次」；
 * - 界面上只讲连接码；粘贴进来的网址仍会被识别（见 onType），但不再提供入口。
 */
export default function SourceGate() {
  const { activateGate, gateBusy, gateError, gateReady } = useStore();
  const [advanced, setAdvanced] = useState(false);
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [dropped, setDropped] = useState(0);
  const [edited, setEdited] = useState(false);   // 改过输入后，旧的错误提示就不再显示
  const [shake, setShake] = useState(0);
  const [nasOpen, setNasOpen] = useState(false);
  const [pasteHint, setPasteHint] = useState("");
  const lastTried = useRef("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (gateReady && !advanced) inputRef.current?.focus(); }, [gateReady, advanced]);

  // 输入框的内容是程序加了横线整理过的：光标留在末尾，别跳到中间
  useEffect(() => { const el = inputRef.current; if (el && document.activeElement === el) { const n = el.value.length; el.setSelectionRange(n, n); } }, [code]);
  // 抖动会重建输入框：把焦点还回去，并把错的码全选——直接重输就覆盖，想改一位用方向键
  useEffect(() => { if (shake) { inputRef.current?.focus(); inputRef.current?.select(); } }, [shake]);

  // 输满 12 位自动连接；同一串码只自动试一次（失败后改动或点「再试一次」才会重试）
  useEffect(() => {
    if (advanced || code.length !== 12 || gateBusy || lastTried.current === code) return;
    lastTried.current = code;
    setEdited(false);
    activateGate(code).catch(() => setShake((n) => n + 1));
  }, [code, gateBusy, advanced, activateGate]);

  const onType = (raw: string) => {
    if (looksLikeAddress(raw)) { setAddress(raw.trim()); setAdvanced(true); return; } // 粘贴了网址：换到地址输入
    const r = sanitizeCode(raw);
    setCode(r.code); setDropped(r.dropped); setEdited(true); setPasteHint("");
  };

  const paste = async () => {
    try {
      const text = await pasteText();
      if (!text.trim()) { setPasteHint("剪贴板是空的，请先复制连接码"); return; }
      onType(text);
    } catch {
      setPasteHint("无法读取剪贴板，请在输入框里直接粘贴");
      inputRef.current?.focus();
    }
  };

  const retry = () => {
    if (code.length !== 12 || gateBusy) return;
    lastTried.current = code; setEdited(false);
    activateGate(code).catch(() => setShake((n) => n + 1));
  };

  const submitAddress = async (e?: FormEvent) => {
    e?.preventDefault();
    if (gateBusy || !address.trim()) return;
    try { await activateGate(address); } catch { /* store 已记录 gateError */ }
  };

  const showError = gateError && !edited && !gateBusy;

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-canvas px-6 py-10 text-on">
      <div className="w-full max-w-[420px] a-rise">
        <div className="flex items-center gap-3 mb-9">
          <Logo size={44} />
          <div className="text-[22px] font-bold tracking-tight leading-none">{APP_NAME}</div>
        </div>

        {!advanced ? (
          <>
            <h1 className="text-[22px] font-bold leading-tight">输入连接码</h1>
            <p className="text-[13px] text-mut mt-2 leading-relaxed">
              向管理员要这台设备的连接码，输入后会自动连接。
            </p>

            <div key={shake} className={`mt-6 ${shake ? "a-shake" : ""}`}>
              <input
                ref={inputRef}
                value={formatCode(code)}
                onChange={(e) => onType(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && code.length === 12 && !gateBusy) { e.preventDefault(); retry(); } }}
                placeholder="XXXX-XXXX-XXXX"
                aria-label="连接码"
                disabled={gateBusy}
                autoCapitalize="characters"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                inputMode="text"
                maxLength={32}
                className={`w-full h-16 rounded-(--r-md) bg-s2 border-2 ${code ? "text-center" : "text-left px-5"} font-mono text-[26px] font-semibold tracking-[0.12em] outline-none transition-colors placeholder:text-dim/60 placeholder:font-normal disabled:opacity-70 ${
                  showError ? "border-danger/70" : "border-s4/60 focus:border-primary/80"}`}
              />
            </div>

            {/* 状态行：固定高度，出现 / 消失时页面不跳动 */}
            <div className="min-h-[46px] mt-3 text-[13px] leading-relaxed" aria-live="polite">
              {gateBusy ? (
                <div className="flex items-center gap-2 text-mut">
                  <svg className="animate-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M12 3a9 9 0 1 0 9 9" /></svg>
                  正在连接…
                </div>
              ) : showError ? (
                <div className="text-danger">
                  {gateError}
                  <button onClick={retry} className="ml-2 underline underline-offset-2 pressable">再试一次</button>
                </div>
              ) : pasteHint ? (
                <div className="text-mut">{pasteHint}</div>
              ) : dropped > 0 ? (
                <div className="text-mut">连接码只有数字和字母（不含 I、L、O、U），已忽略 {dropped} 个字符</div>
              ) : code.length > 0 && code.length < 12 ? (
                <div className="text-dim">还差 {12 - code.length} 位</div>
              ) : null}
            </div>

            <div className="flex gap-2.5 mt-1">
              <button onClick={() => void paste()} disabled={gateBusy}
                className="flex-1 h-12 rounded-(--r-md) bg-s2 border border-s4/60 text-[14px] font-semibold pressable disabled:opacity-50">
                粘贴
              </button>
              <button onClick={retry} disabled={gateBusy || code.length !== 12}
                className="flex-[1.6] h-12 rounded-(--r-md) bg-primary text-on-primary text-[14px] font-semibold pressable disabled:opacity-40">
                {gateBusy ? "连接中…" : "连接"}
              </button>
            </div>

          </>
        ) : (
          <>
            <h1 className="text-[20px] font-bold leading-tight">接入地址</h1>
            <p className="text-[12.5px] text-mut mt-2 leading-relaxed">
              粘贴你自己的服务地址。地址只保存在本机，可随时在设置中更换。
            </p>
            <form onSubmit={submitAddress} className="mt-5">
              <div className={`flex items-center gap-2 h-12 rounded-(--r-md) bg-s2 border px-3.5 transition-colors ${gateError ? "border-danger/60" : "border-s4/60 focus-within:border-primary/70"}`}>
                <ILink size={17} className="text-mut shrink-0" />
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="粘贴或输入地址"
                  aria-label="接入地址"
                  autoFocus
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="flex-1 min-w-0 bg-transparent outline-none text-[14px] placeholder:text-dim"
                />
              </div>
              {gateError && <div className="text-[12px] text-danger mt-2">{gateError}</div>}
              <button type="submit" disabled={gateBusy || !address.trim()}
                className="mt-4 w-full h-12 rounded-(--r-md) bg-primary text-on-primary text-[14px] font-semibold pressable disabled:opacity-50 disabled:cursor-wait">
                {gateBusy ? "连接中…" : "进入"}
              </button>
            </form>
            {!isMobile && (
              <button onClick={() => setNasOpen(true)} className="mt-5 block text-[12.5px] text-primary pressable">
                把本机媒体目录作为片源（内置 NAS 服务）
              </button>
            )}
            <button onClick={() => { setAdvanced(false); setEdited(true); }} className="mt-6 text-[12px] text-dim pressable underline underline-offset-4">
              返回
            </button>
          </>
        )}
      </div>
      <NasDialog open={nasOpen} onClose={() => setNasOpen(false)} />
    </div>
  );
}
