// The deck's look, followed across windows. A torn-off terminal, a panel in a
// window of its own and a second tab are other pages on the same localStorage,
// and the browser tells them about each other's writes with a `storage` event.
// This is the part of that listener that decides what a write means, apart from
// React so a test can feed it events: each look key (and a cleared store, which
// arrives as `key === null`) goes to the setter that owns it, with the value
// resolved the way a fresh page would resolve it.
//
// Every setter is a state setter or the T toggle's own path, so handing one the
// value the window already has changes nothing — and nothing here writes. A
// window applying what it was told therefore cannot answer with a different
// value, and an equal write raises no event in the other windows.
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

export function followLook(event: { key: string | null; newValue: string | null }, set: LookSetters): void {
  const { key, newValue } = event;
  if (key === TEXT_SIZE_KEY || key === null) set.setTextSize(resolveTextSize(newValue));
  if (key === DENSITY_KEY || key === null) set.setDensity(resolveDensity(newValue));
  if (key === THEME_KEY || key === null) set.setTheme(resolveTheme(newValue));
  if (key === CHARACTER_ENABLED_KEY || key === null) set.setCharacterEnabled(resolveCharacterEnabled(newValue));
  if (key === CHARACTER_KEY || key === null) set.setCharacter(resolveCharacter(newValue));
}
