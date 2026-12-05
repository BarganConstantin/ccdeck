/**
 * The locale variables a program needs to speak UTF-8, for the places the deck
 * starts programs that inherit its environment.
 *
 * WHY. A deck started from the macOS Dock, a login item or launchd has no LANG,
 * LC_ALL or LC_CTYPE. A program in a pane then runs in the "C" locale, and
 * macOS's `pbcopy` reads its input as Mac Roman there: Claude Code's own copy
 * of "intră în folosește" put "intrƒÉ √Æn folose»ôte" on the clipboard. The
 * same bytes were right in the pane and on screen; only the tool that wrote
 * the clipboard guessed the wrong code page.
 *
 * Returns the variables to ADD (an empty object when the effective locale is
 * already UTF-8, or on Windows, whose clipboard is UTF-16 whatever the locale).
 * The effective locale is LC_ALL, else LC_CTYPE, else LANG, as POSIX has it.
 * macOS accepts a bare `UTF-8` as a locale name; Linux's glibc needs a real
 * one, and `C.UTF-8` ships with every glibc 2.35+ and musl.
 */
const UTF8 = /utf-?8/i;
export function utf8Locale(env = process.env, platform = process.platform) {
  if (platform === "win32") return {};
  const value = key => (typeof env[key] === "string" ? env[key].trim() : "");
  const effective = value("LC_ALL") || value("LC_CTYPE") || value("LANG");
  if (UTF8.test(effective)) return {};
  const name = platform === "darwin" ? "UTF-8" : "C.UTF-8";
  // A non-UTF-8 LC_ALL beats LC_CTYPE, so it has to be replaced too.
  return value("LC_ALL") ? { LC_ALL: name, LC_CTYPE: name } : { LC_CTYPE: name };
}

/** `env` with utf8Locale's variables added. */
export function withUtf8Locale(env = process.env, platform = process.platform) {
  return { ...env, ...utf8Locale(env, platform) };
}
