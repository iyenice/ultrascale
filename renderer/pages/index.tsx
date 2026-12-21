import { useEffect, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import TopBar from "../components/top-bar";
import Workspace from "@/components/workspace";
import ModelsPage from "@/components/models-page";
import SettingsPage from "@/components/settings-page";
import LogoSVG from "@/components/icons/logo-svg";
import useLogger from "../components/hooks/use-logger";
import { useToast } from "@/components/ui/use-toast";
import { initCustomModels } from "@/components/hooks/use-custom-models";
import { customModelIdsAtom } from "../atoms/models-list-atom";
import { activeTabAtom } from "@/atoms/user-settings-atom";

const Home = () => {
  const logit = useLogger();
  const { toast } = useToast();
  const activeTab = useAtomValue(activeTabAtom);
  const setModelIds = useSetAtom(customModelIdsAtom);
  const [isLoading, setIsLoading] = useState(true);

  initCustomModels();

  useEffect(() => {
    const offs = [
      window.electron.on(ELECTRON_COMMANDS.LOG, (_, data: string) => logit(data)),
      window.electron.on(ELECTRON_COMMANDS.UPSCALE_WARNING, (_, data: string) =>
        toast({ title: "Heads up", description: data }),
      ),
      window.electron.on(ELECTRON_COMMANDS.METADATA_ERROR, (_, data: string) =>
        toast({ title: "Photo metadata was not copied", description: String(data) }),
      ),
      window.electron.on(
        ELECTRON_COMMANDS.CUSTOM_MODEL_FILES_LIST,
        (_, data: string[]) => setModelIds(data),
      ),
    ];
    setIsLoading(false);
    return () => offs.forEach((off) => off?.());
  }, []);

  if (isLoading) {
    return (
      <LogoSVG className="absolute left-1/2 top-1/2 w-24 -translate-x-1/2 -translate-y-1/2 animate-pulse" />
    );
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-base-300">
      <TopBar />
      <div className={`min-h-0 flex-1 ${activeTab === "upscale" ? "flex" : "hidden"}`}>
        <Workspace />
      </div>
      {activeTab === "models" && <ModelsPage />}
      {activeTab === "settings" && <SettingsPage />}
    </div>
  );
};

export default Home;
