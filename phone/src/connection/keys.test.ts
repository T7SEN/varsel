import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, test, vi } from "vitest";
import { Desk } from "../testing/desk";
import { forgetPc, pairedPcs, savePc, thisPhone } from "./keys";

const persist = vi.fn(async () => true);

/** The test's database returns arrays that `toEqual` sees as a different type. */
const saved = async () =>
  (await pairedPcs()).map((pc) => ({ ...pc, noisePublic: Uint8Array.from(pc.noisePublic) }));

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  persist.mockClear();
  Object.defineProperty(navigator, "storage", { configurable: true, value: { persist } });
});

test("keeps keys for two PCs apart", async () => {
  const [home, work] = [{ ...new Desk().pc, name: "Home" }, { ...new Desk().pc, name: "Work" }];
  await savePc(home);
  await savePc(work);
  const byName = (await saved()).toSorted((a, b) => a.name.localeCompare(b.name));
  expect(byName).toEqual([home, work]);
  await forgetPc(home.id);
  expect(await saved()).toEqual([work]);
});

test("pairing with the same PC again replaces it", async () => {
  const { pc } = new Desk();
  await savePc(pc);
  await savePc({ ...pc, name: "New name" });
  expect(await saved()).toEqual([{ ...pc, name: "New name" }]);
});

test("the phone keeps its own keys", async () => {
  const made = await thisPhone();
  expect((await thisPhone()).toBytes()).toEqual(made.toBytes());
});

test("two pages opened at once end up with the same keys", async () => {
  const [one, two] = await Promise.all([thisPhone(), thisPhone()]);
  expect(one.toBytes()).toEqual(two.toBytes());
});

test("asks the browser not to clear the keys once a PC is paired", async () => {
  await thisPhone();
  expect(persist).not.toHaveBeenCalled();
  await savePc(new Desk().pc);
  expect(persist).toHaveBeenCalledOnce();
});

test("a browser that won't promise that still pairs", async () => {
  persist.mockRejectedValueOnce(new Error("no"));
  const { pc } = new Desk();
  await savePc(pc);
  Object.defineProperty(navigator, "storage", { configurable: true, value: undefined });
  await savePc(pc);
  expect(await saved()).toEqual([pc]);
});

test("a question from the browser about storage doesn't hold up pairing", async () => {
  persist.mockReturnValueOnce(new Promise(() => {}));
  const { pc } = new Desk();
  await savePc(pc);
  expect(await saved()).toEqual([pc]);
});
