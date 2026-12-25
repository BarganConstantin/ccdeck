/** A fresh random id, safe in any page. `crypto.randomUUID` exists only in a
 *  secure context, and a deck reached over the LAN is plain http, so calling it
 *  directly throws there. This asks for it, then builds a version 4 UUID from
 *  `crypto.getRandomValues` (which works everywhere), then falls back to a
 *  clock-and-Math.random id. Every form stays within letters, digits and `-`. */
export function randomId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch { /* not a secure context */ }
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6]! & 0x0f) | 0x40;
      b[8] = (b[8]! & 0x3f) | 0x80;
      const h = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    }
  } catch { /* fall through */ }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
