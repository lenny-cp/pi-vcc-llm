import { describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  SemanticClientError,
  MAX_SEMANTIC_RESPONSE_BYTES,
  httpFetch,
  requestSemanticCompletion,
} from "../src/semantic/client";
import type { SemanticCompactionSettings } from "../src/core/settings";

const settings: SemanticCompactionSettings = {
  enabled: true,
  endpoint: "http://127.0.0.1:8080/v1/chat/completions",
  model: "default",
  apiKey: "secret",
  timeoutMs: 30000,
  maxInputChars: 80000,
  maxOutputTokens: 1600,
  temperature: 0.1,
  disableThinking: true,
  includeToolMetadata: true,
  maxThinkingChars: 0,
  maxToolOutputChars: 0,
  failureMode: "vcc-only",
  maxAttempts: 1,
};
const prompts = { system: "system", user: "user" };

describe("OpenAI-compatible semantic client", () => {
  test("sends chat completions parameters and optional bearer auth", async () => {
    let captured: { url?: string; init?: RequestInit } = {};
    const { content } = await requestSemanticCompletion({
      settings,
      model: "active-model",
      prompts,
      jsonSchema: {
        name: "semantic_memory",
        schema: { type: "object" },
      },
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        captured = { url: String(url), init };
        return new Response(JSON.stringify({
          choices: [{ message: { content: "{\"schemaVersion\":1}" } }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch,
    });
    expect(content).toBe("{\"schemaVersion\":1}");
    expect(captured.url).toBe(settings.endpoint);
    expect((captured.init?.headers as Record<string, string>).authorization).toBe("Bearer secret");
    const body = JSON.parse(String(captured.init?.body));
    expect(body.model).toBe("active-model");
    expect(body.max_tokens).toBe(1600);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "semantic_memory",
        strict: true,
        schema: { type: "object" },
      },
    });
    expect(body.messages).toEqual([
      { role: "system", content: "system" },
      { role: "user", content: "user" },
    ]);
  });

  test("scopes template effort and retains only reported reasoning counts on truncation", async () => {
    for (const [model, disableThinking, expected] of [
      ["target", true, "low"], ["target", false, undefined], ["other", true, undefined],
    ] as const) {
      let body: any;
      const call = requestSemanticCompletion({
        settings: { ...settings, disableThinking, modelBudgets: { target: { reasoningEffort: "low" } } },
        model, prompts,
        fetchImpl: (async (_url, init) => {
          body = JSON.parse(String(init?.body));
          return Response.json({ choices: [{ finish_reason: "length" }],
            usage: { completion_tokens: 80, completion_tokens_details: { reasoning_tokens: 42 } } });
        }) as typeof fetch,
      });
      await expect(call).rejects.toMatchObject({ code: "truncated", usage: { completionTokens: 80, reasoningTokens: 42 } });
      expect(body.chat_template_kwargs?.reasoning_effort).toBe(expected);
    }
  });

  test("bounds Mistral Nano reasoning and preserves Qwen4 and other model behavior", async () => {
    for (const [model, disableThinking, expectedEffort] of [
      ["qwen4-35b-a3b", true, "off"],
      ["qwen4-35b-a3b", false, undefined],
      ["Mistral-5-Nano-Preview MXFP4", true, "none"],
      ["mistral-5-nano-preview-mxfp4", true, "none"],
      ["Mistral-5-Nano-Preview MXFP4", false, undefined],
      ["mistral-5-small", true, undefined],
      ["other-model", true, undefined],
      ["other-model", false, undefined],
    ] as const) {
      let body: any;
      await requestSemanticCompletion({
        settings: { ...settings, disableThinking },
        model,
        prompts,
        fetchImpl: async (_url, init) => {
          body = JSON.parse(String(init.body));
          return new Response(JSON.stringify({
            choices: [{ message: { content: "{}" } }],
          }), { status: 200 });
        },
      });
      expect(body.reasoning_effort).toBe(expectedEffort);
      expect(body.reasoning_budget_tokens).toBe(expectedEffort === "none" ? 200 : undefined);
      expect(body.max_tokens).toBe(1600);
      expect(body.chat_template_kwargs).toEqual(
        disableThinking ? { enable_thinking: false } : undefined,
      );
    }
  });

  test("falls back to the legacy configured model for direct callers", async () => {
    let body: any;
    await requestSemanticCompletion({
      settings,
      prompts,
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({
          choices: [{ message: { content: "{}" } }],
        }), { status: 200 });
      }) as typeof fetch,
    });
    expect(body.model).toBe("default");
  });

  test("omits authorization when no key is configured", async () => {
    let headers: Record<string, string> = {};
    await requestSemanticCompletion({
      settings: { ...settings, apiKey: "" },
      prompts,
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        headers = init?.headers as Record<string, string>;
        return new Response(JSON.stringify({
          choices: [{ message: { content: "{}" } }],
        }), { status: 200 });
      }) as typeof fetch,
    });
    expect(headers.authorization).toBeUndefined();
  });

  test("classifies HTTP and empty-response failures", async () => {
    await expect(requestSemanticCompletion({
      settings,
      prompts,
      fetchImpl: (async () => new Response("no", { status: 500 })) as typeof fetch,
    })).rejects.toMatchObject({ code: "http" });

    await expect(requestSemanticCompletion({
      settings,
      prompts,
      fetchImpl: (async () => new Response(JSON.stringify({ choices: [] }), {
        status: 200,
      })) as typeof fetch,
    })).rejects.toMatchObject({ code: "empty-response" });

    await expect(requestSemanticCompletion({
      settings,
      prompts,
      fetchImpl: (async () => new Response(JSON.stringify({
        choices: [{ finish_reason: "length", message: { content: '{"schemaVersion":1,"goa' } }],
      }), { status: 200 })) as typeof fetch,
    })).rejects.toMatchObject({ code: "truncated" });
  });

  test("times out and honors a parent abort signal", async () => {
    const waitingFetch = (async (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      })) as typeof fetch;

    await expect(requestSemanticCompletion({
      settings: { ...settings, timeoutMs: 5 },
      prompts,
      fetchImpl: waitingFetch,
    })).rejects.toMatchObject({ code: "timeout" });

    const controller = new AbortController();
    controller.abort();
    try {
      await requestSemanticCompletion({
        settings,
        prompts,
        signal: controller.signal,
        fetchImpl: waitingFetch,
      });
      throw new Error("expected request to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(SemanticClientError);
      expect((error as SemanticClientError).code).toBe("aborted");
    }
  });
});

describe("httpFetch", () => {
  test("posts the body and returns status and payload; abort rejects", async () => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        if (body === "hang") return; // never answers
        res.statusCode = 201;
        res.end(`${req.method} ${req.headers["content-type"]} ${body}`);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    try {
      const response = await httpFetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(response.status).toBe(201);
      expect(await response.text()).toBe("POST application/json {}");
      const controller = new AbortController();
      const pending = httpFetch(url, { method: "POST", body: "hang", signal: controller.signal });
      controller.abort();
      await expect(pending).rejects.toThrow();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});


describe("semantic HTTP failure containment", () => {
  test("bodyless statuses resolve or fail normally rather than throwing from response callbacks", async () => {
    const server = createServer((req, res) => {
      req.resume();
      const status = Number(req.url?.slice(1));
      res.writeHead(status);
      res.end();
    });
    await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (const status of [204, 205, 304]) {
        const response = await httpFetch(`${base}/${status}`, { method: "POST", body: "{}" });
        expect(response.status).toBe(status);
        expect(await response.text()).toBe("");
        await expect(requestSemanticCompletion({
          settings: { ...settings, endpoint: `${base}/${status}`, timeoutMs: 2000 }, prompts,
        })).rejects.toMatchObject({ code: status === 304 ? "http" : "empty-response" });
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>(ok => server.close(() => ok()));
    }
  });

  test("oversized chunked response fails with bounded buffer, no body leakage", async () => {
    const server = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.write(Buffer.alloc(MAX_SEMANTIC_RESPONSE_BYTES, 120));
      res.end("overflow");
    });
    await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
    try {
      await expect(requestSemanticCompletion({
        settings: { ...settings, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, timeoutMs: 2000 },
        prompts,
      })).rejects.toMatchObject({ code: "response-too-large" });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(ok => server.close(() => ok()));
    }
  });

  test("interrupted response is rejected rather than waiting for the entire timeout", async () => {
    const server = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { "content-length": 1000 });
      res.write("partial", () => res.destroy());
    });
    await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
    try {
      await expect(requestSemanticCompletion({
        settings: { ...settings, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, timeoutMs: 2000 },
        prompts,
      })).rejects.toMatchObject({ code: "network" });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(ok => server.close(() => ok()));
    }
  });
});
