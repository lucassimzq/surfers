// Every dialog's backdrop takes this ref. While one is on screen, <html> has .dialog-open, which hides the scroll
// bars behind dialogs (styles.css). The rule used to be `.app:has(.backdrop) …`: with :has(), Chromium (the Windows
// app) works out the style of the whole window again on every element added anywhere, 4 ms a time against 0.5 ms
// with a class, so every streamed paragraph, toast and menu paid for it.
let open = 0;

export function backdropRef(el: HTMLElement | null): void {
  open = Math.max(0, open + (el ? 1 : -1));
  document.documentElement.classList.toggle('dialog-open', open > 0);
}
