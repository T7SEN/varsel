import type { View } from "./pc";

type Light = "teal" | "gold" | "red" | "none";

/** The same as `Light::of` for the tray icon. */
function lightFor({ phase, relay }: View["status"]): Light {
  // Without League there's nothing to lose.
  if (phase === "leagueClosed") return "none";
  if (relay !== "connected") return "red";
  return phase === "matchFound" ? "gold" : "teal";
}

const COLORS = { teal: "#5fe3d4", gold: "#ffb84a", red: "#ff7a66" };
const BLADE = "M115.8 6 138.8 144.1 115.8 208 92.8 144.1Z";
const BROKEN = "M115.8 6 127.5 76H104.1ZM98.8 108H132.8L138.8 144.1 115.8 208 92.8 144.1Z";

export function Logo({ status }: { status: View["status"] }) {
  const light = lightFor(status);
  return (
    <svg
      width="23"
      height="23"
      viewBox="0 0 256 256"
      aria-hidden="true"
      data-light={light}
      className="-mt-1.5 flex-none"
    >
      <g fill="#f4f7fa" opacity={light === "none" ? 0.6 : 1}>
        <path d="M7.9 246 51.8 124 95.8 246Z" />
        <path d="M135.8 246 191.9 90 248.1 246Z" />
      </g>
      {light !== "none" && <path key={`${light === "red"}`} fill={COLORS[light]} d={light === "red" ? BROKEN : BLADE} />}
    </svg>
  );
}

/** The same in its own colors, for where it isn't a light. */
export const Mark = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" className="flex-none" aria-hidden="true">
    <path
      fill="#f4f7fa"
      d="M7.9 246 51.8 124 95.8 246ZM135.8 246 191.9 90 248.1 246Z"
    />
    <path fill={COLORS.teal} d={BLADE} />
  </svg>
);
