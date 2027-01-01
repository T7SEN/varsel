// The one-time key in the pairing link, `#1.<rest>`.

const INVITE = /#(\d+\..+)$/;

/** Takes the key out of the address bar, so it can't be shared or saved by accident. */
export function takeInvite(): string | null {
  const invite = INVITE.exec(location.hash)?.[1];
  if (!invite) return null;
  history.replaceState(history.state, "", location.pathname + location.search);
  return invite;
}

/** The key in what the camera saw. Null if the code isn't from Varsel. */
export function readInvite(scanned: string): string | null {
  return INVITE.exec(scanned)?.[1] ?? null;
}
