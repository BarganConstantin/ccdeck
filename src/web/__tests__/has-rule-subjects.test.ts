// A :has() rule must name what it styles. The browser keeps one set of
// "elements to look at again" for every :has() in the page; a rule whose
// :has() anchor, or whose styled element after a :has(), names no class, id,
// element or attribute (`> :not(:first-child)`, `*`) widens that set to
// everything. With one such rule in the sheet, adding a single element
// anywhere in the app restyled the whole page: 23 ms per insert on a Board of
// about 2,300 elements, against under 4 ms without it.
// A name that many elements share does the same in part. The styled element
// after a :has() is found again by its class or id when it has one, and by
// its element or attribute only when it has neither: `> svg` brought back
// every icon on the page (about 190 on a Board) and `> [role="switch"]` every
// element with a role (about 70), on every insert. Naming those two, and the
// heading after each of two more, by a class took an insert on a Board from
// 3.6 ms to 1.1 ms. This sweeps every stylesheet under src/web for both
// shapes, so neither can come back unnoticed.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WEB_DIR = fileURLToPath(new URL("../", import.meta.url));

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : cssFiles(path);
    return e.name.endsWith(".css") ? [path] : [];
  });
}

/** `s` cut at each top-level `sep`, ignoring those inside () and []. */
function splitTop(s: string, seps: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && seps.includes(ch)) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** The compound selectors of one complex selector, combinators dropped. */
const compounds = (selector: string) => splitTop(selector, " >+~").map(c => c.trim()).filter(Boolean);

/** `compound` without its functional pseudo-classes' arguments. */
function withoutArguments(compound: string): string {
  let out = "";
  let depth = 0;
  for (const ch of compound) {
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}

/** Does the compound name a class, id, attribute or element, by itself or as
 *  every branch of an :is() / :where()? `:not(.x)` and `:first-child` do not. */
function named(compound: string): boolean {
  const own = withoutArguments(compound).replace(/::?[a-zA-Z-]+/g, "");
  if (/[.#[]/.test(own) || /^[a-zA-Z]/.test(own)) return true;
  for (const m of compound.matchAll(/:(?:is|where)\(/g)) {
    let i = m.index + m[0].length;
    const start = i;
    for (let depth = 1; depth > 0; i++) {
      if (compound[i] === "(") depth++;
      else if (compound[i] === ")") depth--;
    }
    const branches = splitTop(compound.slice(start, i - 1), ",").map(b => b.trim()).filter(Boolean);
    if (branches.length && branches.every(b => named(compounds(b).at(-1) ?? ""))) return true;
  }
  return false;
}

/** Does the compound carry a class or id of its own, or does every branch of
 *  an :is() / :where() in it? An element name or an attribute alone does not:
 *  many elements share it. */
function namedByClass(compound: string): boolean {
  const own = withoutArguments(compound).replace(/::?[a-zA-Z-]+/g, "").replace(/\[[^\]]*\]/g, "");
  if (/[.#]/.test(own)) return true;
  for (const m of compound.matchAll(/:(?:is|where)\(/g)) {
    let i = m.index + m[0].length;
    const start = i;
    for (let depth = 1; depth > 0; i++) {
      if (compound[i] === "(") depth++;
      else if (compound[i] === ")") depth--;
    }
    const branches = splitTop(compound.slice(start, i - 1), ",").map(b => b.trim()).filter(Boolean);
    if (branches.length && branches.every(b => namedByClass(compounds(b).at(-1) ?? ""))) return true;
  }
  return false;
}

/** Why `selector` is the shape this file keeps out, or null when it is not. */
function unnamedHas(selector: string): string | null {
  const parts = compounds(selector);
  if (parts.some(c => c.includes(":has(") && !named(c))) return "a :has() anchored on no name";
  const afterHas = parts.slice(0, -1).some(c => c.includes(":has("));
  if (afterHas && !named(parts.at(-1) ?? "")) return "styles any element after a :has()";
  if (afterHas && !namedByClass(parts.at(-1) ?? "")) return "styles every element of a kind after a :has()";
  return null;
}

/** Every complex selector with a :has() in `css`, at-rule preludes skipped. */
function hasSelectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...text.matchAll(/([^{}]+)\{/g)]
    .map(m => m[1].replace(/\s+/g, " ").trim())
    .filter(prelude => prelude.includes(":has(") && !prelude.startsWith("@"))
    .flatMap(prelude => splitTop(prelude, ",").map(s => s.trim()))
    .filter(s => s.includes(":has("));
}

describe("a :has() rule", () => {
  it("is recognised when it styles any element after the :has(), or anchors on nothing", () => {
    expect(unnamedHas(".fd-status-line:has(> .fg-mark:first-child) > :not(:first-child)")).toMatch(/any element/);
    expect(unnamedHas(".a:has(.b) *")).toMatch(/any element/);
    expect(unnamedHas(":has(> .x)")).toMatch(/no name/);
    expect(unnamedHas(":not(.y):has(.x) .z")).toMatch(/no name/);
  });

  it("is recognised when what it styles is named only by an element or an attribute", () => {
    expect(unnamedHas(".tr-select-wrap:has(.tr-select:disabled) > svg")).toMatch(/of a kind/);
    expect(unnamedHas('.a:has(> .b) > .c > [role="switch"]')).toMatch(/of a kind/);
    expect(unnamedHas(".topbar:has(.v) .brand h1")).toMatch(/of a kind/);
    expect(unnamedHas(".a:has(.b) > :is(.c, svg)")).toMatch(/of a kind/);
    expect(unnamedHas('.a:has(> .b) > .c > .switch[role="switch"]')).toBeNull();
    expect(unnamedHas("svg:has(> .b)")).toBeNull();
  });

  it("is let through when both its anchor and what it styles carry a name", () => {
    expect(unnamedHas(".app:has(.ws-stage) .sl-row")).toBeNull();
    expect(unnamedHas(".fd-status-line[data-led] > :not(.fg-mark)")).toBeNull();
    expect(unnamedHas("html:has(dialog[open]) .app")).toBeNull();
    expect(unnamedHas(".a:has(.b) > :is(.c, .d)")).toBeNull();
    expect(unnamedHas(".a:has(.b) > :is(.c, :first-child)")).toMatch(/any element/);
  });

  it("in every stylesheet of the app names what it anchors on and what it styles", () => {
    const files = cssFiles(WEB_DIR);
    expect(files.length).toBeGreaterThan(10);
    const found = files.flatMap(file =>
      hasSelectors(readFileSync(file, "utf8")).flatMap(selector => {
        const why = unnamedHas(selector);
        return why ? [`${relative(WEB_DIR, file)}: ${selector} (${why})`] : [];
      }));
    expect(found).toEqual([]);
  });
});
