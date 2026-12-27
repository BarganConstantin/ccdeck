// One "return" when the window comes back, however many parts of the page
// want to read something fresh then.
//
// A window that was covered, minimised or on another desktop fires `focus`
// and `visibilitychange` together, and a dozen hooks used to listen for one or
// both, each fetching and setting state in the same instant: the page froze
// for a moment right when somebody started to use it. Here the page has ONE
// pair of listeners. A return is counted once however many events announce it,
// and what is subscribed runs one after another, a short beat apart, what the
// reader sees first and background upkeep last. If the page is hidden again
// before the line is done, the rest waits for the next return.

/** What the reader sees first runs first; background upkeep runs last. */
export const RETURN_ORDER = {
  titles: 10,
  shellRows: 20,
  devices: 30,
  quota: 40,
  system: 50,
  accounts: 60,
  providerStatus: 70,
  muted: 80,
  heldDeliver: 85,
  usageRange: 90,
  version: 100,
  integrations: 110,
  presence: 120,
} as const;

/** The gap between two subscribers of one return. */
export const RETURN_SPACING_MS = 100;
/** Events this soon after a return began are the same return. */
export const RETURN_COALESCE_MS = 500;

export interface PageReturnOptions {
  /** Lower runs first; equal orders run in the order they subscribed. */
  order?: number;
  /** Run only when the page was hidden since the last return, not when the
   *  window merely took focus again. */
  afterHidden?: boolean;
}

interface Sub { run: () => void; order: number; afterHidden: boolean; seq: number }

const subs = new Set<Sub>();
let seq = 0;
let installed = false;
let wasHidden = false;
let settling = false;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let queue: Sub[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

/** Time and timers, replaceable by a test. */
const clock = {
  after: (fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms),
  cancel: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
};

function cancelRest() {
  settling = false;
  if (settleTimer !== undefined) clock.cancel(settleTimer);
  settleTimer = undefined;
  queue = [];
  if (timer !== undefined) clock.cancel(timer);
  timer = undefined;
}

function step() {
  timer = undefined;
  if (document.visibilityState === "hidden") { cancelRest(); return; }
  const next = queue.shift();
  if (!next) return;
  if (subs.has(next)) {
    try { next.run(); } catch (e) { queueMicrotask(() => { throw e; }); }
  }
  if (queue.length) timer = clock.after(step, RETURN_SPACING_MS);
}

function begin() {
  const fromHidden = wasHidden;
  wasHidden = false;
  // Two parts of the page that hand in the same function (two readers of one
  // store) ask for one read, not two a beat apart.
  const seen = new Set<() => void>();
  const list = [...subs]
    .filter(s => fromHidden || !s.afterHidden)
    .sort((a, b) => a.order - b.order || a.seq - b.seq)
    .filter(s => !seen.has(s.run) && (seen.add(s.run), true));
  if (!list.length) return;
  queue = list;
  timer = clock.after(step, 0);
}

function arrived() {
  if (document.visibilityState === "hidden") return;
  // The same return, announced a second time (focus after visibilitychange).
  if (timer !== undefined || settling) return;
  settling = true;
  settleTimer = clock.after(() => { settling = false; settleTimer = undefined; }, RETURN_COALESCE_MS);
  begin();
}

function onVisibility() {
  if (document.visibilityState === "hidden") {
    wasHidden = true;
    cancelRest();
    return;
  }
  // The page can only be shown after it was hidden.
  wasHidden = true;
  arrived();
}

function install() {
  if (installed || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  installed = true;
  wasHidden = document.visibilityState === "hidden";
  // A render without a window (the suite's stand-ins) has no focus to hear.
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("focus", arrived);
  document.addEventListener("visibilitychange", onVisibility);
}

function uninstall() {
  if (!installed) return;
  installed = false;
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("focus", arrived);
  if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
  cancelRest();
}

/** Run `run` when the window comes back, in line with everything else that
 *  asked to. Returns the way to stop asking. */
export function onPageReturn(run: () => void, opts: PageReturnOptions = {}): () => void {
  const sub: Sub = { run, order: opts.order ?? 1000, afterHidden: opts.afterHidden === true, seq: seq++ };
  subs.add(sub);
  install();
  return () => {
    if (!subs.delete(sub)) return;
    if (subs.size === 0) uninstall();
  };
}

/** Whether `run` waits its turn in the return under way. A poll that fires
 *  in that moment (a timer held back while the page was hidden fires the
 *  instant it is shown) leaves the read to the return, which comes within the
 *  second, instead of asking twice. */
export function returnQueued(run: () => void): boolean {
  return queue.some(s => s.run === run);
}

/** Tests only: replace the timers, or (no argument) restore them and forget
 *  every subscriber. */
export function resetPageReturnForTest(fake?: { after?: typeof clock.after; cancel?: typeof clock.cancel }) {
  subs.clear();
  uninstall();
  wasHidden = false;
  clock.after = fake?.after ?? ((fn, ms) => setTimeout(fn, ms));
  clock.cancel = fake?.cancel ?? (id => clearTimeout(id));
}
