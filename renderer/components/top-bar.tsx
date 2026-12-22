import { useEffect, useState } from "react";
import { useAtom } from "jotai";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { activeTabAtom, AppTab } from "@/atoms/user-settings-atom";
import LogoSVG from "@/components/icons/logo-svg";
import { cn } from "@/lib/utils";

const TABS: { id: AppTab; label: string }[] = [
  { id: "upscale", label: "Upscale" },
  { id: "models", label: "Models" },
  { id: "settings", label: "Settings" },
];

const TopBar = () => {
  const [activeTab, setActiveTab] = useAtom(activeTabAtom);
  const [newer, setNewer] = useState<string | null>(null);
  useEffect(() => {
    window.electron.invoke(ELECTRON_COMMANDS.UPDATE_CHECK).then(setNewer).catch(() => {});
  }, []);
  const select = (tab: AppTab) => setActiveTab(tab);

  return (
    <header className="app-drag flex h-[52px] shrink-0 items-center gap-6 border-b border-neutral/60 bg-base-300 pl-5 pr-[150px]">
      <div className="flex items-center gap-2.5">
        <LogoSVG className="h-6 w-6" />
        <span className="font-display text-base font-bold">UltraScale</span>
      </div>
      <nav className="app-no-drag flex gap-1">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => select(tab.id)}
            className={cn(
              "h-9 rounded-lg px-3.5 text-sm transition-colors",
              activeTab === tab.id
                ? "bg-primary font-semibold text-base-content"
                : "text-base-content/60 hover:text-base-content",
            )}
          >
            {tab.label}
          </button>
        ))}
      </nav>
      {newer && (
        <button
          className="app-no-drag ml-auto text-xs text-accent hover:underline"
          onClick={() => window.electron.send(ELECTRON_COMMANDS.UPDATE_OPEN, null)}
        >
          Version {newer} is available
        </button>
      )}
    </header>
  );
};

export default TopBar;
