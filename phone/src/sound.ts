// The sound for a match that is found while the app is open. When it's closed, the alert rings.

let context: AudioContext | undefined;
let sound: AudioBuffer | undefined;
let loading = false;
/** The last match it rang for. */
let rang = "";
/** If the phone needs longer than this to give the sound back, it would only startle. */
const LATE = 1000;

/** Browsers only play sound after a tap, so the first one gets it ready. */
export function unlockSound() {
  const unlock = () => {
    if (!window.AudioContext) return;
    context ??= new AudioContext();
    if (!sound && !loading) void load(context);
    // An iPhone also stops it, for example during a call.
    if (context.state !== "running") void context.resume().catch(() => {});
  };
  addEventListener("pointerup", unlock);
  addEventListener("keydown", unlock);
}

async function load(context: AudioContext) {
  loading = true;
  try {
    const file = await fetch("/match.mp3");
    sound = await context.decodeAudioData(await file.arrayBuffer());
  } catch {
    // Without it, the screen still shows the match. The next tap tries again.
  }
  loading = false;
}

/** Rings once for each match. Call what it returns to stop the sound. */
export function ring(moment: string): () => void {
  const again = moment === rang;
  rang = moment;
  if (again || !context || !sound || document.visibilityState !== "visible") return () => {};
  const [player, buffer, start] = [context, sound, performance.now()];
  let source: AudioBufferSourceNode | undefined;
  let over = false;
  const stop = () => {
    over = true;
    source?.stop();
    document.removeEventListener("visibilitychange", stop);
  };
  const play = () => {
    if (over || performance.now() - start > LATE) return;
    source = player.createBufferSource();
    source.buffer = buffer;
    source.connect(player.destination);
    source.start();
  };
  document.addEventListener("visibilitychange", stop);
  if (player.state === "running") play();
  // During a call, for example, the phone keeps the sound for itself.
  else void player.resume().then(play, () => {});
  return stop;
}
