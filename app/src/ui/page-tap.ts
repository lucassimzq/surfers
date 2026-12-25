/**
 * Whether you pressed something inside a framed page a moment ago. A page can ask the window to send a message or to
 * open a link. Both happen in your name, so they take a press of yours in that page, not only the page's word for it.
 *
 * Browsers count a press for five seconds, in the frame and in the window around it. A page can't put the focus in its
 * own frame before you have pressed something there, so the focus being in the frame says where the press was.
 */
export function pressedIn(frame: HTMLIFrameElement | null | undefined): boolean {
  if (!frame || document.activeElement !== frame) return false;
  // Web views before macOS 13.3 can't say whether a press still counts. The focus has to do there.
  return navigator.userActivation ? navigator.userActivation.isActive : true;
}

/** What a page is told when it asks without a press. Pages are written by crew, so it says what to do. */
export const NEEDS_PRESS = 'Surfers sends a message for a page only when the owner presses something in it. Call it from a button.';
/** Messages one page can send in a row, so one press is one message. */
export const PAGE_MESSAGE_GAP_MS = 1000;
