import { dialog } from "electron";

let last: string | undefined;

const selectFolder = async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ["openDirectory"],
    defaultPath: last,
  });
  if (canceled) return null;
  last = filePaths[0];
  return last;
};

export default selectFolder;
