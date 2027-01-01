import { useEffect, useRef, useState } from "react";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Scene, Space, Title } from "../parts/Scene";
import { NoCamera, Warning } from "../parts/icons";
import { watchCamera } from "./camera";
import { readInvite } from "./invite";

interface Props {
  onScan: (link: string) => void;
  onType: () => void;
  onBack?: (() => void) | undefined;
}

type Problem = "noCamera" | "otherCode";

const PROBLEMS: Record<Problem, [title: string, text: string]> = {
  noCamera: [
    "Varsel can't use the camera",
    "Allow it for this site in your phone's settings, or type the code.",
  ],
  otherCode: ["That isn't a Varsel code", "Point the camera at the code in Varsel on your PC."],
};

export function Scan({ onScan, onType, onBack }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const found = useRef(onScan);
  found.current = onScan;

  useEffect(() => {
    if (!video.current) return;
    const over = new AbortController();
    const seen = (text: string) => {
      const link = readInvite(text);
      if (link) found.current(link);
      else setProblem("otherCode");
    };
    watchCamera(video.current, seen, over.signal).catch(() => {
      if (!over.signal.aborted) setProblem("noCamera");
    });
    return () => over.abort();
  }, []);

  const [title, text] = problem ? PROBLEMS[problem] : [];
  return (
    <Scene art="closed" status="unpaired" onBack={onBack}>
      <Title text="On your PC, open Varsel from the tray and choose Pair a phone.">
        Scan the code on your PC
      </Title>
      {problem === "noCamera" ? (
        <div className="camera camera-off">
          <NoCamera size={46} />
        </div>
      ) : (
        <div className="camera">
          <video ref={video} muted playsInline />
          <svg className="corners" viewBox="0 0 248 248" aria-hidden="true">
            <path d="M2 46V22A20 20 0 0 1 22 2h24M202 2h24a20 20 0 0 1 20 20v24M246 202v24a20 20 0 0 1-20 20h-24M46 246H22a20 20 0 0 1-20-20v-24" />
          </svg>
        </div>
      )}
      <Space />
      <div className="grid gap-3">
        {title && (
          <Card role="alert" icon={<Warning />} title={title}>
            {text}
          </Card>
        )}
        <Button look={problem === "noCamera" ? "main" : "quiet"} onClick={onType}>
          Type the code instead
        </Button>
      </div>
    </Scene>
  );
}
