/** A time, or digits that come in one by one. Only what changes moves. */
export const Ticking = ({ text }: { text: string }) =>
  [...text].map((digit, place) => (
    // Counted from the right, so the seconds stay the seconds when the minutes get longer.
    <i key={`${text.length - place} ${digit}`} className="tick">
      {digit}
    </i>
  ));
