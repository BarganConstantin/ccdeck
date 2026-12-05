export const REPORT_MAX_DAYS: number;
export const REPORT_DEFAULT_DAYS: number;
export const TOP_SESSIONS: number;
export const UNKNOWN_PROJECT: string;
export function reportDays(raw: unknown): number | null;
export function scrub(text: unknown, home?: string): string;
export function projectName(cwd: unknown, home?: string): string | null;
export function fmtTokens(raw: number): string;
export function fmtUsd(raw: number): string;
export function fmtDuration(ms: number): string | null;
export interface UsageReportInput {
  range?: unknown;
  days?: number;
  now?: number;
  version?: string;
  home?: string;
  sessions?: ReadonlyArray<Record<string, unknown>>;
  accounts?: ReadonlyArray<Record<string, unknown>>;
}
export function buildUsageReport(input?: UsageReportInput): string;
