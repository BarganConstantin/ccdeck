// #612 and #613: two ways the canvas paid for the same value over and over.
//
// #612. `useRef(initialValue)` evaluates its argument on EVERY render — React
// keeps the first result and throws the rest away. Four of `Inner`'s refs were
// seeded with real work, so on every render of the canvas the deck did two
// `localStorage.getItem`s, two `JSON.parse`s, built three Maps and a Set, and
// ran a `positions × pins` scan, and then discarded all of it. `Inner` renders
// at least four times a second from an unconditional `setNow` tick, up to ~25
// under a tool storm, and once per pointer move through a drag — the same drag
// that is rewriting the layout being re-read.
//
// #613. `<MiniMap>` was handed a fresh `nodeColor` arrow and a fresh `style`
// object on every render. Both of @reactflow/minimap's components are wrapped
// in `memo`, so new identities meant the memo never bailed, and the re-render
// underneath called `nodeColor(node)` once per node — reaching
// `getComputedStyle(document.documentElement)` each time, for four values that
// only change when the theme flips.
//
// Measured on a 44-node board before the fix: 4 renders/s idle, and per render
// one `loadLayout`, one `loadDismissedSummaries`, two Map rebuilds and 84
// `getComputedStyle` calls. After: zero of each on the render path, and seven
// `getComputedStyle` calls per theme flip.
//
// WHAT THIS FILE CAN AND CANNOT CATCH. There is no DOM in this suite and
// nothing here renders React, so "how many times did that run per render" is
// not observable. Two things are, and this file does both:
//
//   * the pure derivations the fix moved out of App.tsx — restoreLayout's
//     linearity is asserted by COUNTING the reads it makes of its input
//     through a Proxy, which is deterministic and not a timing test, and the
//     palette's read-once/compare/lookup contract is asserted directly;
//   * the shape of the call sites, read as source text, the way
//     panel-memo-revision.test.ts and dead-css.test.ts already read source for
//     invariants with no runtime to assert against.
//
// It cannot catch a regression that keeps these shapes and reintroduces the
// cost some other way — a new `getComputedStyle` caller on the render path
// under a different name, or a fifth seed written as `useMemo(..., [])` that
// recomputes for a reason nobody expected. It also cannot see the theme flip
// still repainting the minimap, which is the one thing about #613 that must be
// checked by eye; the palette contract below is as close as this gets.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { restoreLayout, type StoredLayout } from "../stored-layout";
import { CANVAS_TOKENS, paletteReader, readPalette, samePalette, type Palette } from "../palette";
import { minimapNodeColor, SESSION_GROUP_TYPE } from "../minimap";
import { TERMINAL_TOKENS } from "../terminal-palette";
import { TERMINAL_FONT_TOKEN } from "../use-terminal-session";
import { clientSources } from "./client-source";

// ---------------------------------------------------------------------------
// #612, the half that is a fact about an algorithm.

/** A stored arrangement of `n` nodes, `pinnedCount` of them placed by hand. */
function board(n: number, pinnedCount: number): StoredLayout {
  const positions: StoredLayout["positions"] = [];
  for (let i = 0; i < n; i++) positions.push([`agent-${i}`, { x: i * 10, y: i * 4 }]);
  return { positions, pins: positions.slice(0, pinnedCount).map(([id]) => id) };
}

/**
 * The same board, with every read of `pins` counted.
 *
 * `new Set(pins)` walks the array once — one [[Get]] per index. `pins.includes(id)`
 * walks it once PER position. So the count separates the two implementations
 * exactly, with no clock involved and no flakiness on a loaded CI box.
 */
function countingPins(stored: StoredLayout): { layout: StoredLayout; reads: () => number } {
  let reads = 0;
  const pins = new Proxy(stored.pins, {
    get(target, prop, recv) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) reads++;
      return Reflect.get(target, prop, recv);
    },
  });
  return { layout: { positions: stored.positions, pins }, reads: () => reads };
}

describe("restoreLayout splits a stored board without rescanning the pins", () => {
  it("keeps every stored position and pins exactly the ones that were pinned", () => {
    const { positions, pinned } = restoreLayout(board(6, 2));
    expect([...positions.keys()]).toEqual(["agent-0", "agent-1", "agent-2", "agent-3", "agent-4", "agent-5"]);
    expect([...pinned.keys()]).toEqual(["agent-0", "agent-1"]);
    // Same points, not copies of them: the canvas mutates these maps in place.
    expect(pinned.get("agent-1")).toBe(positions.get("agent-1"));
  });

  it("ignores a pin for a node that has no stored position", () => {
    const stored = board(3, 0);
    stored.pins = ["agent-1", "agent-does-not-exist"];
    const { pinned } = restoreLayout(stored);
    expect([...pinned.keys()]).toEqual(["agent-1"]);
  });

  it("reads the pin list once per pin, not once per pin per position", () => {
    // 200 positions, all of them pinned. A Set costs 200 reads. The
    // `pins.includes(id)` filter this replaced costs up to 200 × 200 = 40,000,
    // and 20,100 on average — every one of them a string comparison, on every
    // render.
    const n = 200;
    const { layout, reads } = countingPins(board(n, n));
    restoreLayout(layout);
    expect(reads()).toBeLessThanOrEqual(n + 1);
  });

  it("stays linear as the board grows, which is what quadratic would not", () => {
    // Doubling the board doubles the reads. Under `includes` it quadrupled
    // them, so this comparison fails on the old shape however the constant
    // factors land.
    const small = countingPins(board(100, 100));
    restoreLayout(small.layout);
    const large = countingPins(board(200, 200));
    restoreLayout(large.layout);
    expect(large.reads()).toBeLessThan(small.reads() * 3);
  });

  it("answers an empty board with two empty maps", () => {
    const { positions, pinned } = restoreLayout({ positions: [], pins: [] });
    expect(positions.size).toBe(0);
    expect(pinned.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// #613, the half that is a fact about the palette.

/** A `cssVar` that answers from a table and records what it was asked. */
function reader(table: Record<string, string>): { cssVar: (n: string) => string; asked: string[] } {
  const asked: string[] = [];
  return { cssVar: (name: string) => { asked.push(name); return table[name] ?? ""; }, asked };
}

/** The terminal stage's half of the snapshot (terminal-palette.ts): the inks
 *  and the usage hues xterm paints with, and the mono stack it draws in. The
 *  font is the same in both themes, which is why it is the one token below
 *  that a theme flip leaves alone. */
const MONO = "ui-monospace, SFMono-Regular, Menlo, \"Cascadia Mono\", Consolas, \"DejaVu Sans Mono\", \"Liberation Mono\", monospace";
const DARK: Record<string, string> = {
  "--err": "#f87171", "--inflight": "#f0abfc", "--ok": "#86efac", "--warn": "#fcd34d", "--muted": "#7e828c",
  "--grid-line": "#1a1d24", "--minimap-mask": "rgba(11,12,16,.85)",
  "--panel": "#14161b", "--line": "#1f2229",
  "--accent": "#7dd3fc", "--text-dim": "#7e828c", "--bg": "#0b0c10",
  "--text": "#d8dae0", "--text-secondary": "#9aa0ab", "--muted": "#7e828c", "--accent-dim": "#38bdf850",
  // As a browser hands a custom property back: var() filled in, the mix left unworked.
  "--sunken": "color-mix(in srgb, #0b0c10 90%, #000000)",
  "--cat-shell": "#fcd34d", "--cat-agent": "#f9a8d4", "--cat-web": "#67e8f9",
  "--usage-indigo": "#a5b4fc", "--usage-pink": "#f9a8d4", "--usage-cyan": "#67e8f9",
  "--usage-lime": "#bef264", "--usage-orange": "#fdba74", "--usage-purple": "#c4b5fd",
  "--font-mono": MONO,
};
const LIGHT: Record<string, string> = {
  "--err": "#b91c1c", "--inflight": "#7e22ce", "--ok": "#157a3a", "--warn": "#ad4e08", "--muted": "#4a5260",
  "--grid-line": "#d0d5dd", "--minimap-mask": "rgba(238,241,246,.85)",
  "--panel": "#ffffff", "--line": "#c8cdd6",
  "--accent": "#0369a1", "--text-dim": "#5b5f68", "--bg": "#eef1f6",
  "--text": "#0d1117", "--text-secondary": "#303845", "--muted": "#4a5260", "--accent-dim": "rgba(3,105,161,0.22)",
  "--sunken": "color-mix(in srgb, #ffffff 98.5%, #0d1117)",
  "--cat-shell": "#b45309", "--cat-agent": "#a21caf", "--cat-web": "#0e7490",
  "--usage-indigo": "#3730a3", "--usage-pink": "#be185d", "--usage-cyan": "#0e7490",
  "--usage-lime": "#4d7c0f", "--usage-orange": "#7c2d12", "--usage-purple": "#4c1d95",
  "--font-mono": MONO,
};

describe("the canvas palette is read once per theme", () => {
  it("asks for every token it declares, exactly once each", () => {
    const { cssVar, asked } = reader(DARK);
    const palette = readPalette(cssVar);
    expect(asked).toEqual([...CANVAS_TOKENS]);
    for (const token of CANVAS_TOKENS) expect(palette[token]).toBe(DARK[token]);
  });

  it("covers every token the canvas actually paints with", () => {
    // Derived from the palette rather than from a list: a token added to
    // CANVAS_TOKENS without a consumer, or a consumer added without a token,
    // is what this is guarding. The three minimap fills are checked through
    // minimapNodeColor itself below.
    expect(new Set(CANVAS_TOKENS).size).toBe(CANVAS_TOKENS.length);
    // WatchRadar paints its sweep, blips and labels from the last two — the
    // reason they joined the list rather than being read off the sheet per
    // frame, which is what this whole file is about.
    for (const token of ["--err", "--inflight", "--ok", "--warn", "--muted", "--grid-line", "--minimap-mask", "--panel", "--line",
                         // `--bg` is the GROUND, and the radar needs it because
                         // alpha is contrast against the ground: the same 26%
                         // accent wash is a beam over #0b0c10 and almost
                         // nothing over white.
                         "--accent", "--text-dim", "--bg"]) {
      expect(CANVAS_TOKENS as readonly string[]).toContain(token);
    }
  });

  it("carries every token the terminal stage reads, so xterm is never handed an empty colour", () => {
    // The stage builds xterm's theme from this snapshot (paletteReader over
    // the palette), and a token missing here answers "" — which terminalTheme
    // reads as "no colour", leaving xterm on its own black default: the black
    // box over a light deck the palette work exists to prevent.
    for (const token of [...TERMINAL_TOKENS, TERMINAL_FONT_TOKEN]) {
      expect(CANVAS_TOKENS as readonly string[], token).toContain(token);
      expect(DARK[token], `the dark table has no ${token}`).toBeTruthy();
      expect(LIGHT[token], `the light table has no ${token}`).toBeTruthy();
    }
  });

  it("hands minimapNodeColor a lookup, so a node costs no document read", () => {
    const palette = readPalette(reader(DARK).cssVar);
    const { cssVar, asked } = reader(DARK);
    // The live reader is handed over once, to build the palette. Painting 500
    // nodes out of it must not reach for it again.
    const token = paletteReader(palette);
    for (let i = 0; i < 500; i++) {
      expect(minimapNodeColor({ type: "agent", data: { state: "active" } }, token)).toBe(DARK["--inflight"]);
    }
    expect(asked).toEqual([]);
    expect(cssVar).toBeTypeOf("function");
  });

  it("paints each agent state from the palette and the handles from nothing", () => {
    const token = paletteReader(readPalette(reader(LIGHT).cssVar));
    expect(minimapNodeColor({ type: "agent", data: { state: "err" } }, token)).toBe(LIGHT["--err"]);
    expect(minimapNodeColor({ type: "agent", data: { state: "active" } }, token)).toBe(LIGHT["--inflight"]);
    expect(minimapNodeColor({ type: "agent", data: { state: "done" } }, token)).toBe(LIGHT["--ok"]);
    expect(minimapNodeColor({ type: SESSION_GROUP_TYPE }, token)).toBe("transparent");
  });

  it("paints the blocked session and the recap note from the palette, never from nothing", () => {
    // An empty fill is not "no colour": SVG paints it black. Both used to read
    // tokens the palette did not carry.
    const token = paletteReader(readPalette(reader(LIGHT).cssVar));
    expect(minimapNodeColor({ type: "agent", data: { state: "active", waiting: { kind: "permission" } } as never }, token)).toBe(LIGHT["--warn"]);
    expect(minimapNodeColor({ type: "recapNote" }, token)).toBe(LIGHT["--muted"]);
  });

  it("answers a token nobody declared with the empty string, like cssVar does", () => {
    const token = paletteReader(readPalette(reader(LIGHT).cssVar));
    expect(token("--not-a-token")).toBe("");
  });

  it("sees a theme flip, which is the only thing allowed to rebuild the props", () => {
    // The whole fix rests on this comparison: if it ever said two different
    // themes were the same palette, the minimap and the grid would keep the
    // old colours after a toggle — worse than the cost being fixed.
    const dark = readPalette(reader(DARK).cssVar);
    const light = readPalette(reader(LIGHT).cssVar);
    expect(samePalette(dark, light)).toBe(false);
    expect(samePalette(light, dark)).toBe(false);
    for (const token of CANVAS_TOKENS) {
      // And on every token individually, so a flip that moved only one of them
      // is still a flip.
      const nudged: Palette = { ...dark, [token]: "#000000" };
      expect(samePalette(dark, nudged), token).toBe(false);
    }
  });

  it("calls a re-read of the same theme the same palette, so mount costs no extra render", () => {
    // The effect that writes `data-theme` re-reads the palette, and on the
    // first run it re-asserts an attribute index.html's bootstrap already set —
    // so it reads back exactly what mount read. That has to compare equal, or
    // every mount pays a second render.
    expect(samePalette(readPalette(reader(DARK).cssVar), readPalette(reader(DARK).cssVar))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The source scan. Nothing renders here, so the call sites are read as text.

const web = fileURLToPath(new URL("..", import.meta.url));

/**
 * Comments out, code left in place.
 *
 * Every assertion below is about what the client DOES, and this file's own
 * subject matter guarantees the sources talk about it: the fix for each site
 * carries a comment quoting the shape it replaced, so a scan that did not strip
 * comments would find `useRef(loadLayoutFrame())` written down as the
 * thing that is no longer there and fail on the explanation of its own fix.
 * Line endings are normalised first so a checkout with CRLF reads the same.
 */
function stripComments(src: string): string {
  return src
    .replace(/\r\n/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[^\n"'`]*?\/\/[^\n]*/gm, m => m.slice(0, m.indexOf("//")));
}

/** Forward slashes on every platform, so a failure reads the same on Windows. */
const sources: [string, string][] = clientSources(web)
  .map(p => [p.slice(web.length).replaceAll("\\", "/"), stripComments(readFileSync(p, "utf8"))]);
const app = sources.find(([p]) => p === "App.tsx")![1];
/** The <ReactFlow> element, the grid and the minimap, out of App.tsx's markup. */
const boardFlow = sources.find(([p]) => p === "components/BoardFlow.tsx")![1];
/** The theme, the palette and `cssVar` moved out of App.tsx into use-appearance.ts,
 *  so the cases about them read that one file. Not the whole client: they count
 *  mentions and compare positions, which only mean anything within one module. */
const appearance = sources.find(([p]) => p === "use-appearance.ts")![1];

/** The text between `useRef(` and its matching `)`, for every call in `src`,
 *  with an explicit type argument (`useRef<Foo>(…)`) allowed and skipped. */
function refSeeds(src: string): string[] {
  const out: string[] = [];
  const re = /\buseRef\s*(<[^;=]*?>)?\s*\(/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      const c = src[i];
      if (c === "(") depth++;
      else if (c === ")" && --depth === 0) { out.push(src.slice(open + 1, i).trim()); break; }
    }
  }
  return out;
}

/**
 * A seed React can re-evaluate on every render without anyone caring.
 *
 * Two families, and the line between them is the rule #612 is actually about —
 * not "no allocation", which would be a style opinion, but "no work that could
 * grow, read or compute":
 *
 *   * a literal or a read of something already in scope — `useRef(0)`,
 *     `useRef(null)`, `useRef(nodes)`, `useRef(restoredLayout.pinned)`;
 *   * an EMPTY container — `useRef(new Set())`, `useRef([])`. Fixed size, no
 *     arguments, no reads, nothing to scan. `new Map(entries)` is not this and
 *     is not allowed: that is the seed that was quadratic.
 *
 * Everything else — a call, a `new` with arguments, an IIFE, a spread — is work
 * React redoes on every render and throws away.
 */
const FREE_SEED = new RegExp([
  "^(",
  "|null|undefined|true|false",
  "|-?\\d[\\d_.]*",
  '|"[^"]*"',
  "|'[^']*'",
  "|[A-Za-z_$][\\w$]*(\\?\\.|\\.)?[\\w$.?]*",     // an identifier or a member read
  "|\\[\\s*\\]|\\{\\s*\\}",                        // an empty array or object
  "|new\\s+(Set|Map|WeakSet|WeakMap)(<[^()]*>)?\\(\\s*\\)", // an empty container
  ")$",
].join(""));

describe("no useRef in the client is seeded with work", () => {
  it("finds the seeds it is sweeping, so a passing run means something", () => {
    // If `useRef` is ever renamed or aliased out of this scan, this collapses
    // before the assertion below can pass by finding nothing.
    const all = sources.flatMap(([, src]) => refSeeds(src));
    expect(all.length).toBeGreaterThan(20);
    expect(all).toContain("restoredLayout.pinned");
    expect(all).toContain("restoredLayout.positions");
  });

  it("seeds every one of them with a value rather than an expression", () => {
    // #612 as reported: `useRef(loadDismissedSummaries())`, `useRef(loadLayout())`,
    // `useRef(new Map(positions.filter(([id]) => pins.includes(id))))`,
    // `useRef(new Map(storedLayout.positions))`, plus `useRef(createPauseGate())`,
    // `useRef(createLoginAnnouncer())` and `useRef(createLatestGuard())`. Every
    // one of them ran on every render of its component.
    const offenders = sources.flatMap(([path, src]) =>
      refSeeds(src).filter(seed => !FREE_SEED.test(seed)).map(seed => `${path}  useRef(${seed})`));
    expect(offenders).toEqual([]);
  });

  it("restores the layout through a lazy initialiser, which is where the work went", () => {
    // The positive half: the seeds are cheap because the work moved somewhere
    // that runs once. `restoredViewport` in App.tsx has always been written
    // this way; this is the form it is now matched to. The layout's state is
    // declared in use-board-layout.ts.
    const boardLayout = sources.find(([p]) => p === "use-board-layout.ts")![1];
    expect(boardLayout).toMatch(/const restoredLayout = useState\(\(\) => restoreLayout\(loadLayout\(\)\)\)\[0\];/);
    // #676 handed the gate an options object — a `protect` predicate the
    // ceiling's eviction asks about each held envelope — so the argument list
    // is no longer empty. What this case is about is the `() =>` in front of
    // it, which is the whole of what keeps the construction off every render,
    // so that is what stays pinned; the options are allowed to be there or not
    // and are matched across lines, since they wrap.
    // Read across every client source rather than one named file: the gate's
    // construction moved out of `Inner` once already, and what this pins is the
    // `() =>` in front of it wherever it is written. The seed sweep above
    // covers the new file on its own, because it walks the directory.
    expect(sources.map(([, src]) => src).join("\n")).toMatch(
      /const pauseGate = useState\(\(\) => createPauseGate<HookEnvelope>\((?:\{[\s\S]{0,400}?\})?\)\)\[0\];/);
  });

  it("has no seeded-once flag left over that nothing reads", () => {
    // `positionsSeeded` was declared beside the layout refs and read nowhere.
    expect(app).not.toMatch(/\bpositionsSeeded\b/);
  });
});

describe("nothing on the render path reads a CSS custom property", () => {
  it("keeps getComputedStyle out of the canvas entirely", () => {
    // One caller in the client outside App.tsx — use-modal-dismiss reads an
    // element's overflow when it locks scrolling, which happens on a modal
    // opening and not per frame.
    const callers = sources.filter(([, src]) => /getComputedStyle\s*\(/.test(src)).map(([p]) => p).sort();
    // App.tsx is off this list now: the one getComputedStyle it held was cssVar,
    // which moved to use-appearance.ts. The render-heavy component no longer
    // touches it at all, which is the confinement this case exists for.
    // Desktop caption colours are resolved in an effect on mount/theme changes,
    // never during a canvas render or animation frame.
    // V4's Attention rail adds two, neither near the canvas: use-left-column.ts
    // reads --rail-w when the density attribute changes (a mutation observer,
    // not a render), and rail-motion.ts reads the motion tokens when the rail's
    // order changes, and a row's transform only while that row is mid-move,
    // inside a layout effect, for its FLIP.
    // CHANGED ON PURPOSE: a tracker dialog's resize (DialogResize.tsx) reads
    // the desktop title bar's band (--ig-top) once when a drag or keyboard
    // mode starts, in the pointer or menu handler, never while rendering and
    // nowhere near the canvas.
    // CHANGED ON PURPOSE: the Usage header's switch (use-segment-thumb.ts,
    // useSegmentFit) reads its row's gap and padding only while it is narrow,
    // in a layout effect or a resize observer, to know when the words fit
    // again. Never per frame, and nowhere near the canvas.
    expect(callers).toEqual([
      "components/DesktopTitlebar.tsx", "components/DialogResize.tsx", "components/use-modal-dismiss.ts", "rail-motion.ts", "use-appearance.ts", "use-left-column.ts", "use-segment-thumb.ts",
    ]);
  });

  it("never calls cssVar — it only ever hands it to readPalette", () => {
    // `cssVar` is the expensive one, and the two places it may be mentioned are
    // its own declaration and the argument list of `readPalette`: once in the
    // `useState` initialiser, once in the effect that stamps `data-theme`. If
    // the mentions ever outnumber those, something is calling it again — and
    // the JSX is where it used to be called from.
    const mentions = [...appearance.matchAll(/\bcssVar\b/g)].length;
    const declared = [...appearance.matchAll(/function cssVar\s*\(/g)].length;
    const handedOver = [...appearance.matchAll(/readPalette\(cssVar\)/g)].length;
    expect(declared).toBe(1);
    expect(handedOver).toBe(2);
    expect(mentions).toBe(declared + handedOver);
  });

  it("paints the grid and the minimap mask out of the palette", () => {
    // App.tsx hands BoardFlow the appearance whole, and BoardFlow paints both.
    expect(app).toMatch(/<BoardFlow\b[^>]*\bappearance=\{appearance\}/);
    expect(boardFlow).toMatch(/const \{ palette, minimapNodeFill, characterEnabled \} = appearance;/);
    expect(boardFlow).toMatch(/<Background gap=\{28\} size=\{1\} color=\{palette\["--grid-line"\]\} \/>/);
    expect(boardFlow).toMatch(/maskColor=\{palette\["--minimap-mask"\]\}/);
  });

  it("hands MiniMap memoised colors and stable geometry", () => {
    // Inline colors or geometry would defeat React Flow memoisation.
    // Width and height must reach MiniMap itself so pan and zoom use the
    // actual SVG dimensions; surface colors stay in the stylesheet.
    const minimap = /<MiniMap\b[\s\S]*?\/>/.exec(boardFlow);
    expect(minimap, "no <MiniMap> in components/BoardFlow.tsx").not.toBeNull();
    expect(minimap![0]).toMatch(/nodeColor=\{[A-Za-z_$][\w$]*\}/);
    expect(minimap![0]).toMatch(/style=\{MINIMAP_SIZE\}/);
    expect(boardFlow).toMatch(/const MINIMAP_SIZE = \{ width: 140, height: 105 \}/);
    expect(minimap![0]).not.toMatch(/=>/);
    expect(minimap![0]).not.toMatch(/cssVar/);
  });

  it("rebuilds the node colour on the palette and on nothing else", () => {
    // Keyed on `palette`, which only a theme flip replaces. Keyed on `theme`
    // itself it would be rebuilt during the render that flips it — before the
    // effect writes `data-theme` — and would hold the OLD colours forever.
    expect(appearance).toMatch(/const paletteToken = useMemo\(\(\) => paletteReader\(palette\), \[palette\]\);/);
    expect(app + "\n" + boardFlow).not.toMatch(/const minimapStyle\b/);
    expect(appearance).toMatch(/\[paletteToken\],/);
  });

  it("re-reads the palette in the effect that stamps data-theme, after the write", () => {
    // The ordering that keeps a flip from going stale. Both statements must
    // live in the same effect, with the attribute first — a palette read before
    // `data-theme` is written answers with the theme being replaced.
    const effect = /use(?:Layout)?Effect\(\(\) => \{\s*document\.documentElement\.dataset\.theme = theme;[\s\S]*?\}, \[theme\]\);/.exec(appearance);
    expect(effect, "the data-theme effect is no longer recognisable").not.toBeNull();
    expect(effect![0]).toMatch(/setPalette\(/);
    expect(effect![0].indexOf("dataset.theme")).toBeLessThan(effect![0].indexOf("setPalette"));
  });

  it("holds the palette as state, never as a render-time memo keyed on theme", () => {
    // This is the trap, and it is the shape #613's own suggested direction
    // proposed: `useMemo(() => readPalette(cssVar), [theme])`. A memo runs
    // DURING render and `data-theme` is not written until the effect, so on the
    // render that flips the theme it would read the palette it is replacing —
    // and then never run again, because `theme` does not change twice. The
    // minimap and the grid would keep the old theme's colours for the life of
    // the tab, which is worse than the cost this whole change removes.
    expect(appearance).toMatch(/const \[palette, setPalette\] = useState<Palette>\(\(\) => readPalette\(cssVar\)\);/);
    // Spelled with or without a type argument, a memo may not produce it.
    // Asked of both files: the palette lives in use-appearance.ts now, so that is
    // where the trap could come back — asking App.tsx alone would pass forever.
    for (const src of [app, boardFlow, appearance]) {
      expect(src).not.toMatch(/useMemo\s*(<[^;=]*?>)?\s*\([^;]*\breadPalette\b/);
    }
    // And there are exactly three mentions of `readPalette` in the file that
    // owns the palette: the import, that initialiser, and the effect above. A
    // fourth is a new reader on some path this test has not been told about —
    // and App.tsx, which draws with the palette but no longer reads it, has none.
    expect([...appearance.matchAll(/\breadPalette\b/g)]).toHaveLength(3);
    expect([...app.matchAll(/\breadPalette\b/g)]).toHaveLength(0);
  });
});
