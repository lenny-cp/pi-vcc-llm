import type { Message } from "@earendil-works/pi-ai";

export interface FileOps {
  readFiles?: string[];
  modifiedFiles?: string[];
  createdFiles?: string[];
}

/** A tool call another tool made while it ran (a codemode script's `tools.*` call), from Pi's `nestedCalls` record. */
export interface NestedCall {
  name: string;
  /** `{}` when Pi left the arguments out of the record (over its size limit). */
  args: Record<string, unknown>;
  /** Set only when the call did not succeed. */
  status?: "error" | "unfinished";
  error?: string;
}

export interface CallResult {
  text: string;
  isError: boolean;
  sourceIndex?: number;
  shared?: boolean;
}

export type NormalizedBlock =
  | { kind: "user"; text: string; sourceIndex?: number }
  | { kind: "assistant"; text: string; sourceIndex?: number }
  | { kind: "tool_call"; name: string; args: Record<string, unknown>; sourceIndex?: number; result?: CallResult; nested?: NestedCall[]; incomplete?: boolean }
  | { kind: "tool_result"; name: string; text: string; isError: boolean; sourceIndex?: number }
  | { kind: "bash"; command: string; output: string; exitCode: number | undefined; sourceIndex?: number }
  | { kind: "thinking"; text: string; redacted: boolean; sourceIndex?: number };
