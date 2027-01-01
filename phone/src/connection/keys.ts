// This phone's keys and the PCs it's paired with, in the browser's database.

import { readSaved, save } from "../saved";
import init, { Identity } from "../wasm/varsel_wasm";

export interface PairedPc {
  id: string;
  name: string;
  noisePublic: Uint8Array;
}

const PHONE = "phone";
const PCS = "pcs";
/** The only entry in `PHONE`. */
const KEYS = "keys";

/** The encryption is a file of its own. Loading it again does nothing. */
export const loadCode = () => init();

/** Makes the phone's keys the first time. They are the same for every PC. */
export async function thisPhone(): Promise<Identity> {
  await loadCode();
  const made = Identity.generate();
  const bytes = await inDatabase<Uint8Array>("readwrite", (stores, done) => {
    const phone = stores.objectStore(PHONE);
    // One transaction, so two pages opened at once can't both save theirs.
    phone.get(KEYS).onsuccess = ({ target }) => {
      const saved = (target as IDBRequest<Uint8Array | undefined>).result;
      if (!saved) phone.put(made.toBytes(), KEYS);
      done(saved ?? made.toBytes());
    };
  });
  return Identity.fromBytes(bytes);
}

export function pairedPcs(): Promise<PairedPc[]> {
  return inDatabase("readonly", (stores, done) => {
    const all: IDBRequest<PairedPc[]> = stores.objectStore(PCS).getAll();
    all.onsuccess = () => done(all.result);
  });
}

const LAST = "pc";

/** The PC to connect to when the app opens. */
export const lastPc = (pcs: PairedPc[]): PairedPc | null =>
  pcs.find(({ id }) => id === readSaved(LAST)) ?? pcs[0] ?? null;

export const rememberPc = (id: string) => save(LAST, id);

/** Call this once the pairing is complete. */
export async function savePc(pc: PairedPc): Promise<void> {
  await inDatabase<void>("readwrite", (stores, done) => {
    stores.objectStore(PCS).put(pc);
    done();
  });
  // Without this, the browser may clear the keys when space runs low. Some browsers ask the
  // player first, and pairing doesn't wait for that.
  void navigator.storage?.persist?.().catch(() => false);
}

export function forgetPc(id: string): Promise<void> {
  return inDatabase("readwrite", (stores, done) => {
    stores.objectStore(PCS).delete(id);
    done();
  });
}

/** Resolves with what `work` gave to `done`, once it is really saved. */
async function inDatabase<T>(
  mode: IDBTransactionMode,
  work: (stores: IDBTransaction, done: (value: T) => void) => void,
): Promise<T> {
  const database = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const stores = database.transaction([PHONE, PCS], mode);
      let result: T;
      stores.oncomplete = () => resolve(result);
      stores.onabort = () => reject(stores.error);
      work(stores, (value) => {
        result = value;
      });
    });
  } finally {
    database.close();
  }
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("varsel", 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(PHONE);
      opening.result.createObjectStore(PCS, { keyPath: "id" });
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
}
