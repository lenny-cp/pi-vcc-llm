import { expect, test } from "bun:test";
import { isStatement, resolveQuote } from "../src/semantic/quotes";

const message = [
  "Resolve the environment. Do not", "deploy now. Bitte nur lesen", "",
  "Never do these:", "- write to the vault", "- use e.g. production keys", "  1. or staging keys", "",
  "Afterwards:", "", "report back",
].join("\r\n");

test("quotes resolve to the complete statement including negating context", () => {
  for (const [quote, statement] of [
    ["Resolve the environment.", "Resolve the environment."],
    ["Resolve the environment", "Resolve the environment."],
    ["Bitte nur lesen", "Bitte nur lesen"],
    ["Do not deploy now.", "Do not deploy now."],
    ["- write to the vault", "Never do these: write to the vault"],
    ["use e.g. production keys", "Never do these: use e.g. production keys"],
    ["or staging keys", "Never do these: use e.g. production keys or staging keys"],
    ["report back", "Afterwards: report back"],
  ]) {
    expect(resolveQuote(message, quote)).toBe(statement);
    expect(isStatement(message, statement)).toBe(true);
    expect(resolveQuote(message, statement)).toBe(statement);
  }
});

test("partial, ambiguous, empty and over-long quotes resolve to nothing", () => {
  for (const quote of ["deploy now.", "write", "to the vault", "", " - ", "...", "Do deploy now."])
    expect(resolveQuote(message, quote)).toBeUndefined();
  expect(resolveQuote("Always:\n- deploy\n\nNever:\n- deploy", "deploy")).toBeUndefined();
  expect(resolveQuote("y".repeat(230) + ":\n- deploy to test", "deploy to test")).toBeUndefined();
  expect(isStatement(message, "write to the vault")).toBe(false);
});

test("a wrapped line stands for its whole sentence", () => {
  expect(resolveQuote("Do not\ndeploy to production\nwithout review.", "deploy to production"))
    .toBe("Do not deploy to production without review.");
});

test("constraints stored before list support stay valid", () => {
  expect(isStatement("Rules:\n- Use German.\n- Stay brief.", "- Stay brief.")).toBe(true);
});
