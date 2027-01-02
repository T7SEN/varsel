import { generateKeyPairSync } from "node:crypto";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// A new alert key for each run, so there is none in the project.
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const { x, y } = publicKey.export({ format: "jwk" });
const point = Buffer.concat([
  Buffer.of(4),
  Buffer.from(x ?? "", "base64url"),
  Buffer.from(y ?? "", "base64url"),
]);

export default defineConfig({
  // A test can take a few seconds on a slow computer.
  test: { testTimeout: 30_000 },
  plugins: [
    {
      // The relay checks its private key against the public one that phones get.
      name: "test-alert-key",
      enforce: "pre",
      // Vitest would keep the key of an earlier run.
      configureVitest({ defineCacheKeyGenerator }) {
        defineCacheKeyGenerator(({ id }) => (id.endsWith("/public/config.json") ? false : undefined));
      },
      transform(_, id) {
        if (!id.endsWith("/public/config.json")) return undefined;
        return JSON.stringify({ pushKey: point.toString("base64url"), protocol: 1 });
      },
    },
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          WARN_WEBHOOK_URL: "https://warn.example/hook",
          VAPID_PRIVATE_KEY: privateKey
            .export({ format: "der", type: "pkcs8" })
            .toString("base64url"),
          TEST_ALERT_PUBLIC: point.toString("base64url"),
        },
      },
    }),
  ],
  // One test compares a number with the Rust code, which is outside this folder.
  server: { fs: { allow: [".."] } },
});
