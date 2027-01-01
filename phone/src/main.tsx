import { createRoot } from "react-dom/client";
import { listenForAlerts } from "./connection/matchLink";
import { startLog } from "./log";
import { unlockSound } from "./sound";
import { start } from "./start";
import "./styles.css";
import { watchUpdates } from "./updates";

startLog();
listenForAlerts();
unlockSound();
const app = await start({
  leave: (to) => location.replace(to),
  stay: () => {
    // Without a worker the app still runs, and only alerts and offline use are missing.
    if (import.meta.env.PROD) void watchUpdates().catch(() => {});
  },
});
createRoot(document.getElementById("root") as HTMLElement).render(app);
