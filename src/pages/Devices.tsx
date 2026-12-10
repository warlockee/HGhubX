import DeviceAdmin from "../components/DeviceAdmin";
import { IBack } from "../icons";

/** 设备管理（管理员）：从「我的」直达，不用去设置里翻。 */
export default function Devices({ onBack }: { onBack: () => void }) {
  return (
    <div className="absolute inset-0 bg-bg flex flex-col">
      <div className="shrink-0 px-3 pb-2 flex items-center gap-2" style={{ paddingTop: "calc(var(--sat, 0px) + 8px)" }}>
        <button onClick={onBack} aria-label="返回" className="w-10 h-10 rounded-full flex items-center justify-center text-on hover:bg-s3 pressable"><IBack size={20} /></button>
        <div className="text-[17px] font-bold text-on">设备管理</div>
      </div>
      <div className="flex-1 scroll-y px-4 pb-24">
        <div className="text-[11.5px] text-mut leading-relaxed mt-1">每台设备一个连接码。给新设备发码、或把丢了的设备撤销，都在这里。</div>
        <DeviceAdmin />
      </div>
    </div>
  );
}
