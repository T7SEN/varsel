// Varsel's own mode icons, all drawn on a 48 by 48 grid.

import type { ReactNode } from "react";

const TEAL = "#6fe6d9";
const WHITE = "#f4f7fa";
const GOLD = "#ffc978";
const DARK = "#06202a";

interface Look {
  /** The outline. */
  line: string;
  /** The land inside it. */
  land: string;
  road: string;
}

const PLAIN: Look = { line: TEAL, land: "#1f6f74", road: "#3aa39e" };
const CHOSEN: Look = { line: WHITE, land: "#45cfc3", road: TEAL };

const MAP = "M12 4H41a3 3 0 0 1 3 3V36L36 44H7a3 3 0 0 1-3-3V12Z";
const BRIDGE = "M27 4H41a3 3 0 0 1 3 3V21L21 44H7a3 3 0 0 1-3-3V27Z";
const SQUARE = "M7 4H41a3 3 0 0 1 3 3V41a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z";

const frame = (shape: string, line: string) => (
  <path d={shape} fill={DARK} stroke={line} strokeWidth="2" />
);

/** The two halves of the map, with the river between them. */
const rift = ({ land }: Look, right = land) => (
  <>
    <path d="M14 9H33L9 33V14Z" fill={land} />
    <path d="M39 15V34L34 39H15Z" fill={right} />
  </>
);

/** The edges of the bridge in ARAM. */
const rails = ({ land }: Look) => (
  <path d="M29 9H34L9 34V29ZM39 14V19L19 39H14Z" fill={land} />
);

const gem = (x: number, y: number, size: number) => (
  <path
    d={`M${x} ${y - size} ${x + size} ${y} ${x} ${y + size} ${x - size} ${y}Z`}
    fill={GOLD}
    stroke={DARK}
    strokeWidth="2"
  />
);

const ARROWS = "M13 14 23 24 13 34M25 14 35 24 25 34";

const ART = {
  rift: (look) => (
    <>
      {frame(MAP, look.line)}
      {rift(look)}
    </>
  ),
  swift: (look) => (
    <>
      {frame(MAP, look.line)}
      {rift(look)}
      <path d={ARROWS} fill="none" stroke={DARK} strokeWidth="8" />
      <path d={ARROWS} fill="none" stroke={WHITE} strokeWidth="4" />
    </>
  ),
  draft: (look) => (
    <>
      {frame(MAP, look.line)}
      {rift(look, WHITE)}
    </>
  ),
  solo: (look) => (
    <>
      {frame(MAP, look.line)}
      {rift(look)}
      {gem(24, 24, 11)}
    </>
  ),
  flex: (look) => (
    <>
      {frame(MAP, look.line)}
      {rift(look)}
      {gem(14.5, 14.5, 6.5)}
      {gem(24, 24, 6.5)}
      {gem(33.5, 33.5, 6.5)}
    </>
  ),
  bridge: (look) => (
    <>
      {frame(BRIDGE, look.line)}
      {rails(look)}
    </>
  ),
  aram: (look) => (
    <>
      {frame(BRIDGE, look.line)}
      {rails(look)}
      <path d="M16 32 32 16" stroke={WHITE} strokeWidth="3" strokeLinecap="round" />
    </>
  ),
  mayhem: (look) => (
    <>
      {frame(BRIDGE, look.line)}
      {rails(look)}
      <path d="M28 9 14 26H22L19 39 34 21H26Z" fill={GOLD} stroke={DARK} strokeWidth="2" />
    </>
  ),
  classic: ({ line, road }) => (
    <>
      {frame(SQUARE, line)}
      <path
        d="M12 36V15a3 3 0 0 1 3-3H36M12 36H33a3 3 0 0 0 3-3V12M12 36 36 12"
        fill="none"
        stroke={road}
        strokeWidth="3"
      />
      <circle cx="12" cy="36" r="4" fill={WHITE} />
      <circle cx="36" cy="12" r="4" fill={GOLD} />
    </>
  ),
  arena: ({ line, land }) => (
    <>
      <path
        d="M24 1 30 9H18ZM24 47 18 39H30ZM1 24 9 18V30ZM47 24 39 30V18Z"
        fill={GOLD}
      />
      <circle cx="24" cy="24" r="16.5" fill={DARK} stroke={line} strokeWidth="2" />
      <circle cx="24" cy="24" r="9.5" fill={land} stroke={WHITE} strokeWidth="2.5" />
    </>
  ),
  other: ({ line }) => (
    <>
      {frame(SQUARE, line)}
      {gem(24, 24, 11)}
    </>
  ),
} satisfies Record<string, (look: Look) => ReactNode>;

export type ModeArt = keyof typeof ART;

interface ModeIconProps {
  art: ModeArt;
  chosen: boolean;
  size?: number;
}

export const ModeIcon = ({ art, chosen, size = 44 }: ModeIconProps) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 48 48"
    strokeLinejoin="round"
    aria-hidden="true"
    className="flex-none"
  >
    {ART[art](chosen ? CHOSEN : PLAIN)}
  </svg>
);
