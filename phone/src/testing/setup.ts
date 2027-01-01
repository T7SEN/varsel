import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { initSync } from "../wasm/varsel_wasm";

// jsdom can't open dialogs. These do what the lane sheet needs.
const openers = new WeakMap<HTMLDialogElement, Element | null>();
HTMLDialogElement.prototype.showModal = function () {
  openers.set(this, document.activeElement);
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
  // A browser gives the focus back to what had it before.
  const opener = openers.get(this);
  if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  this.dispatchEvent(new Event("close"));
};

// The tests use the real encryption. Node can't fetch the file as a browser does.
initSync({ module: readFileSync(resolve("src/wasm/varsel_wasm_bg.wasm")) });
