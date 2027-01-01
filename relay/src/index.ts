import { dayNumber, network } from "./limits";
import { CLOSED } from "./messages";
import type { FromRelay, Refusal } from "./messages";

export { Hub } from "./hub";

/** The day the hub said it was full. Asking it again would use up what open connections need. */
let fullDay = -1;

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/ws") return connect(request, env);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Cloudflare.Env>;

async function connect(request: Request, env: Cloudflare.Env): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("This address is only for the Varsel app.", { status: 426 });
  }
  // Browsers always send this, and it names the page's own website.
  const origin = request.headers.get("Origin");
  if (origin !== null && !isSameHost(origin, request.url)) {
    return new Response("This address is only for the Varsel app.", { status: 403 });
  }
  if (fullDay === dayNumber()) return refuse("full");
  const key = network(request.headers.get("CF-Connecting-IP") ?? "");
  if (!(await env.CONNECTIONS.limit({ key })).success) return refuse("rate");
  const answer = await env.HUB.getByName("hub-0").fetch(request);
  if (answer.status !== 429 && answer.status !== 503) return answer;
  await answer.body?.cancel();
  if (answer.status === 429) return refuse("rate");
  fullDay = dayNumber();
  return refuse("full");
}

const isSameHost = (origin: string, url: string) =>
  URL.canParse(origin) && new URL(origin).host === new URL(url).host;

/** Says no without the hub, in the way the apps understand. */
function refuse(why: Refusal): Response {
  const [client, ws] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
  ws.accept();
  ws.send(JSON.stringify({ t: "refused", why } satisfies FromRelay));
  ws.close(CLOSED.refused, why);
  return new Response(null, { status: 101, webSocket: client });
}
