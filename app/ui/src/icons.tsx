// Varsel's own icons for the window, all drawn on a 24 by 24 grid.

import type { ReactNode } from "react";

interface IconProps {
  size?: number;
  className?: string;
}

const icon = (drawing: ReactNode) =>
  function Icon({ size = 18, className = "" }: IconProps) {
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
        className={`flex-none ${className}`}
        aria-hidden="true"
      >
        {typeof drawing === "string" ? <path d={drawing} /> : drawing}
      </svg>
    );
  };

const BELL = "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15ZM10 21h4";

export const Back = icon("M19 12H5M11 6l-6 6 6 6");
export const Bell = icon(BELL);
export const BellOff = icon(`${BELL}M4 4l16 16`);
export const Bin = icon("M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5");
export const Check = icon("M5 12.5 10 17.5 19.5 7");
export const Clock = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </>,
);
export const Code = icon("M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 5l-3 14");
export const Copy = icon("M9 9h11v11H9zM15 9V4H4v11h5");
export const Cross = icon("M6 6l12 12M18 6 6 18");
export const Dash = icon("M7 12h10");
export const Down = icon("M12 4.5v11M7.5 11l4.5 4.5 4.5-4.5M5 19.5h14");
export const Gamepad = icon(
  "M8 7h8a5 5 0 0 1 5 5.5c0 3-1 5-2.7 5-1.5 0-2-2-3.3-2H9c-1.3 0-1.8 2-3.3 2-1.7 0-2.7-2-2.7-5A5 5 0 0 1 8 7ZM8 10v3M6.5 11.5h3M15.5 10.5v.01M17.5 12.5v.01",
);
export const Info = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 8v.01" />
  </>,
);
export const Lock = icon(
  <>
    <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
    <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
  </>,
);
export const Out = icon("M7.5 16.5l9-9M9 7.5h7.5V15");
export const Paper = icon(
  "M7 3.5h7L18.5 8v12.5H7a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 7 3.5ZM14 3.5V8h4.5M9 12.5h6M9 16h6",
);
export const Pen = icon("M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19ZM13.5 7l3.5 3.5");
export const PhoneIcon = icon(
  <>
    <rect x="7" y="3" width="10" height="18" rx="2.5" />
    <path d="M11 18h2" />
  </>,
);
export const Plus = icon("M12 5v14M5 12h14");
export const Save = icon("M12 4v11M7 10.5l5 5 5-5M4 20h16");
export const Seat = icon(
  <>
    <circle cx="12" cy="8" r="3.7" />
    <path d="M5.5 20c.2-4 2.6-6 6.5-6s6.3 2 6.5 6" />
  </>,
);
export const Shield = icon(
  "M12 3.5 5 6v5.5c0 4.3 2.9 7.4 7 9 4.1-1.6 7-4.7 7-9V6ZM9 12l2.2 2.2L15.2 10",
);
export const Stack = icon("M12 4l8 4-8 4-8-4ZM4 12l8 4 8-4M4 16l8 4 8-4");
export const Star = icon(
  "M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8ZM19 17v3M17.5 18.5h3",
);
export const Turn = icon("M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9M19.5 4.5V9H15");
export const Warning = icon(
  "M12 8v5M12 16.5v.01M10.3 4.3 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z",
);
export const Zip = icon(
  "M4 8l1.5-3.5h13L20 8v10.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5ZM4 8h16M12 11v5M9.5 13.7 12 16.2l2.5-2.5",
);
