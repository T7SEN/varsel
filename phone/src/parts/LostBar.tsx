/** Takes the place of the buttons, because a tap would go nowhere. */
export function LostBar({ advice }: { advice: string }) {
  return (
    <div className="lost">
      <p role="alert">Lost connection to your PC</p>
      <small>{advice}</small>
    </div>
  );
}
