import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { pairedPcs } from "../connection/keys";
import { Desk, lines, lobby, match, newest, queue } from "../testing/desk";
import { heading, open, openScanner, shut, tap } from "../testing/open";
import { bePhone, workers } from "../testing/phone";
import { button, text } from "../testing/show";
import { updateNow } from "../updates";
import { Handshake, Invite, codeKeys } from "../wasm/varsel_wasm";
import { pairByCode, pairByLink } from "./handshake";

/** The camera. The test holds a code in front of it. */
const camera = vi.hoisted(() => ({
  works: true,
  on: false,
  see: (_: string) => {},
}));

vi.mock("../updates", async (original) => ({
  ...(await original<typeof import("../updates")>()),
  updateNow: vi.fn(async () => false),
}));

vi.mock("./camera", () => ({
  watchCamera: async (_: HTMLVideoElement, seen: (text: string) => void, signal: AbortSignal) => {
    if (!camera.works) throw new DOMException("Camera not found.", "NotFoundError");
    camera.see = seen;
    camera.on = true;
    signal.addEventListener("abort", () => (camera.on = false));
  },
}));

const CODE = "CF5Y-8D3P";
let desk: Desk;
let invite: Invite;
const link = () => `#${invite.toFragment()}`;
const answer = () => Handshake.qrPairAnswer(desk.keys, invite);

beforeEach(() => {
  camera.works = true;
  camera.on = false;
  workers.length = 0;
  desk = new Desk("Desk PC");
  invite = Invite.create(desk.keys);
});
afterEach(shut);

const saved = async () => (await pairedPcs()).map(({ id, name }) => ({ id, name }));
const scan = async (data: string) => {
  await waitFor(() => expect(camera.on).toBe(true));
  await act(async () => camera.see(data));
};
const pairing = () => waitFor(() => expect(lines).toHaveLength(1));
/** The phone goes on from here by itself, now with its own keys. */
const paired = async () => {
  await waitFor(() => expect(lines).toHaveLength(2));
  expect(await saved()).toEqual([{ id: desk.pc.id, name: "Desk PC" }]);
};

describe("where setup starts", () => {
  test("iPhone Safari shows install steps and does not use the invite", async () => {
    bePhone("iphone");
    await open({ hash: link() });
    expect(heading()).toBe("Add Varsel to your Home Screen");
    expect(text()).toContain("Tap Share in Safari");
    expect(text()).toContain("Choose Add to Home Screen");
    expect(text()).toContain("Open Varsel there and scan the code again");
    expect(text()).toContain("Scanning here didn't use up your code.");
    expect(lines).toHaveLength(0);
    expect(camera.on).toBe(false);
  });

  test("iPhone below 16.4 says alerts won't work and still allows pairing", async () => {
    bePhone("old iphone");
    await open({ hash: link() });
    expect(heading()).toBe("No match alerts on this iPhone");
    expect(text()).toContain("They need iOS 16.4 or later.");
    expect(lines).toHaveLength(0);
    await tap("Pair without alerts");
    await pairing();
    await act(async () => {
      desk.greet(answer());
      desk.letIn();
    });
    await paired();
    // There's nothing to turn on, so this is the end of setup.
    expect(heading()).toBe("You're all set");
  });

  test("the installed app pairs from a scan", async () => {
    bePhone("iphone", { installed: true });
    await open();
    expect(heading()).toBe("Scan the code on your PC");
    await scan(`https://varsel.test/${link()}`);
    await pairing();
    expect(camera.on).toBe(false);
    expect(newest().toRelay).toEqual([]);
    let intro: object = {};
    await act(async () => void (intro = desk.greet(answer())));
    expect(newest().toRelay).toEqual([{ t: "pair", slot: invite.slot }]);
    expect(intro).toMatchObject({ deviceName: "iPhone" });
    // Only the PC's last message says that the phone is in.
    expect(await saved()).toEqual([]);
    await act(async () => desk.letIn());
    await paired();
    expect(heading()).toBe("Get an alert when your match is found");
  });

  test("Android pairs straight from the opened link", async () => {
    bePhone("android");
    await open({ hash: link() });
    expect(heading()).toBe("Pairing with your PC");
    await pairing();
    await act(async () => {
      desk.greet(answer());
      desk.letIn();
    });
    await paired();
    await act(async () => void desk.open(lobby));
    expect(text()).toContain("PC connected");
  });

  test("the check for a new pairing never comes back after a turn", async () => {
    bePhone("android");
    await open({ hash: link(), asked: true });
    await pairing();
    await act(async () => {
      desk.greet(answer());
      desk.letIn();
    });
    await paired();
    const check = () => document.querySelector(".paired");
    expect(check()).not.toBeNull();
    let line!: ReturnType<Desk["open"]>;
    await act(async () => void (line = desk.open(match)));
    expect(check()).toBeNull();
    await act(async () => line.say({ type: "snapshot", seq: 1, state: queue }));
    expect(text()).toContain("Finding match");
    expect(check()).toBeNull();
  });

  test("the key is removed from the address bar as soon as it is read", async () => {
    bePhone("android");
    await open({ hash: link() });
    expect(location.hash).toBe("");
    expect(location.href).not.toContain(invite.slot);
    // The same when the link opens in a page that's already there.
    const next = Invite.create(desk.keys);
    await act(async () => {
      location.hash = next.toFragment();
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(location.hash).toBe("");
    await waitFor(() => expect(lines).toHaveLength(2));
    newest().relay({ t: "challenge", nonce: "bm9uY2U" });
    expect(newest().toRelay).toEqual([{ t: "pair", slot: next.slot }]);
  });

  test("an opened link asks first on a phone that has a PC already", async () => {
    bePhone("android");
    const laptop = new Desk("Laptop");
    await open({ hash: link(), pcs: [laptop.pc], asked: true });
    expect(heading()).toBe("Pair with another PC?");
    expect(lines.filter(({ toRelay }) => toRelay.some(({ t }) => t === "pair"))).toEqual([]);
    await tap("Not now");
    await act(async () => void laptop.open(lobby));
    expect(heading()).toBe("Ranked Solo/Duo");
    await act(async () => {
      location.hash = link();
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await tap("Pair");
    expect(heading()).toBe("Pairing with your PC");
  });

  test("a link that isn't for pairing is left alone", async () => {
    bePhone("android");
    await open({ hash: "#top" });
    expect(location.hash).toBe("#top");
    expect(heading()).toBe("Accept your League match from your phone");
  });
});

describe("when it doesn't work", () => {
  test("leaving before it starts doesn't use up the code", async () => {
    bePhone("android");
    const me = await open();
    const gone = AbortSignal.abort();
    const phone = { site: location.origin, me, name: "Pixel 7" };
    await expect(pairByLink(phone, invite.toFragment(), gone)).rejects.toBe(gone.reason);
    await expect(pairByCode(phone, CODE, gone, () => {})).rejects.toBe(gone.reason);
    expect(workers).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });

  test("an expired code says to make a new one on the PC", async () => {
    bePhone("android");
    await open({ hash: link() });
    await pairing();
    await act(async () => {
      newest().relay({ t: "challenge", nonce: "bm9uY2U" });
      newest().relay({ t: "refused", why: "slot" });
      newest().drop(1008);
    });
    expect(heading()).toBe("That code ran out");
    expect(text()).toContain("Make a new one on your PC.");
    expect(await saved()).toEqual([]);
    await tap("Type it instead");
    expect(heading()).toBe("Type the code from your PC");
    await tap("Back");
    expect(heading()).toBe("Scan the code on your PC");
  });

  test.each([
    ["rate", "Too many tries"],
    ["full", "Varsel is full right now"],
  ])("the relay says %s", async (why, title) => {
    bePhone("android");
    await open({ hash: link() });
    await pairing();
    await act(async () => newest().relay({ t: "refused", why }));
    expect(heading()).toBe(title);
  });

  test("without a connection, the same code can be tried again", async () => {
    bePhone("android");
    await open({ hash: link() });
    await pairing();
    await act(async () => newest().drop());
    expect(heading()).toBe("No connection");
    await tap("Try again");
    await waitFor(() => expect(lines).toHaveLength(2));
    await act(async () => {
      desk.greet(answer());
      desk.letIn();
    });
    expect(await saved()).toHaveLength(1);
  });

  test("a relay that never answers doesn't keep the player waiting", async () => {
    vi.useFakeTimers();
    try {
      bePhone("android");
      history.replaceState(null, "", "/");
      const { pairByLink } = await import("./handshake");
      vi.stubGlobal("WebSocket", (await import("../testing/desk")).Line);
      const { Identity } = await import("../wasm/varsel_wasm");
      const me = { site: "https://varsel.test", me: Identity.generate(), name: "Phone" };
      const result = pairByLink(me, invite.toFragment(), new AbortController().signal);
      const failed = expect(result).rejects.toMatchObject({ why: "noConnection" });
      await vi.advanceTimersByTimeAsync(8000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  test("a phone that can't save the pairing says so", async () => {
    bePhone("android");
    await open({ hash: link() });
    await pairing();
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("no room", "QuotaExceededError");
    });
    await act(async () => {
      desk.greet(answer());
      desk.letIn();
    });
    await waitFor(() => expect(heading()).toBe("This phone couldn't save your PC"));
    expect(button("Scan the new code")).not.toBeNull();
  });

  test("a stranger's PC can't take the place of a paired one", async () => {
    bePhone("android");
    const real = { ...desk.pc, noisePublic: new Desk().pc.noisePublic };
    await open({ hash: link(), pcs: [real], asked: true });
    await tap("Pair");
    await waitFor(() => expect(lines).toHaveLength(2));
    await act(async () => {
      desk.greet(answer());
      desk.letIn();
    });
    await waitFor(() => expect(heading()).toBe("That code ran out"));
    const [kept] = await pairedPcs();
    expect([...(kept?.noisePublic ?? [])]).toEqual([...real.noisePublic]);
  });

  test("another QR code changes nothing but a hint", async () => {
    bePhone("android");
    await openScanner();
    await scan("https://example.com/menu");
    expect(heading()).toBe("Scan the code on your PC");
    expect(text()).toContain("That isn't a Varsel code");
    expect(lines).toHaveLength(0);
  });

  test("a code from a newer Varsel says to update", async () => {
    bePhone("android");
    await open({ hash: `#9${invite.toFragment().slice(1)}` });
    await waitFor(() => expect(heading()).toBe("Update Varsel on this phone"));
    expect(lines).toHaveLength(0);
    await tap("Update now");
    expect(updateNow).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert").textContent).toContain("The update couldn't be downloaded.");
  });

  test("without a camera, the player can type the code", async () => {
    bePhone("android");
    camera.works = false;
    await openScanner();
    await waitFor(() => expect(text()).toContain("Varsel can't use the camera"));
    await tap("Type the code instead");
    expect(heading()).toBe("Type the code from your PC");
  });
});

describe("by code", () => {
  const type = async (code: string) => {
    await tap("Type the code instead");
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: code } });
  };
  const greet = async () => {
    const line = newest();
    const pc = Handshake.codePairAnswer(desk.keys, codeKeys(CODE));
    await act(async () => void desk.greet(pc, line));
    return line.channel?.fourDigits() ?? "none";
  };

  test("code pairing shows four digits and waits for the PC", async () => {
    bePhone("android");
    await openScanner();
    await type("cf5y 8d3p");
    await tap("Continue");
    await pairing();
    const digits = await greet();
    expect(digits).toMatch(/^\d{4}$/);
    expect(heading()).toBe("Same digits on your PC?");
    expect(text()).toContain(digits);
    expect(text()).toContain("Waiting for Approve");
    expect(await saved()).toEqual([]);
    await act(async () => desk.letIn());
    await paired();
    // It held 64 MB.
    expect(workers.map(({ closed }) => closed)).toEqual([true]);
  });

  test("each letter gets a box of its own, whatever else was pasted", async () => {
    bePhone("android");
    await openScanner();
    await type(" cf5y-8d3p x9");
    const boxes = [...document.querySelectorAll(".code > span")].map((box) => box.textContent);
    expect(boxes).toEqual(["C", "F", "5", "Y", "8", "D", "3", "P"]);
    expect(document.activeElement).toBe(screen.getByLabelText("Code"));
  });

  test("the code has to be whole before it can be tried", async () => {
    bePhone("android");
    await openScanner();
    await type("CF5Y-8D3");
    expect(button("Continue")?.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: CODE } });
    expect(button("Continue")?.disabled).toBe(false);
  });

  test("a wrong code stays there to be corrected", async () => {
    bePhone("android");
    await openScanner();
    await type(CODE);
    await tap("Continue");
    await pairing();
    await act(async () => newest().relay({ t: "refused", why: "slot" }));
    expect(heading()).toBe("Type the code from your PC");
    expect(screen.getByRole("alert").textContent).toContain("That code didn't work");
    expect(screen.getByLabelText<HTMLInputElement>("Code").value).toBe("CF5Y8D3P");
  });

  test("Cancel leaves the relay and closes the worker", async () => {
    bePhone("android");
    await openScanner();
    await type(CODE);
    await tap("Continue");
    await pairing();
    await greet();
    await tap("Cancel");
    expect(heading()).toBe("Type the code from your PC");
    expect(workers[0]?.closed).toBe(true);
  });

  test("when the PC says no, the phone says so", async () => {
    bePhone("android");
    await openScanner();
    await type(CODE);
    await tap("Continue");
    await pairing();
    await greet();
    await act(async () => newest().relay({ t: "refused", why: "slot" }));
    expect(screen.getByRole("alert").textContent).toContain("Pairing was stopped on your PC");
    expect(await saved()).toEqual([]);
  });
});
