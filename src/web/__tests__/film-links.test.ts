// The four ways from the deck to its 30-second videos on ccdeck.dev: the
// Local network section, the Claude accounts column, the Usage panel and the
// empty canvas's tour. Each address is pinned here, so a guide that moves on
// the site is a deliberate one-line change in film-links.ts and here, and each
// place is drawn through its real component, so a link that falls out of one
// fails by name.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { navigationFor } from "../../../desktop/nav.mjs";
import { FILMS, type Film } from "../film-links";
import FilmLink from "../components/FilmLink";
import { EmptyHero } from "../components/EmptyHero";
import AccountsPanel from "../components/AccountsPanel";
import LanSyncSection from "../components/LanSyncSection";
import UsagePanel from "../components/UsagePanel";
import { initialState } from "../reducer";
import { ASSUMED } from "../providers";

const noop = () => {};
const linkTo = (film: Film) => `href="${FILMS[film].href}"`;
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("the film addresses", () => {
  it("are the four guide pages, each at its film", () => {
    expect(Object.fromEntries(Object.entries(FILMS).map(([k, v]) => [k, v.href]))).toEqual({
      localNetwork: "https://ccdeck.dev/guides/local-network/#film",
      claudeAccounts: "https://ccdeck.dev/guides/claude-accounts/#film",
      usage: "https://ccdeck.dev/guides/cost-and-quota/#film",
      tour: "https://ccdeck.dev/guides/first-run/#film",
    });
  });

  it("carry nothing but the page: no query string, so a press sends nothing about the deck", () => {
    for (const { href } of Object.values(FILMS)) {
      const url = new URL(href);
      expect(url.search, href).toBe("");
      expect(url.username + url.password, href).toBe("");
    }
  });

  it("open in the person's own browser from the desktop app, never in its window", () => {
    for (const { href } of Object.values(FILMS)) {
      expect(navigationFor(href, "http://127.0.0.1:4317"), href).toBe("external");
    }
  });
});

describe("the link itself", () => {
  const html = renderToStaticMarkup(createElement(FilmLink, { film: "usage" }));

  it("is a plain link to a new tab, holding nothing of this page", () => {
    expect(html).toMatch(/^<a class="film-link film-icon" /);
    expect(html).toContain(linkTo("usage"));
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("uses an icon with a full accessible name and destination", () => {
    const name = /aria-label="([^"]+)"/.exec(html)![1];
    expect(html).toContain("<svg");
    expect(html).not.toContain("Watch · 30 s");
    expect(name).toContain("ccdeck.dev");
    expect(name).toContain("opens in your browser");
  });
});

describe("each place draws its film", () => {
  it("the empty canvas, beside the tour", () => {
    const html = renderToStaticMarkup(createElement(EmptyHero, {
      live: true, everConnected: true, providers: ASSUMED, workspace: null, onTour: noop,
    }));
    expect(html).toContain(linkTo("tour"));
    expect(html.indexOf(linkTo("tour"))).toBeGreaterThan(html.indexOf("Take the tour"));
  });

  it("not on a hero that has lost the server, where the tour is gone too", () => {
    const html = renderToStaticMarkup(createElement(EmptyHero, {
      live: false, everConnected: true, providers: ASSUMED, workspace: null, onTour: noop,
    }));
    expect(html).not.toContain("film-link");
  });

  // CHANGED ON PURPOSE (critique 3, one meaning per glyph): a panel header
  // draws no ▷ any more, which read as "run" beside + and ↻. The film is the
  // ⓘ's menu item there (v4-panel-info.test.tsx opens it), so these two pin
  // the ⓘ in the header and the film it is handed.
  it("the Usage panel, in its header, behind ⓘ", () => {
    const html = renderToStaticMarkup(createElement(UsagePanel, {
      state: initialState(), now: 0, providers: ASSUMED, onClose: noop,
    }));
    const info = html.indexOf('class="glyph-btn panel-info"');
    expect(info).toBeGreaterThan(-1);
    expect(info).toBeLessThan(html.indexOf('class="up-body"'));
    expect(html).toMatch(/class="glyph-btn panel-info" aria-label="About Usage" title="About Usage" aria-haspopup="menu" aria-expanded="false"/);
    expect(html).not.toContain("film-icon");
    expect(read("../components/UsagePanel.tsx")).toMatch(/<PanelInfo film="usage" panel=\{t\("usage\.title"\)\} items=\{close => <UsageReportItems close=\{close\} \/>\} \/>/);
  });

  // CHANGED ON PURPOSE (V4 top-10 #10): the Claude accounts film was the ⓘ's
  // menu item → it is an item of the header's ⋯ "More actions" menu, because
  // the ⓘ was one of five icons that wrapped the header onto two lines. The
  // menu is opened, and its film item followed, in v4-read-less-accounts.test.ts.
  it("the Claude accounts column, behind ⋯, before any roster has arrived", () => {
    const html = renderToStaticMarkup(createElement(AccountsPanel, { onClose: noop }));
    expect(html).not.toContain("panel-info");
    expect(html).toMatch(/aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded="false"/);
    expect(html).not.toContain("film-icon");
    const header = read("../components/AccountsHeader.tsx");
    expect(header).toContain("href={FILMS.claudeAccounts.href}");
    expect(header).toContain('t("shell.film.watchMenu", { duration: t("shell.film.duration") })');
  });

  it("Local network while it is off, beside `See how it works`", () => {
    const html = renderToStaticMarkup(createElement(LanSyncSection, {
      accounts: [], onChanged: noop, view: true, onOpen: noop, onBack: noop,
    }));
    const card = html.indexOf("See how it works");
    expect(card).toBeGreaterThan(-1);
    expect(html.indexOf(linkTo("localNetwork"))).toBeGreaterThan(card);
  });

  it("Local network while it is on with no other deck, beside `How it works`", () => {
    expect(read("../components/LanSyncSection.tsx"))
      // CHANGED ON PURPOSE (V4's Figma): `How it works` is the kit's outlined
      // button now, not a bare word; where it opens and the film beside it
      // are unchanged.
      .toMatch(/className="btn ap-lan-how"[^\n]*\n\s*\{t\("lan\.sync\.how"\)\}\s*<\/button>\s*<FilmLink film="localNetwork" \/>/);
  });
});
