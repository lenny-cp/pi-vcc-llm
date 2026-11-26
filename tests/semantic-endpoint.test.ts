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
