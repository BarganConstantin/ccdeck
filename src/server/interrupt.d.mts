export type InterruptSource = "user" | "session" | "system";
export type InterruptReason = "stop" | "permission_denied" | "rewind" | "other";
export interface InterruptFacts { source: InterruptSource; reason: InterruptReason; at: number }
export const INTERRUPT: "Interrupt";
export const INTERRUPT_SINCE: string;
export function interruptOf(raw: unknown, at: number): InterruptFacts | null;
