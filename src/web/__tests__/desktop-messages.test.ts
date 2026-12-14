// The desktop app's own words (desktop/messages.mjs): every key in all ten
// languages with the same placeholders, the choice of language, the dialogs and
// menus built in a language other than English, and a scan that fails when a
// dialog, a menu row or a notification in desktop/*.mjs is given an English
// literal instead of a key.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { LANGUAGES, MESSAGES, languageOf, t } from "../../../desktop/messages.mjs";
import { looksLikeEnglish, root } from "../../../scripts/i18n-missing.mjs";
import { appMenuTemplate, quitLabel, quitQuestion } from "../../../desktop/app-menu.mjs";
import { firstRunQuestion } from "../../../desktop/first-run.mjs";
import { ago, restartLabel, statusLine, trayMenuItems, trayTooltip, updateItem, versionLine } from "../../../desktop/tray-menu.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const table = MESSAGES as Record<string, Record<string, string>>;
const PLURAL = /\.(zero|one|two|few|many|other)$/;
const baseOf = (key: string) => key.replace(PLURAL, "");
const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort();

describe("the catalog", () => {
  it("holds the same ten languages the page ships", () => {
    expect(LANGUAGES).toEqual(["en", "de", "es", "fr", "ja", "ko", "pt-BR", "ro", "zh-CN", "zh-TW"]);
    expect(Object.keys(table).sort()).toEqual([...LANGUAGES].sort());
  });

  const bases = [...new Set(Object.keys(table.en).map(baseOf))];

  it.each(LANGUAGES.filter(l => l !== "en"))("%s has every key English has, and none English lacks", language => {
    const have = new Set(Object.keys(table[language]).map(baseOf));
    expect(bases.filter(b => !have.has(b))).toEqual([]);
    expect([...have].filter(b => !bases.includes(b))).toEqual([]);
  });

  it.each(LANGUAGES)("%s has an .other form wherever a key has plural forms, and no empty text", language => {
    for (const [key, text] of Object.entries(table[language])) {
      expect(text.trim(), key).not.toBe("");
      if (PLURAL.test(key)) expect(table[language][`${baseOf(key)}.other`], key).toBeTypeOf("string");
    }
  });

  it.each(LANGUAGES.filter(l => l !== "en"))("%s uses the same {placeholders} as English in every key", language => {
    const english = (key: string) => table.en[key] ?? table.en[`${baseOf(key)}.other`];
    for (const [key, text] of Object.entries(table[language])) {
      expect(placeholders(text), `${language} ${key}`).toEqual(placeholders(english(key)));
    }
  });

  it("is not English left in another language, for the words a person would translate", () => {
    for (const language of LANGUAGES.filter(l => l !== "en")) {
      for (const key of ["firstRun.detail", "quit.message", "tray.noDeck", "tray.startAtLogin", "updateReady.later", "menu.file"]) {
        expect(table[language][key], `${language} ${key}`).not.toBe(table.en[key]);
      }
    }
  });

  it("fills placeholders and picks plural forms by the language's own rules", () => {
    expect(t("en", "tray.waiting", { count: 1 })).toBe("1 session waiting for you");
    expect(t("en", "tray.waiting", { count: 3 })).toBe("3 sessions waiting for you");
    expect(t("ro", "tray.waiting", { count: 3 })).toBe("3 sesiuni te așteaptă");
    expect(t("ro", "tray.waiting", { count: 20 })).toBe("20 de sesiuni te așteaptă");
    expect(t("ja", "tray.waiting", { count: 1 })).toBe("1件のセッションが対応待ちです");
    expect(t("de", "startFailed.detail", { reason: "r", logFile: "~/x.log" })).toBe("r\n\nDas Protokoll des Decks liegt hier: ~/x.log");
  });

  it("falls back to English for a language it does not hold, and to the key for an unknown key", () => {
    expect(t("xx", "tray.idle")).toBe("Idle");
    expect(t("de", "no.such.key")).toBe("no.such.key");
    expect(t("de", "tray.version.deck", { app: "1" })).toBe("ccdeck v1 · Deck v{deck}");
  });
});

describe("the language of the words", () => {
  it.each([
    ["en-US", "en"], ["en", "en"], ["de", "de"], ["de-AT", "de"], ["de_CH", "de"], ["es-419", "es"], ["fr-CA", "fr"], ["ja-JP", "ja"],
    ["ko-KR", "ko"], ["pt-BR", "pt-BR"], ["pt-PT", "pt-BR"], ["pt", "pt-BR"], ["ro-RO", "ro"],
    ["zh-CN", "zh-CN"], ["zh", "zh-CN"], ["zh-Hans", "zh-CN"], ["zh-Hans-SG", "zh-CN"],
    ["zh-TW", "zh-TW"], ["zh-HK", "zh-TW"], ["zh-MO", "zh-TW"], ["zh-Hant", "zh-TW"], ["zh_Hant_TW", "zh-TW"],
    ["ru", "en"], ["", "en"], [undefined, "en"], [null, "en"], ["x", "en"],
  ])("%s -> %s", (locale, expected) => {
    expect(languageOf(locale)).toBe(expected);
  });
});

describe("the first-run question", () => {
  it("is English by default, German and Japanese when asked", () => {
    const en = firstRunQuestion("darwin", "en");
    expect(en.message).toBe("ccdeck lives in the menu bar");
    expect(firstRunQuestion("linux").message).toBe("ccdeck lives in the tray");
    const de = firstRunQuestion("darwin", "de");
    expect(de.message).toBe("ccdeck lebt in der Menüleiste");
    expect(de.checkboxLabel).toBe("ccdeck starten, wenn ich mich anmelde");
    expect(de.checkboxChecked).toBe(true);
    expect(firstRunQuestion("win32", "de").message).toBe("ccdeck lebt im Tray");
    expect(firstRunQuestion("win32", "de").checkboxChecked).toBe(false);
    const ja = firstRunQuestion("linux", "ja");
    expect(ja.message).toBe("ccdeck はトレイにいます");
    expect(ja.detail).toContain("セッション");
    expect(firstRunQuestion("darwin", "ja").message).toBe("ccdeck はメニューバーにいます");
    expect(ja.buttons).toEqual(["OK"]);
  });
});

describe("the Quit question and the window's menu", () => {
  it("asks in German, with the platform's icon word and German buttons", () => {
    const q = quitQuestion("darwin", "de");
    expect(q.message).toBe("ccdeck beenden?");
    expect(q.detail).toContain("Menüleistensymbol");
    expect(q.buttons).toEqual(["Beenden", "Abbrechen"]);
    expect(q.defaultId).toBe(1);
    expect(q.cancelId).toBe(1);
    expect(quitQuestion("linux", "de").detail).toContain("Tray-Symbol");
    expect(quitQuestion("win32", "de").detail).not.toContain("Agents");
  });

  it("names the Quit item in the language, and keeps Windows' Exit apart", () => {
    expect(quitLabel("darwin", "de")).toBe("ccdeck beenden");
    expect(quitLabel("linux", "fr")).toBe("Quitter");
    expect(quitLabel("win32", "ja")).toBe("終了");
    expect(quitLabel("win32")).toBe("Exit");
  });

  it("writes the menu's own titles in the language, and holds one Quit item", () => {
    const menu = appMenuTemplate({ platform: "linux", onQuit: () => {}, language: "de" });
    expect(menu.map(m => m.label)).toEqual(["Datei", "Bearbeiten", "Ansicht", "Fenster"]);
    const mac = appMenuTemplate({ platform: "darwin", onQuit: () => {}, language: "ja" });
    expect(mac[1].label).toBe("ファイル");
    expect(JSON.stringify(mac)).toContain("ccdeck を終了");
  });
});

describe("the tray in a language other than English", () => {
  const on = new Proxy({}, { get: () => () => {} });
  const base = {
    now: 10 * 60_000,
    snapshot: { icon: "waiting", waiting: 2, running: 1, title: "(2) waiting · ccdeck", blocked: [{ id: "a", label: "api", kind: "asked", since: 7 * 60_000 }, { id: "b", label: "web", kind: "permission", since: 0 }] },
    deck: { port: 4478, version: "4.0.0" },
    starting: null,
    restarting: null,
    notifyOn: false,
    openAtLogin: false,
    appVersion: "4.0.0",
    update: { status: "ready", version: "4.1.0" },
    accounts: null,
  };

  it("draws every row in German", () => {
    const labels = trayMenuItems({ ...base, language: "de" }, on).filter(i => i.type !== "separator").map(i => i.label);
    expect(labels).toEqual([
      "2 Sitzungen warten auf dich",
      "api — fragt nach, seit 3 Min.",
      "web — braucht Erlaubnis, seit 10 Min.",
      "ccdeck öffnen",
      "Im Browser öffnen",
      "Benachrichtigungen bei geschlossenem ccdeck",
      "Beim Anmelden starten",
      "ccdeck v4.0.0",
      "Neu starten, um auf v4.1.0 zu aktualisieren",
      "ccdeck neu starten",
      "ccdeck beenden",
    ]);
  });

  it("draws every row in Japanese, and keeps English when no language is given", () => {
    const ja = trayMenuItems({ ...base, language: "ja" }, on).map(i => i.label).filter(Boolean);
    expect(ja).toContain("2件のセッションが対応待ちです");
    expect(ja).toContain("api — 質問中（3分経過）");
    expect(ja).toContain("ログイン時に起動");
    expect(ja).toContain("再起動して v4.1.0 に更新");
    expect(ja).toContain("ccdeck を終了");
    const en = trayMenuItems(base, on).map(i => i.label).filter(Boolean);
    expect(en).toContain("2 sessions waiting for you");
    expect(en).toContain("api — asking, 3m");
    expect(en).toContain("Quit ccdeck");
  });

  it("says the status line, the update states and the version in the language", () => {
    const idle = { icon: "idle", waiting: 0, running: 0, title: "ccdeck", blocked: [] };
    expect(statusLine({ restarting: null, starting: null, deck: null, snapshot: idle, language: "fr" })).toBe("Aucun deck en cours");
    expect(statusLine({ restarting: null, starting: null, deck: null, snapshot: idle, startFailed: "x", language: "es" })).toBe("El deck no pudo arrancar");
    expect(statusLine({ restarting: null, starting: null, deck: { port: 1 }, snapshot: idle, language: "de" })).toBe("Leerlauf");
    expect(statusLine({ restarting: null, starting: null, deck: { port: 1 }, snapshot: { ...idle, running: 1 }, language: "ro" })).toBe("1 sesiune rulează");
    expect(updateItem({ status: "downloading", version: "4.1.0" }, on, false, "ko").label).toBe("ccdeck v4.1.0 다운로드 중…");
    expect(updateItem({ status: "error", kind: "unwritable-app" }, on, false, "de").label).toBe("Zum Aktualisieren ccdeck in „Programme“ verschieben");
    expect(updateItem({ status: "ready", version: "4.1.0" }, on, true, "en").label).toBe("Restart to update to v4.1.0 (asks for your password)");
    expect(versionLine({ appVersion: "4.0.0", deck: { port: 1, version: "4.0.1" }, language: "de" })).toBe("ccdeck v4.0.0 · Deck v4.0.1");
    expect(restartLabel({ update: { status: "idle" }, drift: { serving: "4.0.0", to: "4.0.2" }, language: "pt-BR" })).toBe("Reiniciar o ccdeck para usar a v4.0.2");
    expect(ago(90 * 60_000, "de")).toBe("2 Std.");
  });

  it("words the tooltip's title in the language while sessions wait", () => {
    const state = { ...base, snapshot: { ...base.snapshot, icon: "offline" } };
    expect(trayTooltip({ ...state, language: "de" })).toBe("(2) wartend · ccdeck — Verbinde neu mit dem Deck …");
    expect(trayTooltip(state)).toBe("(2) waiting · ccdeck — Reconnecting to the deck…");
  });
});

// ── no English literal in a dialog, a menu row or a notification ────────────
//
// Walks the syntax tree of desktop/*.mjs (not messages.mjs, which is where the
// words live) and reports a string that reads as English when it is the value
// of a property a dialog, a menu or a notification takes, or an element of
// `buttons`. Words that come through a variable or a t() call are not literals.
const SHOWN = new Set(["message", "detail", "checkboxLabel", "label", "title", "buttonLabel", "body", "defaultPath", "subtitle", "toolTip"]);

function englishLiterals(source: string, file = "x.mjs") {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const out: string[] = [];
  const check = (node: any) => {
    let text: string | null = null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
    else if (ts.isTemplateExpression(node)) text = [node.head.text, ...node.templateSpans.map((s: any) => s.literal.text)].join(" ");
    if (text !== null && looksLikeEnglish(text)) out.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}  ${text.trim().slice(0, 70)}`);
  };
  const visit = (node: any) => {
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
      const name = node.name.text;
      if (SHOWN.has(name)) check(node.initializer);
      if (name === "buttons" && ts.isArrayLiteralExpression(node.initializer)) node.initializer.elements.forEach(check);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe("English left in desktop/*.mjs", () => {
  const dir = join(root, "desktop");
  const files = readdirSync(dir).filter(f => f.endsWith(".mjs") && f !== "messages.mjs");

  it("is none: every shown word is a t() key", () => {
    const left = files.flatMap(f => englishLiterals(readFileSync(join(dir, f), "utf8"), `desktop/${f}`));
    expect(left).toEqual([]);
  });

  it("finds a literal in a dialog, a menu row and a button (the scan itself works)", () => {
    const found = englishLiterals(`
      dialog.showMessageBox({ message: "Quit the app?", detail: \`It closes in \${n} seconds\`, buttons: ["Quit now", "OK"] });
      Menu.buildFromTemplate([{ label: "Open the window" }, { label: say("tray.open") }, { label: "ccdeck" }]);
    `);
    expect(found.map(f => f.replace(/^x\.mjs:\d+ +/, "").replace(/ +/g, " "))).toEqual(["Quit the app?", "It closes in seconds", "Quit now", "Open the window"]);
  });

  it("scans the files that build dialogs and menus", () => {
    expect(files).toEqual(expect.arrayContaining(["main.mjs", "tray-menu.mjs", "app-menu.mjs", "first-run.mjs"]));
  });
});
