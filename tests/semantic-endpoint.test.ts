import { describe, expect, test } from "bun:test";
import { resolveSemanticEndpoint, type SemanticCompactionSettings } from "../src/core/settings";

const settings = { endpoint: "http://127.0.0.1:8080/v1/chat/completions" } as SemanticCompactionSettings;

describe("resolveSemanticEndpoint", () => {
  test("follows the active local model's server", () => {
    const model = { api: "openai-completions", baseUrl: "http://127.0.0.1:8082/v1/" };
    expect(resolveSemanticEndpoint(settings, model)).toBe("http://127.0.0.1:8082/v1/chat/completions");
  });

  test("keeps the configured endpoint for remote, non-OpenAI or missing models", () => {
    expect(resolveSemanticEndpoint(settings, { api: "openai-completions", baseUrl: "https://api.example.com/v1" }))
      .toBe(settings.endpoint);
    expect(resolveSemanticEndpoint(settings, { api: "anthropic-messages", baseUrl: "http://localhost:9000" }))
      .toBe(settings.endpoint);
    expect(resolveSemanticEndpoint(settings, undefined)).toBe(settings.endpoint);
  });
});


describe("managed LIM semantic endpoint", () => {
  const managed = {
    id: "qwen4-35b-a3b",
    provider: "local-inference-manager",
    api: "openai-completions",
    baseUrl: "http://host.microsandbox.internal:8080/v1",
  };
  const remoteFallback = { ...settings, endpoint: "https://example.invalid/v1/chat/completions" };

  for (const host of ["127.0.0.1", "localhost", "[::1]", "host.microsandbox.internal"]) {
    for (const port of [8080, 8081, 8082]) {
      test("routes managed " + host + ":" + port + " to its own engine", () => {
        for (const suffix of ["/v1", "/v1/"]) {
          expect(resolveSemanticEndpoint(remoteFallback, {
            ...managed, baseUrl: "http://" + host + ":" + port + suffix,
          })).toBe("http://" + host + ":" + port + "/v1/chat/completions");
        }
      });
    }
  }

  test("invalid managed routes cannot fall back to another engine or remote endpoint", () => {
    for (const baseUrl of [
      "http://host.microsandbox.internal:9876/v1",
      "http://host.microsandbox.internal:8083/v1",
      "http://host.microsandbox.internal/v1",
      "https://host.microsandbox.internal:8080/v1",
      "http://host.microsandbox.internal.evil.invalid:8080/v1",
      "http://host.microsandbox.internal.:8080/v1",
      "http://user:pass@host.microsandbox.internal:8080/v1",
      "http://host.microsandbox.internal:8080/v1?x=1",
      "http://host.microsandbox.internal:8080/v1#x",
      "http://host.microsandbox.internal:8080/other",
      "http://host.microsandbox.internal:8080/other/../v1",
      "http://host.microsandbox.internal:8080/v1\n",
      "http://127.0.0.1:9000/v1",
      "http://192.168.1.1:8080/v1",
      "https://example.invalid/v1",
      "not a URL",
      undefined,
    ]) {
      expect(resolveSemanticEndpoint(remoteFallback, { ...managed, baseUrl })).toBeUndefined();
      expect(resolveSemanticEndpoint(settings, { ...managed, baseUrl })).toBeUndefined();
    }
  });

  test("rejects missing active model identity or incompatible managed API", () => {
    for (const id of [undefined, "", " ", " model "]) {
      expect(resolveSemanticEndpoint(settings, { ...managed, id })).toBeUndefined();
    }
    expect(resolveSemanticEndpoint(settings, { ...managed, api: "anthropic-messages" })).toBeUndefined();
  });

  test("does not automatically follow the sandbox alias for unrelated providers", () => {
    expect(resolveSemanticEndpoint(settings, { ...managed, provider: "other" })).toBe(settings.endpoint);
    expect(resolveSemanticEndpoint(settings, { ...managed, provider: undefined })).toBe(settings.endpoint);
  });
});
