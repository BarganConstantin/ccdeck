// The terminal's colours, measured from the stylesheet's real token values in
// both themes.
//
// There is no DOM here, so nothing can be sampled off a rendered terminal. What
// can be done is what contrast-floors.test.ts does for the rest of the deck:
// read styles/tokens.css, resolve each token in each theme the way the browser
// resolves a custom property (var() substituted all the way down), hand that to
// terminalTheme as its reader — exactly the shape paletteReader(palette) has —
// and measure what comes out against what it is drawn on.
//
// The floor is the panel's own promise: every one of the sixteen ANSI colours
// at 4.5:1 or better on the terminal's background, in BOTH themes, the black
// slot on dark and the white slots on light included. A token edit that walks
// any of them under it fails here before it ships a terminal nobody can read.
//
// The WCAG helpers are re-declared rather than imported from a sibling test,
// because importing a test file registers its suites into this one too.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  ANSI_SLOTS,
  EXTENDED_SLOTS,
  MINIMUM_CONTRAST_RATIO,
  TERMINAL_TOKENS,
  ansiToken,
  extendedSlot,
  paperOf,
  terminalTheme,
  washOver,
  type TerminalToken,
} from "../terminal-palette";
import { withoutComments } from "./tsx-scan";

const web = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
const sheet = web("styles/themes.css").replace(/\/\*[\s\S]*?\*\//g, "");

// Ink joins the original references so ANSI ink and message bands are measured
// on its paper and sunken workspace surfaces, not merely its JSON values.
const THEMES = ["dark", "light", "ink"] as const;
type Theme = (typeof THEMES)[number];

/** One theme's block of declarations, as written. */
function block(theme: Theme): Record<string, string> {
  const head = theme === "dark" ? ':root,\\s*\\n:root\\[data-theme="dark"\\]' : `:root\\[data-theme="${theme}"\\]`;
  const found = new RegExp(`${head}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(sheet);
  if (!found) throw new Error(`styles/themes.css has no ${theme} token block`);
  const out: Record<string, string> = {};
  for (const [, name, value] of found[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[name] = value.trim();
  return out;
}

const DECLARED: Record<Theme, Record<string, string>> = { dark: block("dark"), light: block("light"), ink: block("ink") };

/** A token's value in a theme with every var() substituted — what
 *  getComputedStyle hands back for a custom property, and so what the palette
 *  snapshot holds. A token the theme block does not set falls back to the dark
 *  block, which is `:root` itself and therefore the cascade's base. */
function resolved(token: string, theme: Theme, depth = 0): string {
  if (depth > 8) throw new Error(`${token} does not resolve — a var() cycle?`);
  const value = DECLARED[theme][token] ?? DECLARED.dark[token];
  if (value === undefined) throw new Error(`styles/tokens.css does not declare ${token}`);
  const alias = /^var\((--[\w-]+)\)$/.exec(value);
  if (alias) return resolved(alias[1], theme, depth + 1);
  // A var() inside a value (--sunken's color-mix) is substituted in place, as
  // the browser hands a custom property back: the mix itself stays unevaluated.
  return value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => resolved(name, theme, depth + 1));
}

type Rgba = [number, number, number, number];

function parse(input: string): Rgba {
  const s = input.trim();
  const fn = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (fn) return [+fn[1], +fn[2], +fn[3], fn[4] === undefined ? 1 : +fn[4]];
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (!hex) throw new Error(`unparseable colour: ${input}`);
  const h = hex[1].length === 3 ? hex[1].replace(/./g, c => c + c) : hex[1];
  const alpha = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), alpha];
}

const over = (fg: Rgba, bg: Rgba): Rgba =>
  [0, 1, 2].map(i => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1) as Rgba;

function luminance(c: Rgba): number {
  const [r, g, b] = [c[0], c[1], c[2]].map(v => {
    const n = v / 255;
    return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const bed = parse(b);
  const la = luminance(over(parse(a), bed));
  const lb = luminance(bed);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The reader the panel will hand terminalTheme, answering out of the sheet
 *  instead of a snapshot, and recording every token it was asked for. */
function reader(theme: Theme) {
  const asked: string[] = [];
  const read = (token: TerminalToken) => {
    asked.push(token);
    return resolved(token, theme);
  };
  return { read, asked };
}

const themeOf = (theme: Theme) => terminalTheme(reader(theme).read);

describe("every ANSI colour reads on the terminal's background", () => {
  for (const theme of THEMES) {
    it(`clears ${MINIMUM_CONTRAST_RATIO}:1 for all sixteen slots in the ${theme} theme`, () => {
      const t = themeOf(theme);
      const failures: string[] = [];
      for (const slot of ANSI_SLOTS) {
        const colour = t[slot];
        expect(colour, `${slot} is unset in the ${theme} theme`).toBeTruthy();
        const r = ratio(colour!, t.background!);
        if (r < MINIMUM_CONTRAST_RATIO) failures.push(`${slot} (${ansiToken(slot, theme)} ${colour}) ${r.toFixed(2)}:1`);
      }
      expect(failures, `under ${MINIMUM_CONTRAST_RATIO}:1 on ${t.background} in ${theme}`).toEqual([]);
    });
  }

  it("holds that floor to the one xterm enforces, so a slot is drawn as the token it names", () => {
    // xterm rewrites any foreground under minimumContrastRatio at render time;
    // a palette held to a lower floor would be partly computed colours.
    expect(MINIMUM_CONTRAST_RATIO).toBe(4.5);
  });
});

describe("the rest of the theme", () => {
  for (const theme of THEMES) {
    it(`draws on --panel, writes in --text, and keeps the cursor and selection readable in ${theme}`, () => {
      const t = themeOf(theme);
      expect(t.background).toBe(resolved("--panel", theme));
      expect(t.foreground).toBe(resolved("--text", theme));
      expect(ratio(t.foreground!, t.background!), "body text").toBeGreaterThanOrEqual(MINIMUM_CONTRAST_RATIO);
      // The cursor is a mark you have to find (1.4.11), and the glyph under a
      // block cursor is drawn in cursorAccent on the cursor colour (1.4.3).
      expect(ratio(t.cursor!, t.background!), "cursor against the background").toBeGreaterThanOrEqual(3);
      expect(ratio(t.cursorAccent!, t.cursor!), "the glyph under a block cursor").toBeGreaterThanOrEqual(4.5);
      // Selected text stays text: the foreground over the selection wash,
      // composited onto the background the way the renderer layers them.
      const selected = over(parse(t.selectionBackground!), parse(t.background!));
      const bed = `rgb(${selected.slice(0, 3).map(Math.round).join(",")})`;
      expect(ratio(t.foreground!, bed), "text inside a selection").toBeGreaterThanOrEqual(4.5);
    });
  }

  it("draws on the panel and not on the canvas, where light's yellow would fall under the floor", () => {
    // The reason the background is --panel: --cat-shell is 4.44:1 on light's
    // #eef1f6 canvas and 5.02:1 on white.
    expect(ratio(resolved("--cat-shell", "light"), resolved("--bg", "light"))).toBeLessThan(4.5);
    expect(themeOf("light").background).toBe(resolved("--panel", "light"));
  });
});

describe("where the colours come from", () => {
  it("asks only for the tokens it declares, so the palette snapshot can be told exactly what to carry", () => {
    // Each theme reads a subset — dark has no use for light's white, and the
    // other way round — and between them they read every declared token, so
    // the list holds nothing the snapshot would carry for no one.
    // CHANGED ON PURPOSE: over both grounds, the Board's --panel and
    // Workspace's --sunken, since each reads its own.
    const union = new Set<string>();
    for (const theme of THEMES) {
      for (const ground of ["--panel", "--sunken"] as const) {
        const { read, asked } = reader(theme);
        terminalTheme(read, ground);
        for (const token of asked) {
          expect(TERMINAL_TOKENS as readonly string[], `${theme} asked for undeclared ${token}`).toContain(token);
          union.add(token);
        }
      }
    }
    expect([...union].sort()).toEqual([...TERMINAL_TOKENS].sort());
    expect(new Set(TERMINAL_TOKENS).size).toBe(TERMINAL_TOKENS.length);
  });

  it("invents no colour: every value is some token's value in that theme", () => {
    // The 256 map's bands are the one stated exception — a wash of a token
    // over --panel — and have their own sweep below.
    for (const theme of THEMES) {
      const values = new Set(TERMINAL_TOKENS.map(token => resolved(token, theme)));
      for (const [slot, value] of Object.entries(themeOf(theme))) {
        if (slot === "extendedAnsi") continue;
        expect(values.has(value as string), `${slot} = ${value} is not a token in ${theme}`).toBe(true);
      }
    }
  });

  it("never paints with --inflight, the hue that means a tool call is running right now", () => {
    expect(TERMINAL_TOKENS as readonly string[]).not.toContain("--inflight");
    for (const theme of THEMES) {
      const inflight = resolved("--inflight", theme).toLowerCase();
      for (const [slot, value] of Object.entries(themeOf(theme))) {
        const colours = Array.isArray(value) ? value.filter(Boolean) : [value as string];
        for (const c of colours) expect(c.toLowerCase(), `${slot} wears --inflight in ${theme}`).not.toBe(inflight);
      }
    }
  });

  it("keeps the six hues apart from each other in each theme", () => {
    for (const theme of THEMES) {
      const t = themeOf(theme);
      const hues = [t.red, t.green, t.yellow, t.blue, t.magenta, t.cyan].map(v => v!.toLowerCase());
      expect(new Set(hues).size, `two ANSI hues share a colour in ${theme}: ${hues.join(" ")}`).toBe(6);
    }
  });

  it("steps the greys in the conventional order on each paper", () => {
    // Ink end to paper end. On dark that is bright white (brightest) down to
    // black; on light, black (darkest) up to the whites. Equal neighbours are
    // allowed — each paper runs out of readable greys at its paper end.
    const lum = (c: string) => luminance(parse(c));
    const dark = themeOf("dark");
    expect(lum(dark.brightWhite!)).toBeGreaterThanOrEqual(lum(dark.white!));
    expect(lum(dark.white!)).toBeGreaterThan(lum(dark.brightBlack!));
    expect(lum(dark.brightBlack!)).toBeGreaterThanOrEqual(lum(dark.black!));
    const light = themeOf("light");
    // CHANGED ON PURPOSE: light's black is --muted like dark's, so it equals
    // bright black instead of sitting below it (a near-black box otherwise).
    expect(lum(light.black!)).toBeLessThanOrEqual(lum(light.brightBlack!));
    expect(lum(light.brightBlack!)).toBeLessThan(lum(light.white!));
    expect(lum(light.white!)).toBeLessThanOrEqual(lum(light.brightWhite!));
  });
});

describe("which paper it is on", () => {
  it("reads the theme off the background itself, so colours and mapping can never be from different frames", () => {
    expect(paperOf(resolved("--panel", "dark"))).toBe("dark");
    expect(paperOf(resolved("--panel", "light"))).toBe("light");
    expect(paperOf("#000")).toBe("dark");
    expect(paperOf("#fff")).toBe("light");
    expect(paperOf("rgb(250, 250, 250)")).toBe("light");
    expect(paperOf("#0b0c10cc")).toBe("dark");
  });

  it("falls back to dark, the sheet's own default, for a background it cannot read", () => {
    expect(paperOf("")).toBe("dark");
    expect(paperOf("color-mix(in srgb, white 50%, black)")).toBe("dark");
  });

  it("maps the greys by paper and the hues the same on both", () => {
    expect(themeOf("dark").black).toBe(resolved("--muted", "dark"));
    expect(themeOf("light").black).toBe(resolved("--muted", "light"));
    expect(themeOf("light").brightWhite).toBe(resolved("--text-dim", "light"));
    for (const slot of ["red", "green", "yellow", "blue", "magenta", "cyan"] as const) {
      expect(ansiToken(slot, "dark"), slot).toBe(ansiToken(slot, "light"));
      const bright = `bright${slot[0].toUpperCase()}${slot.slice(1)}` as (typeof ANSI_SLOTS)[number];
      expect(ansiToken(bright, "dark"), `${bright} invents a lighter hue`).toBe(ansiToken(slot, "dark"));
    }
  });
});

describe("Workspace's terminal, drawn on --sunken", () => {
  // V4 draws Workspace's pane on Surface/Sunken; the Board's stage stays on
  // the panel. The token is a color-mix(), which the snapshot holds as written
  // with its var()s substituted, so the theme mixes it into one opaque colour.
  const sunkenOf = (theme: Theme) => terminalTheme(reader(theme).read, "--sunken");

  it("mixes the token into the #rrggbb xterm takes and tmux is told", () => {
    expect(resolved("--sunken", "dark")).toBe("color-mix(in srgb, #0b0c10 90%, #000000)");
    expect(sunkenOf("dark").background).toBe("#0a0b0e");
    expect(sunkenOf("light").background).toBe("#fbfbfc");
    // V4's own Sunken values, out of the default theme's inputs (Rider Black's
    // background and the light panel): Figma's #1b1c1f and #fbfbfc.
    const mixed = (value: string) => terminalTheme(t => (t === "--sunken" ? value : ""), "--sunken").background;
    expect(mixed("color-mix(in srgb, #1e1f22 90%, #000000)")).toBe("#1b1c1f");
    expect(mixed("color-mix(in srgb, #ffffff 98.5%, #0d1117)")).toBe("#fbfbfc");
  });

  it("mixes the way the browser does, whichever side states the share", () => {
    const mixed = (value: string) => terminalTheme(t => (t === "--sunken" ? value : ""), "--sunken").background;
    expect(mixed("color-mix(in srgb, 90% #1e1f22, #000000)")).toBe("#1b1c1f");
    expect(mixed("color-mix(in srgb, #1e1f22, #000000 10%)")).toBe("#1b1c1f");
    expect(mixed("color-mix(in srgb, #1e1f22 45%, #000000 5%)"), "two shares are scaled to 100").toBe("#1b1c1f");
    expect(mixed("color-mix(in srgb, #000000, #ffffff)"), "none is half each").toBe("#808080");
    expect(mixed("color-mix(in srgb, rgb(30, 31, 34) 90%, #000000)")).toBe("#1b1c1f");
    // Another space is not guessed at: handed on as written, read as dark.
    expect(mixed("color-mix(in oklch, #1e1f22 90%, #000000)")).toBe("color-mix(in oklch, #1e1f22 90%, #000000)");
  });

  it("leaves the Board's terminal exactly as it was", () => {
    for (const theme of THEMES) {
      expect(terminalTheme(reader(theme).read, "--panel")).toEqual(themeOf(theme));
      expect(themeOf(theme).background).toBe(resolved("--panel", theme));
    }
  });

  for (const theme of THEMES) {
    it(`keeps every colour readable on it in the ${theme} theme, on the panel's paper`, () => {
      const t = sunkenOf(theme);
      const bg = t.background!;
      expect(paperOf(bg)).toBe(paperOf(resolved("--panel", theme)));
      const failures: string[] = [];
      for (const slot of ANSI_SLOTS) {
        const r = ratio(t[slot]!, bg);
        if (r < MINIMUM_CONTRAST_RATIO) failures.push(`${slot} ${t[slot]} ${r.toFixed(2)}:1`);
      }
      for (const n of EXTENDED_SLOTS) {
        const slot = extendedSlot(n)!;
        const colour = t.extendedAnsi?.[n - 16];
        expect(colour, `slot ${n}`).toBeTruthy();
        if (slot.kind === "ink") {
          const r = ratio(colour!, bg);
          if (r < MINIMUM_CONTRAST_RATIO) failures.push(`${n} ${colour} ${r.toFixed(2)}:1`);
        } else {
          // A band is a wash over the ground it sits on, not over the panel.
          expect(colour, `band ${n}`).toBe(washOver(resolved(slot.token, theme), bg, slot.wash));
          expect(ratio(t.foreground!, colour!), `--text on band ${n}`).toBeGreaterThanOrEqual(MINIMUM_CONTRAST_RATIO);
          expect(colour!.toLowerCase(), `band ${n} is the ground itself`).not.toBe(bg.toLowerCase());
        }
      }
      expect(failures, `under ${MINIMUM_CONTRAST_RATIO}:1 on ${bg} in ${theme}`).toEqual([]);
      expect(ratio(t.foreground!, bg), "body text").toBeGreaterThanOrEqual(MINIMUM_CONTRAST_RATIO);
      expect(ratio(t.cursor!, bg), "cursor against the background").toBeGreaterThanOrEqual(3);
      expect(t.cursorAccent, "the glyph under a block cursor is the ground").toBe(bg);
      expect(ratio(t.cursorAccent!, t.cursor!)).toBeGreaterThanOrEqual(4.5);
      const selected = over(parse(t.selectionBackground!), parse(bg));
      expect(ratio(t.foreground!, `rgb(${selected.slice(0, 3).map(Math.round).join(",")})`), "text inside a selection").toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe("a snapshot that does not carry the tokens yet", () => {
  it("leaves every slot unset rather than handing xterm an empty colour", () => {
    // paletteReader answers a token outside CANVAS_TOKENS with "". An empty
    // slot makes xterm use its own default for that one colour; an empty
    // string would be a colour it has to parse.
    expect(terminalTheme(() => "")).toEqual({});
    // With only --text answered, on a background that reads as nothing (so
    // dark): the foreground and dark's bright white, which is --text too —
    // and the 256 slots that are --text, but no band, which needs the panel.
    const partial = terminalTheme(t => (t === "--text" ? " #ffffff " : ""));
    const { extendedAnsi, ...rest } = partial;
    expect(rest).toEqual({ foreground: "#ffffff", brightWhite: "#ffffff" });
    const set = (extendedAnsi ?? []).map((v, i) => (v ? i + 16 : null)).filter(n => n !== null);
    expect(set).toEqual([231, 254, 255]);
  });
});

describe("the 256-colour slots Claude Code paints with", () => {
  /** Slot `n`'s colour as the theme hands it to xterm. */
  const slotIn = (theme: Theme, n: number) => themeOf(theme).extendedAnsi?.[n - 16];

  it("re-points every slot the recorded session and the v3 fixtures use", () => {
    // Counted off design/v3/data/claude-live.json (a real Claude Code session,
    // byte for byte) and the SGR v3's other sessions are written in: the
    // foregrounds, then the user's band, the permission box and the diff bands.
    const used = [231, 246, 174, 186, 148, 197, 81, 242, 180, 141, 244, 216, 208, 153, 114, 211, 220, 237, 147, 22, 52];
    expect(used.filter(n => !EXTENDED_SLOTS.includes(n)), "left at xterm's neon").toEqual([]);
  });

  for (const theme of THEMES) {
    it(`draws every ink slot at ${MINIMUM_CONTRAST_RATIO}:1 or better on --panel in ${theme}`, () => {
      const bg = resolved("--panel", theme);
      const failures: string[] = [];
      for (const n of EXTENDED_SLOTS) {
        const slot = extendedSlot(n)!;
        if (slot.kind !== "ink") continue;
        const colour = slotIn(theme, n);
        expect(colour, `slot ${n} is unset in ${theme}`).toBeTruthy();
        const r = ratio(colour!, bg);
        if (r < MINIMUM_CONTRAST_RATIO) failures.push(`${n} (${slot.token[theme]} ${colour}) ${r.toFixed(2)}:1`);
      }
      expect(failures, `ink under ${MINIMUM_CONTRAST_RATIO}:1 on ${bg}`).toEqual([]);
    });

    it(`keeps --text readable on every band, and every band visible against the panel, in ${theme}`, () => {
      const bg = resolved("--panel", theme);
      const text = resolved("--text", theme);
      for (const n of EXTENDED_SLOTS) {
        const slot = extendedSlot(n)!;
        if (slot.kind !== "band") continue;
        const colour = slotIn(theme, n)!;
        expect(colour, `band ${n}`).toBe(washOver(resolved(slot.token, theme), bg, slot.wash));
        expect(ratio(text, colour), `--text on band ${n} (${colour})`).toBeGreaterThanOrEqual(MINIMUM_CONTRAST_RATIO);
        expect(colour.toLowerCase(), `band ${n} is the panel itself`).not.toBe(bg.toLowerCase());
      }
    });

    it(`takes each ink slot's colour from its token, never a new value, in ${theme}`, () => {
      for (const n of EXTENDED_SLOTS) {
        const slot = extendedSlot(n)!;
        if (slot.kind === "ink") expect(slotIn(theme, n), `slot ${n}`).toBe(resolved(slot.token[paperOf(resolved("--panel", theme))], theme));
      }
    });
  }

  it("draws 231 — xterm's pure white, Claude Code's prose — as --text, so it is never white on white", () => {
    expect(slotIn("light", 231)).toBe(resolved("--text", "light"));
    expect(slotIn("dark", 231)).toBe(resolved("--text", "dark"));
    expect(ratio(slotIn("light", 231)!, resolved("--panel", "light"))).toBeGreaterThan(15);
  });

  it("steps the grey ramp by role: ink from strongest down to the floor, bands deepening as the number rises", () => {
    for (const theme of THEMES) {
      const bg = resolved("--panel", theme);
      const contrast = (n: number) => ratio(slotIn(theme, n)!, bg);
      for (let n = 255; n > 240; n--) {
        expect(contrast(n), `${theme}: ${n} reads at least as strongly as ${n - 1}`).toBeGreaterThanOrEqual(contrast(n - 1));
      }
      for (let n = 233; n <= 239; n++) {
        expect(contrast(n), `${theme}: band ${n} stands off the panel more than ${n - 1}`).toBeGreaterThan(contrast(n - 1));
      }
    }
  });

  it("leaves every slot it does not name to xterm, which keeps its own value for an empty entry", () => {
    const ext = themeOf("dark").extendedAnsi!;
    expect(ext).toHaveLength(240);
    expect(ext[196 - 16], "196 is not in the map").toBeUndefined();
    expect(ext[17 - 16]).toBeUndefined();
    expect(EXTENDED_SLOTS.every(n => n >= 16 && n <= 255)).toBe(true);
  });

  it("composites a wash the way the renderer layers it, and refuses colours it cannot read", () => {
    expect(washOver("#ffffff", "#000000", 0.5)).toBe("#808080");
    expect(washOver("#000", "#fff", 0.1)).toBe("#e6e6e6");
    expect(washOver("rgb(255, 0, 0)", "#ffffff", 1)).toBe("#ff0000");
    expect(washOver("not a colour", "#fff", 0.5)).toBeNull();
    expect(washOver("#fff", "", 0.5)).toBeNull();
  });
});

describe("strings drawn on a black background slot (0, 8, 16)", () => {
  // Codex and Claude Code paint a string's background in slot 0 or 16. On
  // light paper that must not be a black box with unreadable text on it.
  const bgOf = (theme: Theme, slot: 0 | 8 | 16) => {
    const t = themeOf(theme);
    return slot === 0 ? t.black! : slot === 8 ? t.brightBlack! : t.extendedAnsi![0]!;
  };

  for (const theme of ["light", "dark"] as const) {
    it(`slot 16 is a faint wash of --text and keeps --text at ${MINIMUM_CONTRAST_RATIO}:1 in ${theme}`, () => {
      const colour = bgOf(theme, 16);
      expect(colour).toBe(washOver(resolved("--text", theme), resolved("--panel", theme), 0.075));
      expect(ratio(resolved("--text", theme), colour)).toBeGreaterThanOrEqual(MINIMUM_CONTRAST_RATIO);
    });

    it(`slots 0 and 8 keep the foreground half of the promise in ${theme}`, () => {
      for (const slot of [0, 8] as const) {
        expect(ratio(bgOf(theme, slot), resolved("--panel", theme)), `slot ${slot} as text`).toBeGreaterThanOrEqual(MINIMUM_CONTRAST_RATIO);
      }
    });

    it(`one colour cannot be both readable text on the paper and a ground for --text in ${theme}`, () => {
      // Needs luminance <= the first bound to be 4.5:1 on the paper and >= the
      // second to hold --text at 4.5:1; the window is empty, so slots 0 and 8
      // (which are both) cannot meet the second half as colours. xterm lifts
      // the text drawn on them at render time (minimumContrastRatio).
      const lumOf = (token: string) => luminance(parse(resolved(token, theme)));
      const paper = lumOf("--panel"), text = lumOf("--text");
      const light = theme === "light";
      const lo = light ? (paper + 0.05) / MINIMUM_CONTRAST_RATIO - 0.05 : MINIMUM_CONTRAST_RATIO * (paper + 0.05) - 0.05;
      const hi = light ? MINIMUM_CONTRAST_RATIO * (text + 0.05) - 0.05 : (text + 0.05) / MINIMUM_CONTRAST_RATIO - 0.05;
      expect(light ? lo < hi : hi < lo, "the window is empty").toBe(true);
    });
  }
});

describe("the module's footprint", () => {
  it("imports only a type from xterm, never the library, and reads no style off the document", () => {
    const src = withoutComments(web("terminal-palette.ts"));
    const imports = [...src.matchAll(/^\s*import\b[^;]*;/gm)].map(m => m[0].trim());
    expect(imports).toEqual(['import type { ITheme } from "@xterm/xterm";']);
    expect(src).not.toMatch(/\bimport\(/);
    expect(src).not.toMatch(/getComputedStyle|getPropertyValue|document\./);
    expect(src, "a colour literal in the module is a colour no token sweep measures").not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
