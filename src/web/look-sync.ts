// The deck's look, followed across windows. A torn-off terminal, a panel in a
// window of its own and a second tab are other pages on the same localStorage,
// and the browser tells them about each other's writes with a `storage` event.
// This is the part of that listener that decides what a write means, apart from
// React so a test can feed it events: each look key (and a cleared store, which
// arrives as `key === null`) goes to the setter that owns it, with the value
// resolved the way a fresh page would resolve it.
//
// The value is the one stored NOW, read when the event is handled, never the
// event's own `newValue` — the same rule session-seen.ts and
// terminal-text-size.ts follow. Events queue: a window busy while someone
// presses T four times in another one gets four events, and by the time it
// handles the first, the store already holds the fourth theme. Applying the
// event's value would show the first theme, and the window's own theme effect
// would write it back over the fourth — a different value, so a fresh event in
// every other window, which answer in turn. Reading the store instead means a
// window applies the latest theme on the first event and ignores the rest, and
// its write-back always equals what is stored, which raises nothing.
//
// Every setter is a state setter or the T toggle's own path, so handing one the
// value the window already has changes nothing — and nothing here writes.
import { CHARACTER_ENABLED_KEY, resolveCharacterEnabled } from "./appearance";
import { CHARACTER_KEY, resolveCharacter, type Character } from "./character";
import { DENSITY_KEY, TEXT_SIZE_KEY, resolveDensity, resolveTextSize, type Density, type TextSize } from "./reading-preferences";
import { THEME_KEY, resolveTheme, type Theme } from "./theme";

export interface LookSetters {
  setTextSize(value: TextSize): void;
  setDensity(value: Density): void;
  setTheme(value: Theme): void;
  setCharacterEnabled(value: boolean): void;
  setCharacter(value: Character): void;
}

export function followLook(key: string | null, read: (key: string) => string | null, set: LookSetters): void {
  if (key === TEXT_SIZE_KEY || key === null) set.setTextSize(resolveTextSize(read(TEXT_SIZE_KEY)));
  if (key === DENSITY_KEY || key === null) set.setDensity(resolveDensity(read(DENSITY_KEY)));
  if (key === THEME_KEY || key === null) set.setTheme(resolveTheme(read(THEME_KEY)));
  if (key === CHARACTER_ENABLED_KEY || key === null) set.setCharacterEnabled(resolveCharacterEnabled(read(CHARACTER_ENABLED_KEY)));
  if (key === CHARACTER_KEY || key === null) set.setCharacter(resolveCharacter(read(CHARACTER_KEY)));
}
