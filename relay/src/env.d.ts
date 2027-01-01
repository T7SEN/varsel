declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("./index");
  }
  interface Env {
    HUB: DurableObjectNamespace<import("./hub").Hub>;
    ASSETS: Fetcher;
    /** Stops one address from connecting over and over, before the hub hears about it. */
    CONNECTIONS: RateLimit;
    /** Where the warning about the free limit goes. Without it, the warning is only logged. */
    WARN_WEBHOOK_URL?: string;
    /** Signs match alerts. `cargo xtask alert-key new` makes one. */
    VAPID_PRIVATE_KEY?: string;
    /** Tells the alert services who sends these alerts. */
    CONTACT_URL: string;
  }
}
