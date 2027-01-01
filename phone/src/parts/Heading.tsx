import type { ReactNode } from "react";

export const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className="px-0.5 pt-6 pb-2.25 font-bold text-gold">{children}</h2>
);
