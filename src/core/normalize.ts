import type { Message } from "@earendil-works/pi-ai";
import type { NormalizedBlock } from "../types";
import { textOf } from "./content";
import { nestedCallsOf } from "./nested-calls";
import { sanitize } from "./sanitize";
import { fabricOperationsOf, fabricResultText } from "./fabric-trace";

type Call = Extract<NormalizedBlock, { kind: "tool_call" }>;

// One assistant batch at a time. Providers may reuse IDs or return parallel
// calls out of order. Never pair by proximity or across a new user turn.
const normalizeOne = (msg: Message, msgIndex: number, pending: Map<string, Call[]>): NormalizedBlock[] => {
  if (msg.role === "user") {
    const blocks: NormalizedBlock[] = [];
    const text = sanitize(textOf(msg.content));
    if (text) blocks.push({ kind: "user", text, sourceIndex: msgIndex });
    if (msg.content && typeof msg.content !== "string") {
      for (const part of msg.content) {
        if (part.type === "image") {
          blocks.push({ kind: "user", text: `[image: ${part.mimeType}]`, sourceIndex: msgIndex });
        }
      }
    }
    return blocks.length > 0 ? blocks : [{ kind: "user", text: "", sourceIndex: msgIndex }];
  }

  if ((msg as any).role === "bashExecution") {
    if ((msg as any).excludeFromContext) return [];
    const cmd = (msg as any).command ?? "";
    const out = (msg as any).output ?? "";
    const exit = (msg as any).exitCode;
    return [{ kind: "bash", command: cmd, output: out, exitCode: exit, sourceIndex: msgIndex }];
  }

  if (msg.role === "toolResult") {
    const result = {
      kind: "tool_result" as const,
      name: msg.toolName,
      text: sanitize(textOf(msg.content)),
      isError: msg.isError,
      sourceIndex: msgIndex,
    };
    const blocks: NormalizedBlock[] = [result];
    const waiting = pending.get(msg.toolCallId);
    const at = waiting?.findIndex(c => c.name === msg.toolName) ?? -1;
    if (waiting && at >= 0) {
      const [call] = waiting.splice(at, 1);
      call.result = result;
      if (msg.toolName !== "fabric_exec") {
        const nested = nestedCallsOf(msg);
        if (nested.length) call.nested = nested;
        if (msg.nestedCalls?.complete === false) call.incomplete = true;
      }
    }
    if (msg.toolName === "fabric_exec") {
      for (const operation of fabricOperationsOf((msg as any).details)) {
        const child = {
          kind: "tool_result" as const, name: operation.name,
          text: sanitize(fabricResultText(operation)),
          isError: operation.outcome !== "succeeded", sourceIndex: msgIndex,
        };
        blocks.push({
          kind: "tool_call", name: operation.name, args: operation.args,
          sourceIndex: msgIndex, result: child,
        }, child);
      }
    }
    return blocks;
  }

  if (msg.role === "assistant") {
    if (!msg.content) return [];
    if (typeof msg.content === "string") {
      return [{ kind: "assistant", text: sanitize(msg.content), sourceIndex: msgIndex }];
    }

    const blocks: NormalizedBlock[] = [];
    for (const part of msg.content) {
      if (part.type === "text") {
        blocks.push({ kind: "assistant", text: sanitize(part.text), sourceIndex: msgIndex });
      } else if (part.type === "thinking") {
        blocks.push({
          kind: "thinking",
          text: sanitize(part.thinking),
          redacted: part.redacted ?? false,
          sourceIndex: msgIndex,
        });
      } else if (part.type === "toolCall") {
        const call: Call = {
          kind: "tool_call",
          name: part.name,
          args: part.arguments,
          sourceIndex: msgIndex,
        };
        blocks.push(call);
        if (msg.stopReason === "aborted" || msg.stopReason === "error") {
          call.result = { text: "", isError: true };
        } else if (part.id) {
          const waiting = pending.get(part.id) ?? [];
          waiting.push(call);
          pending.set(part.id, waiting);
        }
      }
    }
    return blocks;
  }

  return [];
};

export const normalize = (messages: Message[]): NormalizedBlock[] => {
  const pending = new Map<string, Call[]>();
  return messages.flatMap((msg, i) => {
    if (msg.role === "assistant" || msg.role === "user") pending.clear();
    return normalizeOne(msg, i, pending);
  });
};
