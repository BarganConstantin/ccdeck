// React's "Maximum update depth exceeded" (#185), from a layout effect that
// sets state after every render.
//
// A layout effect runs before paint, and a state change it makes is
// synchronous: React renders and commits again at once. Given no list of what
// it depends on, the effect runs after every render of its component, so the
// change it makes brings it back. One component doing that settles in a step
// or two; a board of hundreds of cards, all rendered again by one store
// update, did it hundreds of times in one task, and React gives up after 50
// commits in a row that each leave a synchronous update behind. That was the
// agent card's foot: measured, and its notch set, after every render of every
// card. It is now measured only when what decides the overflow changes.
//
// So the rule, over every file of the web app: a layout effect that sets state
// while it runs says what it depends on. A set made later — in a frame, a
// timer, a listener the effect only hands on — is no commit of that run and is
// not counted. The one effect that does it on purpose is listed below with
// why; a new one fails here until it has its list of deps or its reason.
//
// Read, not run: the source, parsed by TypeScript, so a comment or a string
// can neither pass nor fail it. A setter is what React's own naming calls one,
// `setSomething(…)`; one under another name (a reducer's dispatch, a store's
// set) is not seen.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const PKG_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const WEB = join(PKG_ROOT, "src/web");
const rel = (file: string) => relative(PKG_ROOT, file).split("\\").join("/");

/** The names a layout effect goes by in the web app: React's, and the alias
 *  that falls back to useEffect where there is no window. */
const LAYOUT_EFFECTS = new Set(["useLayoutEffect", "useBeforePaint"]);

/** Layout effects that set state after every render on purpose, as
 *  "file setter". */
const ON_PURPOSE = new Set([
  // The waiting queue's popover: one on the page, and only while it is open.
  // After AnchoredPopover has placed it, it hands the reader's scroll back and
  // counts the rows the capped list cannot show — a number that settles in one
  // step, since setting the same number again renders nothing.
  "src/web/components/TopbarReadouts.tsx setUnseen",
]);

function parse(file: string, text = readFileSync(file, "utf8")): ts.SourceFile {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function webFiles(dir = WEB): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "__tests__" && name !== "node_modules") files.push(...webFiles(path));
    } else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) files.push(path);
  }
  return files;
}

/** `useLayoutEffect(…)` and `React.useLayoutEffect(…)` alike. */
function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

/** The setters a callback calls while it runs, not those in a function it
 *  only hands on (to a frame, a timer, a listener). A setter is called by its
 *  own name, as useState hands it over: `el.setAttribute(…)` is the page's. */
function settersWhileRunning(callback: ts.Node): string[] {
  const found: string[] = [];
  const body = ts.isFunctionLike(callback) && "body" in callback ? callback.body : undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^set[A-Z]/.test(node.expression.text)) {
      found.push(node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  if (body) ts.forEachChild(body, visit);
  return found;
}

/** Every layout effect given no deps that sets state while it runs. */
function setsAfterEveryRender(source: ts.SourceFile): { line: number; setters: string[] }[] {
  const found: { line: number; setters: string[] }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && LAYOUT_EFFECTS.has(calleeName(node) ?? "") && node.arguments.length === 1) {
      const setters = settersWhileRunning(node.arguments[0]);
      if (setters.length) found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, setters });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Names bound to React's layout effect itself — `const x = … useLayoutEffect`
 *  — not hooks that only call it inside. */
function layoutEffectAliases(source: ts.SourceFile): string[] {
  const names: string[] = [];
  const bindsLayoutEffect = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isIdentifier(node) && node.text === "useLayoutEffect") return true;
    return ts.forEachChild(node, bindsLayoutEffect) ?? false;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && bindsLayoutEffect(node.initializer)) {
      names.push(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

function layoutEffectCalls(source: ts.SourceFile): number {
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && LAYOUT_EFFECTS.has(calleeName(node) ?? "")) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
}

describe("the check itself", () => {
  const card = (deps: string) => [
    "function Card() {",
    "  const [notch, setNotch] = useState(0);",
    "  useBeforePaint(() => {",
    "    const overflow = foot.scrollWidth - foot.clientWidth;",
    "    setNotch(n => nextNotch(n, overflow));",
    `  }${deps});`,
    "}",
  ].join("\n");

  it("sees the card's foot as it was: measured and set after every render", () => {
    expect(setsAfterEveryRender(parse("card.tsx", card("")))).toEqual([{ line: 3, setters: ["setNotch"] }]);
  });

  it("passes the foot as it is: measured when what it reads changes", () => {
    expect(setsAfterEveryRender(parse("card.tsx", card(", [footKey, notch]")))).toEqual([]);
  });

  it("passes a set made in the next frame, which is no commit of this run", () => {
    const later = [
      "useLayoutEffect(() => {",
      "  const next = measure();",
      "  const frame = requestAnimationFrame(() => { setChrome(next); });",
      "  return () => cancelAnimationFrame(frame);",
      "});",
    ].join("\n");
    expect(setsAfterEveryRender(parse("layer.tsx", later))).toEqual([]);
  });

  it("passes an attribute set on the page, which is no state of React's", () => {
    const page = "useLayoutEffect(() => { el.setAttribute(\"data-size\", String(size)); el.style.setProperty(\"--w\", w); });";
    expect(setsAfterEveryRender(parse("split.tsx", page))).toEqual([]);
  });

  it("sees React.useLayoutEffect, and a set in a branch", () => {
    const branch = "React.useLayoutEffect(() => { if (open) setShown(true); else setShown(false); });";
    expect(setsAfterEveryRender(parse("pop.tsx", branch))).toEqual([{ line: 1, setters: ["setShown", "setShown"] }]);
  });
});

describe("a layout effect that sets state says what it depends on", () => {
  const files = webFiles();
  const sources = files.map(file => ({ file, source: parse(file) }));
  const found = sources.flatMap(({ file, source }) => {
    return setsAfterEveryRender(source).flatMap(({ line, setters }) =>
      [...new Set(setters)].map(setter => ({ key: `${rel(file)} ${setter}`, at: `${rel(file)}:${line} ${setter}` })));
  });

  it("in every file of the web app, but for the one on purpose", () => {
    expect(found.filter(f => !ON_PURPOSE.has(f.key)).map(f => f.at)).toEqual([]);
  });

  it("and the one on purpose is still there, so the list cannot outlive it", () => {
    for (const key of ON_PURPOSE) expect(found.map(f => f.key)).toContain(key);
  });

  it("knows every name a layout effect goes by, so none slips past under a new one", () => {
    const aliases = sources.flatMap(({ file, source }) => layoutEffectAliases(source).map(name => `${rel(file)} ${name}`));
    expect(aliases.length).toBeGreaterThan(0);
    expect(aliases.filter(alias => !LAYOUT_EFFECTS.has(alias.split(" ")[1]))).toEqual([]);
  });

  it("reads the board's cards, so it is not passing over nothing", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(layoutEffectCalls(parse(join(WEB, "components/AgentNode.tsx")))).toBeGreaterThanOrEqual(2);
  });
});
