import { useState, useEffect } from "react";

const useAppVersion = () => {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    const uaVersion = navigator?.userAgent?.match(
      /UltraScale\/([\d\.]+\d+)/,
    )?.[1];
    if (uaVersion) {
      setVersion(uaVersion);
      return;
    }
    let alive = true;
    window.electron
      .getAppVersion()
      .then((v) => alive && setVersion(v?.split(" ")[0] ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return version;
};

export default useAppVersion;
