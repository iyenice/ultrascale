import { Notification } from "electron/main";
import { turnOffNotifications } from "./config-variables";
import fs from 'fs';

export default function showNotification(title: string, body: string) {
  if (turnOffNotifications) return;

  const iconPaths = [
    "resources/128x128.png", // beside UltraScale.exe
  ];
  
  // Find the first available icon path
  let iconPath = '';
  for (const path of iconPaths) {
    if (fs.existsSync(path)) {
      iconPath = path;
      break;
    }
  }

  const notification = new Notification({
    title,
    body,
    closeButtonText: "Close",
    icon: iconPath,
  }).show();
}
