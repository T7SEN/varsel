// Varsel's own icons, all drawn on a 24 by 24 grid.

import type { ReactNode } from "react";

interface IconProps {
  size?: number;
  className?: string;
}

const icon = (drawing: ReactNode) =>
  function Icon({ size = 27, className = "" }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={`flex-none ${className}`}
      >
        {drawing}
      </svg>
    );
  };

const person = (
  <>
    <circle cx="9.5" cy="8" r="3.7" />
    <path d="M3 20c.2-4 2.6-6 6.5-6s6.3 2 6.5 6" />
  </>
);

export const AddPerson = icon(
  <>
    {person}
    <path d="M18.5 8.5v6M15.5 11.5h6" />
  </>,
);
export const Add = icon(<path d="M12 5v14M5 12h14" />);
export const Again = icon(
  <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9M19.5 4.5V9H15" />,
);
export const Arrow = icon(<path d="M5 12h14M13 6l6 6-6 6" />);
export const Back = icon(<path d="M14.5 5.5 8 12l6.5 6.5" />);
export const Bell = icon(<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4ZM10 21h4" />);
export const BellOff = icon(
  <path d="M8.5 6a6 6 0 0 1 9.5 5v3M6.3 9.2A6 6 0 0 0 6 11v5l-2 2h10M10 21h4M3.5 3.5l17 17" />,
);
export const Check = icon(<path pathLength="1" d="M5 12.5 10 17.5 19.5 7" />);
export const Clock = icon(
  <>
    <path d="M12 7v5l3 2" />
    <circle cx="12" cy="12" r="8.5" />
  </>,
);
export const Computer = icon(
  <>
    <rect x="3" y="4.5" width="18" height="12" rx="2.5" />
    <path d="M12 16.5V20M8 20h8" />
  </>,
);
export const Copy = icon(<path d="M9 9h11v11H9zM15 9V4H4v11h5" />);
export const Crown = icon(
  <>
    <path
      fill="currentColor"
      fillOpacity=".25"
      d="M5 16 3.5 7.5 8.5 11 12 5l3.5 6 5-3.5L19 16Z"
    />
    <path d="M5.5 19.5h13" />
  </>,
);
export const Cross = icon(<path d="M6 6l12 12M18 6 6 18" />);
export const Down = icon(<path d="M7 10l5 5 5-5" />);
export const Eye = icon(
  <>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="3" />
  </>,
);
export const KickPerson = icon(
  <>
    {person}
    <path d="m16.5 9.5 4.5 4.5M21 9.5 16.5 14" />
  </>,
);
export const Leave = icon(<path d="M13 4H5v16h8M10 12h11M17 8l4 4-4 4" />);
export const Lock = icon(<path d="M5.5 11h13v9h-13ZM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />);
export const Next = icon(<path d="M10 7l5 5-5 5" />);
export const NoCamera = icon(
  <path d="M4 4l16 16M9.5 6l1-1.5h3l2 2.5H19a2 2 0 0 1 2 2v8M17.5 19.5H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1M9.5 11a3.5 3.5 0 0 0 5 5" />,
);
export const NoWifi = icon(
  <path d="M4 4l16 16M8.5 15.5a5 5 0 0 1 6.5-.4M5.3 12.2a9.5 9.5 0 0 1 4-2.3M13.5 9.7a9.5 9.5 0 0 1 5.2 2.5M2.5 8.7a14 14 0 0 1 4-2.6M11 5.1a14 14 0 0 1 10.5 3.6M12 19h.01" />,
);
export const OpenLock = icon(
  <path d="M5.5 11h13v9h-13ZM8.5 11V7.5a3.5 3.5 0 0 1 6.8-1.1" />,
);
export const Page = icon(<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6" />);
export const People = icon(
  <>
    <circle cx="9" cy="8.5" r="3.4" />
    <path d="M2.8 19.5c.2-3.8 2.5-5.5 6.2-5.500s6 1.7 6.2 5.500M15.5 5.300a3.4 3.4 0 0 1 0 6.400M17.8 14.300c2.2.6 3.3 2.3 3.4 5.2" />
  </>,
);
export const Person = icon(
  <>
    <circle cx="12" cy="8" r="3.9" />
    <path d="M4.5 20c.3-4.2 3-6.2 7.5-6.2s7.2 2 7.5 6.2" />
  </>,
);
export const PersonInvites = icon(
  <>
    {person}
    <path d="M15.5 11.5H22M19.5 9l2.5 2.5-2.5 2.5" />
  </>,
);
export const Save = icon(<path d="M12 4v11M7 10.5l5 5 5-5M4 20h16" />);
export const ScanCode = icon(
  <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M8 12h8" />,
);
export const Search = icon(
  <>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5" />
  </>,
);
export const Share = icon(<path d="M12 15V3M7.5 7 12 3l4.5 4M6 11H5v10h14V11h-1" />);
export const Sliders = icon(
  <>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </>,
);
export const Pencil = icon(<path d="M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19ZM13.5 7l3.5 3.5" />);
export const Sort = icon(<path d="M5 7h14M5 12h9M5 17h5" />);
export const Star = icon(<path d="m12 3.5 2.7 5.5 6 .9-4.35 4.25 1 6L12 17.3l-5.35 2.85 1-6L3.3 9.9l6-.9Z" />);
export const FullStar = icon(
  <path
    fill="currentColor"
    d="m12 3.5 2.7 5.5 6 .9-4.35 4.25 1 6L12 17.3l-5.35 2.85 1-6L3.3 9.9l6-.9Z"
  />,
);
export const Swap = icon(<path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" />);
export const Trash = icon(
  <path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10.5 11v5M13.5 11v5" />,
);
export const Warning = icon(<path d="M12 4 21 19.5H3ZM12 10v4M12 16.8v.2" />);
