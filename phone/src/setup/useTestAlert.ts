import { useEffect, useState } from "react";
import { sendTestAlert } from "../connection/alerts";
import { useVarsel } from "../connection/store";

/** The PC leaves out a test that comes less than 5 seconds after the last one. */
const PAUSE = 6000;

export function useTestAlert() {
  const live = useVarsel(({ status }) => status === "live");
  const [onItsWay, setOnItsWay] = useState(false);
  useEffect(() => {
    if (!onItsWay) return;
    const timer = setTimeout(() => setOnItsWay(false), PAUSE);
    return () => clearTimeout(timer);
  }, [onItsWay]);
  const send = () => {
    setOnItsWay(true);
    void sendTestAlert();
  };
  return { live, onItsWay, send };
}
