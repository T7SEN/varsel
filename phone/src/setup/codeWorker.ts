import { type ToPairing, pairInWorker } from "./handshake";

self.onmessage = ({ data }: MessageEvent<ToPairing>) =>
  void pairInWorker(data, (message) => self.postMessage(message));
