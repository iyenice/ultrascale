import { useEffect, useState } from "react";

type SystemInfo = Awaited<ReturnType<typeof window.electron.getSystemInfo>>;

let cached: SystemInfo | null = null;
let pending: Promise<SystemInfo> | null = null;

const useSystemInfo = () => {
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(cached);

  useEffect(() => {
    if (cached) return;
    pending ??= window.electron.getSystemInfo();
    let alive = true;
    pending.then((info) => {
      cached = info;
      if (alive) setSystemInfo(info);
    });
    return () => {
      alive = false;
    };
  }, []);
  return { systemInfo };
};

export default useSystemInfo;
