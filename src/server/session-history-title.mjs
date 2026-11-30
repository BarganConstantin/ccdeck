// A short, local label for a saved session that has no name of its own.
//
// The history reader looks at the head of a transcript and, when no ccdeck
// name or provider title exists, takes the first thing the person actually
// typed. Hook output, slash-command wrappers, reminders, tool results and
// image-only messages are not that. Only the short label leaves this module.

export const LABEL_MAX = 80;
const LABEL_MIN_WORD_END = 40;

// Blocks the tools wrap around or write beside a person's words.
const BLOCK = /<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|command-name|command-message|command-args|user-prompt-submit-hook|ide_opened_file|ide_selection|environment_context|user_instructions|instructions|task-notification)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi;
const COMMAND = /<command-(?:name|message|args)\b|<local-command-std(?:out|err)\b/i;
const PLACEHOLDER = /\[(?:Image|Pasted text|Pasted image|Request interrupted)[^\]]*\]/gi;
const NOISE = /^(?:Caveat: The messages below|Stop hook feedback|[A-Za-z]+ hook (?:feedback|output|error)|# AGENTS\.md instructions|<hook|\[hook)/i;

/** One line of the person's own words, or "" when the text carries none. */
export function promptLabel(text) {
  if (typeof text !== "string" || !text) return "";
  // A slash command is the tool talking: its wrapper, its output, its args.
  if (COMMAND.test(text)) return "";
  const plain = text.replace(BLOCK, " ").replace(PLACEHOLDER, " ").replace(/[\x00-\x1f\x7f\s]+/g, " ").trim();
  if (!plain || NOISE.test(plain)) return "";
  const chars = Array.from(plain);
  if (chars.length <= LABEL_MAX) return plain;
  let cut = chars.slice(0, LABEL_MAX).join("");
  const space = cut.lastIndexOf(" ");
  if (space >= LABEL_MIN_WORD_END) cut = cut.slice(0, space);
  return `${cut.replace(/[\s,;:.\-–—]+$/, "")}…`;
}

/** The label of a Claude `user` row, or "" for anything that is not a person typing. */
export function claudePromptLabel(row) {
  if (row?.type !== "user" || row.isMeta || row.isSidechain || row.toolUseResult !== undefined) return "";
  const message = row.message;
  if (message?.role && message.role !== "user") return "";
  const content = message?.content;
  if (typeof content === "string") return promptLabel(content);
  if (!Array.isArray(content)) return "";
  // A tool result or an image is not typed text; only text parts count.
  const text = content.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join(" ");
  return content.some(part => part?.type === "tool_result") && !text ? "" : promptLabel(text);
}

/** `typed` is what the person submitted; `context` the first user message of
 *  any kind. A rollout carries both, and the typed one wins. */
export function codexPromptLabels(obj) {
  const p = obj?.payload;
  if (!p) return null;
  if (obj.type === "event_msg") {
    if (p.type === "user_message" && typeof p.message === "string") return { typed: promptLabel(p.message) };
    if (p.type === "item_completed" && p.item?.type === "UserMessage" && Array.isArray(p.item.content)) {
      return { typed: promptLabel(p.item.content.map(part => typeof part?.text === "string" ? part.text : "").join(" ")) };
    }
  }
  if (obj.type === "response_item" && p.type === "message" && p.role === "user" && Array.isArray(p.content)) {
    return { context: promptLabel(p.content.map(part => typeof part?.text === "string" ? part.text : "").join(" ")) };
  }
  return null;
}
