// What a session started on a task is first told, and what it is called.
import { describe, it, expect } from "vitest";
import { htmlToText, readyForFirstMessage, taskName, taskOf, taskPrompt, taskStart, trimText, withoutControls, TASK_DESCRIPTION_MAX, TASK_NAME_MAX } from "../session-task";
import { askNewSessionOn, askedTask, clearAskedTask, holdFirstMessage, takeFirstMessage } from "../terminal-task";

const task = { key: "PAY-123", summary: "Fix the checkout total", url: "https://jira.example.test/browse/PAY-123", type: "Bug", status: "In Progress" };

describe("the first message", () => {
  it("names the task, its kind and status, its link and its description", () => {
    expect(taskPrompt(task, "Totals drop the tax line.")).toBe(
      "Work on Jira task PAY-123: Fix the checkout total\n\nType: Bug · Status: In Progress\nhttps://jira.example.test/browse/PAY-123\n\nDescription:\nTotals drop the tax line.");
  });
  it("leaves out what it does not have", () => {
    expect(taskPrompt({ key: "A-1", summary: "Only a title", url: "" })).toBe("Work on Jira task A-1: Only a title");
    expect(taskPrompt({ key: "A-1", summary: "T", url: "https://x.test/A-1", type: "Task" })).toBe("Work on Jira task A-1: T\n\nType: Task\nhttps://x.test/A-1");
  });
  it("cuts a long description to a sane length, at a word, with an ellipsis", () => {
    const long = "word ".repeat(2000);
    const prompt = taskPrompt(task, long);
    const body = prompt.split("Description:\n")[1];
    expect(Array.from(body).length).toBeLessThanOrEqual(TASK_DESCRIPTION_MAX + 1);
    expect(body.endsWith("word…")).toBe(true);
    expect(trimText("short", 10)).toBe("short");
  });
  it("takes out every character a terminal would act on, from every part of the task", () => {
    // An end-of-paste marker then Shift+Tab and Enter, in the title, the kind,
    // the status, the link and the description: none may reach the agent as keys.
    const keys = "\u001b[201~\u001b[Z\r\u0003\u009b2J\u007f\u0000";
    const hostile = { key: `PAY-1${keys}`, summary: `Fix${keys} it`, url: `https://x.test/PAY-1${keys}`, type: `Bug${keys}`, status: `Open${keys}` };
    const prompt = taskPrompt(hostile, `Line one${keys}\nLine two\tend`);
    // eslint-disable-next-line no-control-regex
    expect(prompt).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    expect(prompt).toContain("[201~[Z");
    expect(prompt).toContain("Line two\tend");
    // eslint-disable-next-line no-control-regex
    expect(taskName(hostile)).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(withoutControls("a\r\nb\rc")).toBe("a\nb\nc");
    // An escape spelled as an HTML entity in a rendered description is read, then taken out.
    expect(htmlToText("<p>a&#27;[201~b&#155;c</p>")).toBe("a[201~bc");
  });
  it("keeps the title to one line", () => {
    expect(taskPrompt({ ...task, summary: "Two\nlines   here" })).toMatch(/^Work on Jira task PAY-123: Two lines here\n/);
  });
  it("carries text that looks like shell or markup as plain words, unchanged", () => {
    const odd = "Run `rm -rf /`; echo $(whoami) && \"quoted\" 'single' <b>tag</b> 日本語 👨‍👩‍👧";
    expect(taskPrompt(task, odd)).toContain(odd);
  });
  it("is nothing without a task, and nothing for a plain terminal", () => {
    expect(taskStart("claude", null)).toBeNull();
    expect(taskStart("shell", taskOf("c", task))).toBeNull();
    expect(taskStart("codex", taskOf("c", task), "d")?.prompt).toMatch(/^Work on Jira task PAY-123: /);
  });
});

describe("the session's name", () => {
  it("is the key and the title, cut to one short line", () => {
    expect(taskName(task)).toBe("PAY-123 Fix the checkout total");
    const name = taskName({ key: "PAY-1", summary: `${"long ".repeat(60)}` });
    expect(Array.from(name).length).toBeLessThanOrEqual(TASK_NAME_MAX + 1);
    expect(name.startsWith("PAY-1 long")).toBe(true);
  });
});

describe("a description as plain text", () => {
  it("keeps paragraphs, lists and line breaks, and drops tags and entities", () => {
    const html = '<p>Totals &amp; tax</p><ul><li>one</li><li>two &lt;b&gt;</li></ul><p>a<br/>b</p><script>alert(1)</script>';
    expect(htmlToText(html)).toBe("Totals & tax\n\n- one\n- two <b>\n\na\nb");
    const jira = "<p>Steps</p><ul><li><p>one</p></li><li><p>two</p></li></ul>"
      + "<table><tbody><tr><th><p>Step</p></th><th><p>Owner</p></th></tr><tr><td><p>Design</p></td><td><p>Alex</p></td></tr></tbody></table>";
    const server = "<h2>Why</h2>\n<p>Short.</p>\n<ul>\n\t<li>Card</li>\n\t<li>Pay</li>\n</ul>\n"
      + "<table><tbody>\n<tr>\n<th>Step</th>\n<th>Owner</th>\n</tr>\n<tr>\n<td>Build</td>\n<td>Jane</td>\n</tr>\n</tbody></table>\n<pre>a\n  b</pre>";
    expect(htmlToText(server), "Jira Server's own line breaks between tags").toBe("Why\n\nShort.\n\n- Card\n- Pay\n\nStep  Owner\nBuild  Jane\n\na\n  b");
    expect(htmlToText(jira), "Jira's paragraphs inside items and cells").toBe("Steps\n\n- one\n- two\n\nStep  Owner\nDesign  Alex");
  });
  it("is empty for nothing", () => {
    expect(htmlToText("")).toBe("");
    expect(htmlToText(null)).toBe("");
  });
  it("drops control characters", () => {
    expect(htmlToText("<p>a\u0000b\u001bc</p>")).toBe("abc");
  });
});

describe("when an agent can be told", () => {
  it("needs a drawn screen that is not asking a question", () => {
    expect(readyForFirstMessage("")).toBe(false);
    expect(readyForFirstMessage("Claude Code\n> ")).toBe(true);
    expect(readyForFirstMessage("Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit")).toBe(false);
    expect(readyForFirstMessage("Do you trust the contents of this directory? Press enter to continue")).toBe(false);
  });
});

describe("the hand-offs", () => {
  it("keeps a first message once, by its launch key", () => {
    holdFirstMessage("k1", { prompt: "p", name: "n" });
    expect(takeFirstMessage("k2")).toBeNull();
    expect(takeFirstMessage("k1")).toEqual({ prompt: "p", name: "n" });
    expect(takeFirstMessage("k1")).toBeNull();
    holdFirstMessage("", { prompt: "p", name: "n" });
    holdFirstMessage("k3", { prompt: "", name: "n" });
    expect(takeFirstMessage("")).toBeNull();
    expect(takeFirstMessage("k3")).toBeNull();
  });
  it("keeps the newest few", () => {
    for (let i = 0; i < 10; i++) holdFirstMessage(`m${i}`, { prompt: `p${i}`, name: "n" });
    expect(takeFirstMessage("m0")).toBeNull();
    expect(takeFirstMessage("m9")?.prompt).toBe("p9");
  });
  it("holds the task a panel asks New session to open on, until it is cleared", () => {
    const t = taskOf("c", task);
    askNewSessionOn(t);
    expect(askedTask()).toBe(t);
    expect(askedTask()).toBe(t);
    clearAskedTask();
    expect(askedTask()).toBeNull();
  });
});
