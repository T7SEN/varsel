import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import file from "zxing-wasm/reader/zxing_reader.wasm?url";

/** What the code says. Null if there isn't one. */
export type FromReader = string | null;

// Without this, it would come from another website.
prepareZXingModule({ overrides: { locateFile: () => file } });

self.onmessage = async ({ data }: MessageEvent<ImageData>) => {
  try {
    const [code] = await readBarcodes(data, { formats: ["QRCode"], maxNumberOfSymbols: 1 });
    self.postMessage((code?.text ?? null) satisfies FromReader);
  } catch (error) {
    // This is how the page hears about it.
    self.reportError(error);
  }
};
