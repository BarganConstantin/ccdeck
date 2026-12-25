// `crypto.randomUUID` is missing in a page that is not a secure context, which
// a deck opened over plain http on the LAN is. Every web id comes from
// randomId (src/web/random-id.ts), which has the fallback; a direct call
// anywhere else breaks over the LAN.
//
// Read, not run: the source, parsed by TypeScript, so a comment or a string
// can neither pass nor fail it.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const PKG_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const WEB = join(PKG_ROOT, "src/web");
const rel = (file: string) => relative(PKG_ROOT, file).split("\\").join("/");
const HELPER = "src/web/random-id.ts";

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

function directCalls(file: string): string[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "randomUUID") {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      found.push(`${rel(file)}:${line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("ids in the web app", () => {
  it("never call crypto.randomUUID directly; randomId does", () => {
    const direct = webFiles().filter(f => rel(f) !== HELPER).flatMap(directCalls);
    expect(direct, `call randomId() from src/web/random-id.ts instead: ${direct.join(", ")}`).toEqual([]);
  });
});
