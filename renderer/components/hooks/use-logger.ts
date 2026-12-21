import { logAtom } from "../../atoms/log-atom";
import { useSetAtom } from "jotai";

const useLogger = () => {
  const setLogData = useSetAtom(logAtom);

  const logit = (...args: any) => {
    const data = [...args].join(" ");
    setLogData((prevLogData) => [...prevLogData.slice(-499), data]);
  };

  return logit;
};

export default useLogger;
