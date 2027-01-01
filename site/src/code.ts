// A pairing link that was opened on a PC. The code in it is still good for a phone.

import { behind } from "./behind";

// It leaves the address bar, so it can't be shared by accident. Only the link to the app has it.
const pair = document.querySelector<HTMLAnchorElement>('a[href="/app?pair"]');
if (pair) pair.hash = location.hash;
history.replaceState(null, "", location.pathname);

behind("code");
