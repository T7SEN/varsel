import {
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Ask, sendCommand } from "../connection/commands";
import { currentTitle, sheetLeaves } from "../motion";
import { holdUpdate } from "../updates";
import { useBack } from "./back";
import { Button } from "./Button";
import { Spinner } from "./Card";
import { useStill } from "./guard";
import { Back, Cross } from "./icons";
import { useTap } from "./Problem";

/** How far a finger has to pull a sheet down to close it. */
const PULL = 70;

interface SheetProps {
  title: string;
  /** Next to the title. */
  picture?: ReactNode;
  /** Below the title. */
  under?: ReactNode;
  /** Nearly as tall as the screen, with a list that scrolls inside it. */
  tall?: boolean;
  /** Leaves what has `data-above` in view, such as the clock of a turn. */
  below?: boolean;
  /** For what opened inside the sheet. It takes the place of Close. */
  onBack?: (() => void) | undefined;
  /** What shows in place of the title. */
  head?: ReactNode;
  onClose: () => void;
  /** Closing it with `close` gives the focus back to what opened it. */
  children: (close: () => void) => ReactNode;
}

/** Comes up over the bottom of the screen. A tap outside closes it, and so does Escape. */
export function Sheet(props: SheetProps) {
  const { title, picture, under, tall, below, onBack, head, onClose, children } = props;
  const sheet = useRef<HTMLDialogElement>(null);
  const leave = () => sheet.current?.open && sheetLeaves(sheet.current);
  const close = () => {
    leave();
    sheet.current?.close();
  };
  const still = useStill(title);
  const pull = usePull(sheet, close);
  useBack(onBack ?? close);
  useEffect(holdUpdate, []);
  useKeyboard(sheet, tall);
  // It can also go away by itself, such as when the lobby is full.
  useLayoutEffect(() => () => void leave(), []);
  useLayoutEffect(() => {
    const above = below && document.querySelector("[data-above]")?.getBoundingClientRect().bottom;
    if (above) sheet.current?.style.setProperty("--above", `${Math.max(0, Math.round(above))}px`);
  }, [below]);
  useEffect(() => {
    if (!sheet.current?.open) sheet.current?.showModal();
    // Another question in the same sheet has to be read out too.
    sheet.current?.querySelector<HTMLElement>("h2[tabindex]")?.focus();
  }, [title]);
  useEffect(
    () => () => {
      // What opened it can be gone too, such as a player who was kicked.
      if (document.activeElement !== document.body) return;
      currentTitle()?.focus({ preventScroll: true });
    },
    [],
  );
  return (
    <dialog
      ref={sheet}
      className={`sheet ${tall ? "sheet-tall" : ""} ${below ? "sheet-below" : ""}`}
      aria-label={title}
      // Escape closes it without asking. React also tells it about a question that opened on it.
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        if (!onBack) return leave();
        event.preventDefault();
        onBack();
      }}
      onClose={(event) => event.target === event.currentTarget && onClose()}
      onClickCapture={still}
      onClick={(tapped) => tapped.target === tapped.currentTarget && close()}
    >
      <div className="sheet-inside">
        <div className="sheet-head" {...pull}>
          {onBack && (
            <button type="button" className="icon-button back" aria-label="Back" onClick={onBack}>
              <Back size={23} />
            </button>
          )}
          {picture}
          <div className="min-w-0 flex-1">
            <h2 key={title} tabIndex={-1} className="sheet-title">
              {head || title}
            </h2>
            {under}
          </div>
          {!onBack && (
            <button type="button" className="icon-button" aria-label="Close" onClick={close}>
              <Cross size={21} />
            </button>
          )}
        </div>
        {children(close)}
      </div>
    </dialog>
  );
}

/** Tells the list in a tall sheet how much of it is behind the keyboard. */
function useKeyboard(sheet: RefObject<HTMLDialogElement | null>, tall = false) {
  useEffect(() => {
    const view = tall ? window.visualViewport : null;
    const fit = () => {
      const hidden = innerHeight - (view?.height ?? innerHeight);
      sheet.current?.style.setProperty("--keyboard", `${Math.max(0, Math.round(hidden))}px`);
    };
    view?.addEventListener("resize", fit);
    return () => view?.removeEventListener("resize", fit);
  }, [tall]);
}

/** Lets a finger pull the sheet down by its top. */
function usePull(sheet: RefObject<HTMLDialogElement | null>, close: () => void) {
  const from = useRef<number>(undefined);
  const move = (by: number) => {
    if (sheet.current) sheet.current.style.translate = by > 0 ? `0px ${by}px` : "";
  };
  const drop = () => {
    const translate = sheet.current?.style.translate;
    from.current = undefined;
    move(0);
    if (translate) sheet.current?.animate?.({ translate: [translate, "0px 0px"] }, 180);
  };
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      const { target, currentTarget, pointerId, clientY } = event;
      if (event.pointerType === "mouse" || (target as Element).closest("button")) return;
      currentTarget.setPointerCapture?.(pointerId);
      from.current = clientY;
    },
    onPointerMove({ clientY }: PointerEvent) {
      if (from.current !== undefined) move(clientY - from.current);
    },
    onPointerUp({ clientY }: PointerEvent) {
      if (from.current === undefined) return;
      if (clientY - from.current < PULL) return drop();
      from.current = undefined;
      close();
    },
    onPointerCancel: drop,
  };
}

interface QuestionProps {
  text: string;
  /** What is sent after a yes. */
  ask: Ask;
  yes: string;
  no: string;
  /** For what can't be taken back. */
  danger?: boolean;
  close: () => void;
}

/** What a sheet asks before something is sent. The screen behind it shows how it went. */
export function Question({ text, ask, yes, no, danger, close }: QuestionProps) {
  const [sent, setSent] = useState(false);
  const tap = useTap();
  const sending = tap?.phase === "sending";
  const mine = sending && tap.action === ask.action;
  useEffect(() => {
    if (sent && !mine) close();
  }, [sent, mine]);
  return (
    <>
      <p className="sheet-text">{text}</p>
      <div className="two-buttons">
        <Button look="quiet" onClick={close}>
          {no}
        </Button>
        <button
          type="button"
          className={`action ${danger ? "action-quiet action-danger" : "action-main"}`}
          disabled={sending}
          data-sending={mine || undefined}
          onClick={() => {
            sendCommand(ask);
            setSent(true);
          }}
        >
          {mine ? (
            <>
              <Spinner /> Sending
            </>
          ) : (
            yes
          )}
        </button>
      </div>
    </>
  );
}
