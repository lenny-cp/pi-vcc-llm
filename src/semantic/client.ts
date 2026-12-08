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

export class SemanticClientError extends Error {
  readonly code: SemanticClientFailure;

  constructor(code: SemanticClientFailure) {
    super(code);
    this.name = "SemanticClientError";
    this.code = code;
  }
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
}): Promise<string> => {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", abortFromParent, { once: true });

  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.settings.timeoutMs);

  try {
    const model = options.model ?? options.settings.model;
    const isQwen4 = model?.toLowerCase().startsWith("qwen4-") ?? false;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.settings.apiKey) {
      headers.authorization = `Bearer ${options.settings.apiKey}`;
    }
    let response: Response;
    try {
      if (controller.signal.aborted) throw new SemanticClientError("aborted");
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
                chat_template_kwargs: { enable_thinking: false },
                ...(isQwen4 ? { reasoning_effort: "off" } : {}),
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
      if (timedOut) throw new SemanticClientError("timeout");
      if (controller.signal.aborted) throw new SemanticClientError("aborted");
      if (error instanceof SemanticClientError) throw error;
      throw new SemanticClientError("network");
    }
    if (timedOut) throw new SemanticClientError("timeout");
    if (controller.signal.aborted) throw new SemanticClientError("aborted");
    if (!response.ok) throw new SemanticClientError("http");

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new SemanticClientError("empty-response");
    }
    if (timedOut) throw new SemanticClientError("timeout");
    if (controller.signal.aborted) throw new SemanticClientError("aborted");
    const choice = (payload as any)?.choices?.[0];
    // A length stop means cut-off JSON; name it instead of surfacing invalid-json.
    if (choice?.finish_reason === "length") throw new SemanticClientError("truncated");
    const content = choice?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new SemanticClientError("empty-response");
    }
    return content;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromParent);
  }
};
