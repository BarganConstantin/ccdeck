// The desktop app's window control, as its preload offers it (internal #207).
//
// Present in the app's windows, main and detached alike, and absent in a
// browser, where a detached window is a pop-up this page opened itself. Every
// caller asks `desktopWindows()` and falls back to the browser's way on null.
export interface CcdeckWindows {
  /** Open detached window `id` (URL `${origin}/#window=${id}`). `at` is the
   *  screen point its top-left goes near (DIP); left out, the cursor's. `size`
   *  is the inner size wanted. Resolves false at the cap (3) or for a bad id. */
  open(id: string, at?: { x: number; y: number }, size?: { width: number; height: number }): Promise<boolean>;
  /** Bring window `id` ("main" for the main window) forward. */
  focus(id: string): Promise<boolean>;
  /** The detached windows open now or being restored at start. */
  list(): Promise<string[]>;
  /** From a detached window: close it as a user close ("back" brings the main window forward). */
  close(intent: "back" | "close"): Promise<void>;
  /** The main window: told a detached window's id after the user closed it (not on
   *  quit), and whether it was a Back to ccdeck or a close. Called from the page's
   *  start for what happened before anyone listened. */
  onClosed(cb: (id: string, intent?: "back" | "close") => void): () => void;
}

declare global {
  interface Window { ccdeckWindows?: CcdeckWindows }
}

export function desktopWindows(): CcdeckWindows | null {
  if (typeof window === "undefined") return null;
  const w = window.ccdeckWindows;
  return w && typeof w.open === "function" && typeof w.list === "function" ? w : null;
}
