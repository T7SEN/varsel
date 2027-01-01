// Short ways to find things on the page.

export const all = <T extends HTMLElement = HTMLElement>(
  selector: string,
  inside: ParentNode = document,
) => [...inside.querySelectorAll<T>(selector)];

/** For what every page has. Throws otherwise, so a mistake shows up right away. */
export function one<T extends HTMLElement = HTMLElement>(
  selector: string,
  inside: ParentNode = document,
): T {
  const found = inside.querySelector<T>(selector);
  if (!found) throw new Error(`There's no ${selector}`);
  return found;
}

/** Copies the text and says so on the button for a moment. */
export async function copy(button: HTMLElement, text: string) {
  if (button.dataset.busy !== undefined) return;
  button.dataset.busy = "";
  const label = one("span", button);
  const before = label.textContent;
  try {
    await navigator.clipboard.writeText(text);
    label.textContent = "Copied";
  } catch {
    label.textContent = "Copying didn't work";
  }
  setTimeout(() => {
    label.textContent = before;
    delete button.dataset.busy;
  }, 1600);
}
