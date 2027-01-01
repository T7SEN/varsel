/**
 * Moves a value to its goal in `seconds`, and gives back the value and its speed. It starts as
 * gently as it stops, and can get a new goal on the way without a jump.
 */
export function ease(
  value: number,
  speed: number,
  goal: number,
  rate: number,
  seconds: number,
): [value: number, speed: number] {
  const away = value - goal;
  const push = (speed + rate * away) * seconds;
  const left = Math.exp(-rate * seconds);
  return [goal + (away + push) * left, (speed - rate * push) * left];
}
