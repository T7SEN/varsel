declare namespace Cloudflare {
  interface Env {
    /** The public half of the alert key that `vitest.config.ts` makes for each run. */
    TEST_ALERT_PUBLIC: string;
  }
}
