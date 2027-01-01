// Runs before anything is drawn: a phone goes on to the app.

import { handheld } from "../../phone/src/setup/handheld";

// A link to a part of the page, such as `/#download`, is meant for the page on a phone too.
const meansPage = /^#[a-z]/.test(location.hash);
if (handheld() && !meansPage) location.replace(`/app${location.hash}`);
