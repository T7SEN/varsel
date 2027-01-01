// Builds what the tests run, and starts the relay they share.

import { execFile, spawn } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { APP, PROJECT, Relay } from "./programs";

const run = promisify(execFile);

export default async function setup() {
  const vite = join(PROJECT, "phone/node_modules/vite/bin/vite.js");
  const phone = async () => {
    const wasm = spawn("pnpm run wasm", {
      cwd: join(PROJECT, "phone"),
      shell: true,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const code = await new Promise((done) => wasm.on("close", done));
    if (code !== 0) throw new Error("the phone's encryption couldn't be built");
    const build = [vite, "build", "--outDir", APP, "--emptyOutDir"];
    await run(process.execPath, build, { cwd: join(PROJECT, "phone") });
  };
  const pc = async () => {
    const cargo = ["build", "--quiet", "--package", "varsel", "--package", "varsel-fake-client"];
    await run("cargo", [...cargo, "--features", "varsel/headless"], { cwd: PROJECT });
  };
  const relay = await Relay.start();
  try {
    await Promise.all([phone(), pc()]);
  } catch (error) {
    relay.stop();
    throw error;
  }
  process.env.VARSEL_RELAY = relay.url;
  return () => relay.stop();
}
