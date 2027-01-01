import appIcon from "../app-icon.svg";
import { Guide } from "../parts/Guide";
import { Scene, Space, Title } from "../parts/Scene";
import { Add, Share } from "../parts/icons";

interface Props {
  /** A pairing link brought the player here. It can still be used afterward. */
  invited: boolean;
  onBack?: (() => void) | undefined;
}

export const Install = ({ invited, onBack }: Props) => (
  <Scene art="night" status="unpaired" onBack={onBack}>
    <Title text="iPhone only allows match alerts from apps on the Home Screen.">
      Add Varsel to your Home Screen
    </Title>
    <Guide
      steps={[
        { text: "Tap Share in Safari", picture: <Share size={21} /> },
        { text: "Choose Add to Home Screen", picture: <Add size={21} /> },
        {
          text: `Open Varsel there and scan the code${invited ? " again" : ""}`,
          picture: <img src={appIcon} alt="" />,
        },
      ]}
    />
    <Space />
    {invited && (
      <p className="note">
        Scanning here didn't use up your code. If it runs out, make a new one on your PC.
      </p>
    )}
  </Scene>
);
