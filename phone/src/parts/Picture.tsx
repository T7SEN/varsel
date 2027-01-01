import { useState } from "react";
import { useVarsel } from "../connection/store";
import { dataDragon, profilePicture } from "./dragon";
import { Person } from "./icons";

/** Riot's Data Dragon with the pictures for the League on the PC. */
export const useDataDragon = () => useVarsel(({ state }) => dataDragon(state?.league.version));

/** A player's profile picture, from Riot's Data Dragon. */
export function Picture({ icon }: { icon: number | null }) {
  const dragon = useDataDragon();
  const [missing, setMissing] = useState<string>();
  const url = dragon && icon !== null ? profilePicture(dragon, icon) : undefined;
  return (
    <span className="picture">
      {url && url !== missing ? (
        <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setMissing(url)} />
      ) : (
        <Person size={24} />
      )}
    </span>
  );
}
