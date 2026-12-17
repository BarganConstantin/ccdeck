import { describe, expect, it } from "vitest";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { shortPreview } from "../tool-calls";

// The bundle pulls in the i18n catalogs, which vite finds by import.meta.glob;
// esbuild alone has no glob, and the memory check needs no text.
const noGlob = { "import.meta.glob": "__noGlob" };
const NO_GLOB = "globalThis.__noGlob = () => ({});\n";

describe("tool preview retention", () => {
  it("keeps the same visible preview for strings, structured results and Unicode", () => {
    for (const value of ["hello", "x".repeat(100), { output: "x".repeat(100) }, "🙂".repeat(100)]) {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      expect(shortPreview(value)).toBe(text.length > 80 ? text.slice(0, 79) + "…" : text);
    }
  });
  it("reads the same 80 characters JSON.stringify gives, for any shape, without walking a huge input", () => {
    const shapes: unknown[] = [
      { command: "git status", description: "a ".repeat(60) },
      ["a", 1, null, true, { k: undefined, n: NaN, f: () => 1 }, [undefined]],
      { nested: { deeper: { list: [1, 2, 3, { x: "y".repeat(200) }] } }, "ke\"y": "line\nbreak" },
      { a: 1 },
      { skipped: undefined, kept: 2 },
      42, true, [],
    ];
    for (const v of shapes) {
      const full = JSON.stringify(v);
      expect(shortPreview(v)).toBe(full.length > 80 ? full.slice(0, 79) + "…" : full);
    }
    // 5 MB in one field and 200,000 fields in another: each is cut where the
    // preview is, so the cost does not follow the size. A getter past the cut
    // that throws is never reached.
    const big = { content: "z".repeat(5_000_000), rest: Array.from({ length: 200_000 }, (_, i) => i) };
    let touched = 0;
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 50; i++) wide["k" + i] = i;
    Object.defineProperty(wide, "late", { enumerable: true, get() { touched++; return 1; } });
    expect(shortPreview(big)).toBe(JSON.stringify(big).slice(0, 79) + "…");
    const got = shortPreview(wide);
    expect(touched, "stringified only up to the cut").toBe(0);
    expect(got).toBe(JSON.stringify(wide).slice(0, 79) + "…");
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) shortPreview(big);
    expect(performance.now() - t0, "200 previews of a 5 MB input").toBeLessThan(200);
  });
  it("says a field the hook cut as the note, and a bigint as itself", () => {
    expect(shortPreview({ ccdeck_truncated: true, chars: 5_000_000 })).toMatch(/\S/);
    expect(shortPreview({ ccdeck_truncated: true, chars: 5_000_000 })).not.toContain("ccdeck_truncated");
    expect(shortPreview({ a: { ccdeck_truncated: true, chars: 5_000_000 } })).not.toContain("ccdeck_truncated");
    expect(shortPreview(10n)).toBe("10");
  });
  it("releases trimmed inputs while keeping every tool and recent full input", () => {
    const bundle = buildSync({ entryPoints: [fileURLToPath(new URL("../reducer.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", write: false, define: noGlob }).outputFiles[0].text;
    const script = NO_GLOB + bundle + `
      let state=initialState(),seq=0;
      function event(payload){state=applyEvent(state,{seq:++seq,epoch:"memory",receivedAt:Date.now(),source:"hook",payload:{session_id:"synthetic",...payload}})}
      global.gc();const before=process.memoryUsage().heapUsed;
      event({hook_event_name:"SessionStart",cwd:"/synthetic"});
      for(let i=0;i<80;i++){
        event({hook_event_name:"PreToolUse",tool_name:"Write",tool_use_id:"t"+i,tool_input:{content:String(i)+"x".repeat(1048576)}});
        event({hook_event_name:"PostToolUse",tool_name:"Write",tool_use_id:"t"+i,tool_response:{ok:true}});
      }
      global.gc();const tools=[...state.agents.values()].flatMap(a=>a.tools);
      console.log(JSON.stringify({tools:tools.length,fullInputs:tools.filter(t=>t.input!==undefined).length,retained:process.memoryUsage().heapUsed-before}));
    `;
    const result = spawnSync(process.execPath, ["--expose-gc", "--input-type=module"], { input: script, encoding: "utf8", timeout: 15000 });
    expect(result.status, `${result.error ?? ""} ${result.signal ?? ""} ${result.stderr}`).toBe(0);
    const reading = JSON.parse(result.stdout);
    expect(reading.tools).toBe(80);
    expect(reading.fullInputs).toBe(5);
    expect(reading.retained).toBeLessThan(35 * 1024 * 1024);
  });

  it("does not retain large result strings through tiny previews", () => {
    const bundle = buildSync({ entryPoints: [fileURLToPath(new URL("../tool-calls.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", write: false, define: noGlob }).outputFiles[0].text;
    const script = NO_GLOB + bundle + `
      global.gc(); const before=process.memoryUsage().heapUsed;
      const previews=[];
      for(let i=0;i<60;i++) previews.push(shortPreview({output: String(i)+"x".repeat(1048576)}));
      global.gc(); console.log(JSON.stringify({chars:previews.reduce((n,s)=>n+s.length,0),retained:process.memoryUsage().heapUsed-before}));
    `;
    const result = spawnSync(process.execPath, ["--expose-gc", "--input-type=module"], { input: script, encoding: "utf8", timeout: 15000 });
    expect(result.status, `${result.error ?? ""} ${result.signal ?? ""} ${result.stderr}`).toBe(0);
    const reading = JSON.parse(result.stdout);
    expect(reading.chars).toBe(4800);
    expect(reading.retained).toBeLessThan(4 * 1024 * 1024);
  });
});
