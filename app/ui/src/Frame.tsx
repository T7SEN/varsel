import { useEffect, useState } from "react";
import { frame } from "./pc";

/** What Windows puts at the top right. The window has no title bar of its own. */
export function Frame() {
  const [large, setLarge] = useState(false);

  useEffect(() => {
    const look = () => void frame.isMaximized().then(setLarge);
    look();
    const stop = frame.onResized(look);
    return () => void stop.then((stop) => stop());
  }, []);

  return (
    <div className="frame">
      <FrameButton name="Minimize" path="M0 5h10" onClick={frame.minimize} />
      <FrameButton
        name={large ? "Restore" : "Maximize"}
        path={large ? "M.5 2.5h7v7h-7ZM2.5 2.5V.5h7v7h-2" : "M.5.5h9v9h-9Z"}
        onClick={frame.toggleMaximize}
      />
      <FrameButton name="Close" path="M0 0l10 10M10 0 0 10" onClick={frame.close} />
    </div>
  );
}

interface FrameButtonProps {
  name: string;
  path: string;
  onClick: () => Promise<void>;
}

const FrameButton = ({ name, path, onClick }: FrameButtonProps) => (
  <button type="button" aria-label={name} onClick={() => void onClick()}>
    <svg key={path} width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d={path} />
    </svg>
  </button>
);
