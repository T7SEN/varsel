// Small things this browser keeps. It can refuse, for example in private browsing, and then the app
// works without them.

export function readSaved(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // It only has to be chosen or answered again next time.
  }
}
