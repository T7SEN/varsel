// The wiki. All of it can be read without this.

import { all, copy, one } from "./dom";
import { plain } from "./plain";
import { linkToHere, readContents, startContents } from "./wiki/contents";
import { startMenu } from "./wiki/menu";
import { openSearch, startSearch } from "./wiki/search";
import { startTravel } from "./wiki/travel";

const picture = one<HTMLDialogElement>(".picture");

function showPicture(link: HTMLAnchorElement) {
  const image = one<HTMLImageElement>("img", picture);
  image.src = link.href;
  image.alt = one<HTMLImageElement>("img", link).alt;
  picture.classList.toggle("tall", link.classList.contains("ph"));
  picture.showModal();
}

/** What's new on each page. */
function ready() {
  readContents();
  for (const button of all("main [data-copy]")) {
    const code = one("code", button.parentElement!);
    button.addEventListener("click", () => void copy(button, code.textContent!));
  }
  for (const button of all("[data-link]")) {
    button.addEventListener("click", () => void copy(button, linkToHere()));
  }
  for (const button of all("main .seek")) button.addEventListener("click", openSearch);
  for (const link of all<HTMLAnchorElement>("[data-big]")) {
    link.addEventListener("click", (e) => {
      // With these, people want it in a tab of its own.
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      showPicture(link);
    });
  }
}

picture.addEventListener("click", () => picture.close());
const moveTo = plain("download", 0.12);
startMenu();
startContents();
startSearch();
ready();
startTravel(moveTo, ready);
