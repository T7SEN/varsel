import type { ReactNode } from "react";
import { Varsel } from "./Varsel";
import { animationsAreOn } from "./animations";
import { loadCode, pairedPcs, thisPhone } from "./connection/keys";
import { type MatchLink, takeMatchLink } from "./connection/matchLink";
import { setCalm } from "./motion";
import { Button } from "./parts/Button";
import { Scene, Space, Title } from "./parts/Scene";
import { handheld } from "./setup/handheld";
import { takeInvite } from "./setup/invite";

interface Ways {
  /** Goes to another page of the site instead. */
  leave: (to: string) => void;
  /** The app is going to be used here, so this device can keep a copy of it. */
  stay: () => void;
}

/** What the page shows, once everything this phone saved is there. Nothing if it leaves. */
export async function start({ leave, stay }: Ways): Promise<ReactNode> {
  setCalm(!animationsAreOn());
  const alert = takeMatchLink();
  const link = takeInvite();
  if (handheld() || wantsToPair() || (await isPaired())) {
    stay();
    return openApp(link, alert);
  }
  // That page doesn't use the code, and can send it back here.
  leave(link ? `/code#${link}` : "/");
  return null;
}

/** A phone that was taken for a PC comes back with this. */
const wantsToPair = () => new URLSearchParams(location.search).has("pair");

/** Only a phone is asked to pair, but a device that did it anyway stays paired. */
const isPaired = () =>
  pairedPcs().then(
    (pcs) => pcs.length > 0,
    () => false,
  );

async function openApp(link: string | null, alert: MatchLink | null): Promise<ReactNode> {
  try {
    await loadCode();
  } catch {
    return <NoStart why="Varsel didn't load completely. Check your connection, then try again." />;
  }
  try {
    const [saved, me] = await Promise.all([pairedPcs(), thisPhone()]);
    return <Varsel me={me} saved={saved} link={link} alert={alert} />;
  } catch {
    return <NoStart why={NOTHING_SAVED} />;
  }
}

const NOTHING_SAVED =
  "This phone didn't let it save anything. Leave private browsing or free up some space, then try again.";

/** Without its keys, this phone can't talk to any PC. */
const NoStart = ({ why }: { why: string }) => (
  <Scene art="closed" status="unpaired" gear={false}>
    <Title text={why}>Varsel couldn't start</Title>
    <Space />
    <Button onClick={() => location.reload()}>Try again</Button>
  </Scene>
);
