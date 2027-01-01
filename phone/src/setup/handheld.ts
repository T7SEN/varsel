// Whether this is a phone or a tablet, and not a PC. The website's first page asks that too.

/**
 * A phone can ask for desktop sites and then looks like a Linux PC. What gives it away is that it
 * only has a touch screen. A Windows tablet runs the PC app, so it counts as a PC.
 */
export function handheld(): boolean {
  const { userAgent, maxTouchPoints } = navigator;
  if (/Android|iPhone|iPad|iPod/.test(userAgent)) return true;
  if (/Windows/.test(userAgent) || maxTouchPoints < 2) return false;
  // An iPad says it's a Mac, and no Mac has a touch screen.
  return /Macintosh/.test(userAgent) || !matchMedia("(any-pointer: fine)").matches;
}
