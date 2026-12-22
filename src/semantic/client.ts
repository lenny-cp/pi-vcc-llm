import http from "node:http";
import https from "node:https";
import type { SemanticCompactionSettings } from "../core/settings";

// Node's global fetch (undici) fails any request whose response headers take
// longer than 300 s. A non-streamed completion only sends headers once it is
// done, which slow local models exceed; node:http has no such cap, so
// timeoutMs alone decides.
// Bound the buffered completion, independently of server-provided Content-Length.
// The expected semantic JSON is small; even 32768 generated tokens normally
// fit comfortably. This is a transport safety ceiling, not a token budget.
export const MAX_SEMANTIC_RESPONSE_BYTES = 4 * 1024 * 1024;

export const httpFetch = (url: string, init: RequestInit): Promise<Response> =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = (target.protocol === "https:" ? https : http).request(
      target,
      {
        method: init.method,
        headers: init.headers as Record<string, string>,
        signal: init.signal ?? undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("error", reject);
        res.on("aborted", () => reject(new SemanticClientError("network")));
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_SEMANTIC_RESPONSE_BYTES) {
            reject(new SemanticClientError("response-too-large"));
            res.destroy();
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          // Response forbids non-null bodies for 204, 205 and 304, even
          // when the Buffer is empty. Catch constructor errors here, not
          // outside this asynchronous event handler.
          try {
            const status = res.statusCode;
            if (status === undefined || status < 200 || status > 599) {
              reject(new SemanticClientError("network"));
              return;
            }
            const noBody = status === 204 || status === 205 || status === 304;
            resolve(new Response(noBody ? null : Buffer.concat(chunks), { status }));
          } catch {
            reject(new SemanticClientError("network"));
          }
        });
      },
    );
    request.on("error", reject);
    request.end(init.body as string);
  });

export type SemanticClientFailure =
  | "aborted"
  | "timeout"
  | "network"
  | "http"
  | "empty-response"
  | "response-too-large"
  | "truncated";

// E03-B1: only these provider error codes may ever be copied into telemetry.
// Unknown provider strings are compared against this list and dropped; the
// raw provider message is never stored or logged.
export const PROVIDER_ERROR_ALLOWLIST = ["structured_output_failed"] as const;
export type ProviderErrorCode = (typeof PROVIDER_ERROR_ALLOWLIST)[number];

export const SEMANTIC_FINISH_REASONS = ["stop", "length", "tool_calls", "content_filter", "other"] as const;
export type SemanticFinishReason = (typeof SEMANTIC_FINISH_REASONS)[number];

export interface SemanticUsageCounts {
  /** Provider-reported usage counts; null when missing/invalid. Never derived. */
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens?: number;
  totalTokens: number | null;
}

export const emptySemanticUsage = (): SemanticUsageCounts => ({
  promptTokens: null,
  completionTokens: null,
  totalTokens: null,
});

const usageCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Extract provider-reported usage verbatim per field (C1: no derivation of a
 * missing total from components, no assumption that usage equals measured
 * tokenization). Invalid or missing values stay null. */
export const extractSemanticUsage = (payload: unknown): SemanticUsageCounts => {
  const usage = (payload as { usage?: unknown } | null | undefined)?.usage;
  if (typeof usage !== "object" || usage === null) return emptySemanticUsage();
  const counts = usage as Record<string, unknown>;
  const details = counts.completion_tokens_details as { reasoning_tokens?: unknown } | undefined;
  const reasoningTokens = usageCount(details?.reasoning_tokens);
  return {
    promptTokens: usageCount(counts.prompt_tokens),
    completionTokens: usageCount(counts.completion_tokens),
    totalTokens: usageCount(counts.total_tokens),
    ...(reasoningTokens !== null ? { reasoningTokens } : {}),
  };
};

export const mapSemanticFinishReason = (value: unknown): SemanticFinishReason | null => {
  if (value === "stop" || value === "length" || value === "tool_calls" || value === "content_filter") {
    return value;
  }
  return typeof value === "string" && value.length > 0 ? "other" : null;
};

/** Best-effort allowlist extraction from a structured error body. Returns null
 * for anything not exactly on the allowlist; never returns provider text. */
export const allowlistedProviderErrorCode = (payload: unknown): ProviderErrorCode | null => {
  const body = payload as { error?: { code?: unknown }; code?: unknown } | null | undefined;
  const code = body?.error?.code ?? body?.code;
  return typeof code === "string"
    && (PROVIDER_ERROR_ALLOWLIST as readonly string[]).includes(code)
    ? (code as ProviderErrorCode)
    : null;
};

export interface SemanticClientErrorDetails {
  /** True once the local HTTP transport invocation has begun (C2: a dispatched
   * request is counted even when no HTTP response exists). */
  dispatched?: boolean;
  httpStatus?: number | null;
  providerErrorCode?: ProviderErrorCode | null;
  finishReason?: SemanticFinishReason | null;
  /** Provider-reported usage; C2 keeps usage from error responses too. */
  usage?: SemanticUsageCounts | null;
}

export class SemanticClientError extends Error {
  readonly code: SemanticClientFailure;
  readonly dispatched: boolean;
  readonly httpStatus: number | null;
  readonly providerErrorCode: ProviderErrorCode | null;
  readonly finishReason: SemanticFinishReason | null;
  readonly usage: SemanticUsageCounts | null;

  constructor(code: SemanticClientFailure, details: SemanticClientErrorDetails = {}) {
    super(code);
    this.name = "SemanticClientError";
    this.code = code;
    this.dispatched = details.dispatched ?? false;
    this.httpStatus = details.httpStatus ?? null;
    this.providerErrorCode = details.providerErrorCode ?? null;
    this.finishReason = details.finishReason ?? null;
    this.usage = details.usage ?? null;
  }
}

export interface SemanticCompletionResult {
  content: string;
  finishReason: SemanticFinishReason | null;
  usage: SemanticUsageCounts;
  /** The actual observed HTTP status of the successful response (R05).
   * Callers must record this verbatim, never assume 200. */
  httpStatus: number;
}

export interface SemanticCompletionPrompts {
  system: string;
  user: string;
}

export interface SemanticJsonSchema {
  name: string;
  schema: Record<string, unknown>;
}

export const requestSemanticCompletion = async (options: {
  settings: SemanticCompactionSettings;
  /** Active pi model ID. Falls back to the legacy configured model for direct callers. */
  model?: string;
  prompts: SemanticCompletionPrompts;
  jsonSchema?: SemanticJsonSchema;
  signal?: AbortSignal;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}): Promise<SemanticCompletionResult> => {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", abortFromParent, { once: true });

  // R06: response handling — including body parsing — is inside the deadline.
  // A timer callback cannot run during synchronous parsing, so wall-clock
  // expiry is checked explicitly at every await boundary. This is the limit
  // of cancellation in single-threaded JavaScript: a long synchronous decode
  // delays the timer but is still detected here.
  const deadlineAt = Date.now() + options.settings.timeoutMs;
  const deadlineExpired = () => timedOut || Date.now() >= deadlineAt;

  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.settings.timeoutMs);

  try {
    const model = options.model ?? options.settings.model;
    const budgets = options.settings.modelBudgets;
    const effort = model && budgets && Object.hasOwn(budgets, model) ? budgets[model]?.reasoningEffort : undefined;
    const templateEffort = effort && ["low", "medium", "high", "xhigh"].includes(effort) ? effort : undefined;
    const isQwen4 = model?.toLowerCase().startsWith("qwen4-") ?? false;
    // Basalt's Mistral 5 Nano always reasons, even at effort "none" (low).
    // Reserve most of the existing completion allowance for the JSON payload.
    const isMistralNano = /^mistral[- ]5[- ]nano(?:[- ]|$)/i.test(model ?? "");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.settings.apiKey) {
      headers.authorization = `Bearer ${options.settings.apiKey}`;
    }
    let response: Response;
    // C2: the dispatch boundary. A pre-dispatch abort/policy rejection is not
    // a request; anything after this point counts as a dispatched attempt.
    let dispatched = false;
    try {
      if (controller.signal.aborted) throw new SemanticClientError("aborted");
      dispatched = true;
      response = await (options.fetchImpl ?? httpFetch)(options.settings.endpoint, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: options.prompts.system },
            { role: "user", content: options.prompts.user },
          ],
          max_tokens: options.settings.maxOutputTokens,
          temperature: options.settings.temperature,
          presence_penalty: 0,
          ...(options.settings.disableThinking
            ? {
                chat_template_kwargs: {
                  enable_thinking: false,
                  ...(templateEffort ? { reasoning_effort: templateEffort } : {}),
                },
                ...(isQwen4 ? { reasoning_effort: "off" } : {}),
                ...(isMistralNano ? {
                  reasoning_effort: "none",
                  reasoning_budget_tokens: Math.max(1, Math.min(256, Math.floor(options.settings.maxOutputTokens / 8))),
                } : {}),
              }
            : {}),
          ...(options.jsonSchema
            ? {
                response_format: {
                  type: "json_schema",
                  json_schema: {
                    name: options.jsonSchema.name,
                    strict: true,
                    schema: options.jsonSchema.schema,
                  },
                },
              }
            : {}),
        }),
      });
    } catch (error) {
      if (deadlineExpired()) throw new SemanticClientError("timeout", { dispatched });
      if (controller.signal.aborted) throw new SemanticClientError("aborted", { dispatched });
      if (error instanceof SemanticClientError) {
        // Any error surfacing from fetchImpl means the transport was
        // invoked: preserve its classification and mark it dispatched.
        throw new SemanticClientError(error.code, {
          dispatched: true,
          httpStatus: error.httpStatus,
          providerErrorCode: error.providerErrorCode,
          finishReason: error.finishReason,
        });
      }
      throw new SemanticClientError("network", { dispatched });
    }
    const httpStatus = response.status;
    if (deadlineExpired()) throw new SemanticClientError("timeout", { dispatched: true, httpStatus });
    if (controller.signal.aborted) throw new SemanticClientError("aborted", { dispatched: true, httpStatus });
    if (!response.ok) {
      // B1: classify the HTTP status and copy only an allowlisted provider
      // error code. The raw body/message is parsed only to compare against
      // the allowlist and is never stored.
      let providerErrorCode: ProviderErrorCode | null = null;
      // C2: usage from error responses with valid usage counts is preserved;
      // the raw body itself is parsed only for the allowlist and usage, and
      // is never stored.
      let errorUsage: SemanticUsageCounts | null = null;
      try {
        const body: unknown = await response.json();
        providerErrorCode = allowlistedProviderErrorCode(body);
        errorUsage = extractSemanticUsage(body);
      } catch {
        // A bodyless or malformed error body simply has no known code.
      }
      // R06: the error-body parse is response handling and stays inside the
      // deadline; an expired deadline classifies as timeout, not http.
      if (deadlineExpired()) {
        throw new SemanticClientError("timeout", { dispatched: true, httpStatus, usage: errorUsage });
      }
      if (controller.signal.aborted) {
        throw new SemanticClientError("aborted", { dispatched: true, httpStatus, usage: errorUsage });
      }
      throw new SemanticClientError("http", {
        dispatched: true, httpStatus, providerErrorCode, usage: errorUsage,
      });
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      // C2/R06: a body-parse failure after deadline expiry is a timeout —
      // terminal, never the retryable empty-response classification — and
      // admits no further request. Before expiry it stays a plain
      // empty-response.
      if (deadlineExpired()) {
        throw new SemanticClientError("timeout", { dispatched: true, httpStatus });
      }
      throw new SemanticClientError("empty-response", { dispatched: true, httpStatus });
    }
    // C2: the observations available from a parsed payload (finish reason and
    // provider-reported usage) are extracted BEFORE the post-parse deadline
    // and abort checks so those error paths never omit them.
    const choice = (payload as any)?.choices?.[0];
    const finishReason = mapSemanticFinishReason(choice?.finish_reason);
    const payloadUsage = extractSemanticUsage(payload);
    if (deadlineExpired()) {
      throw new SemanticClientError("timeout", {
        dispatched: true, httpStatus, finishReason, usage: payloadUsage,
      });
    }
    if (controller.signal.aborted) {
      throw new SemanticClientError("aborted", {
        dispatched: true, httpStatus, finishReason, usage: payloadUsage,
      });
    }
    // A length stop means cut-off JSON; name it instead of surfacing invalid-json.
    // C2 keeps provider-reported usage from these responses when present.
    if (choice?.finish_reason === "length") {
      throw new SemanticClientError("truncated", {
        dispatched: true, httpStatus, finishReason: "length", usage: payloadUsage,
      });
    }
    const content = choice?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new SemanticClientError("empty-response", {
        dispatched: true, httpStatus, finishReason, usage: payloadUsage,
      });
    }
    return { content, finishReason, usage: payloadUsage, httpStatus };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromParent);
  }
};
