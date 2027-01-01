import { useState } from "react";
import type { PlayedView } from "../protocol/generated/PlayedView";
import { useDataDragon } from "./Picture";
import { championPicture } from "./dragon";

interface Props {
  champion: Pick<PlayedView, "name" | "alias"> | undefined;
  className?: string;
}

/** A champion's picture, from Riot's Data Dragon. Without one, it's the start of the name. */
export function ChampionPicture({ champion, className = "" }: Props) {
  const dragon = useDataDragon();
  const [missing, setMissing] = useState<string>();
  const url = dragon && champion && championPicture(dragon, champion.alias);
  return (
    <span className={`face ${className}`} aria-hidden="true">
      {url && url !== missing ? (
        <img
          key={url}
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setMissing(url)}
        />
      ) : (
        champion && <b data-start={champion.name.slice(0, 1)} />
      )}
    </span>
  );
}
