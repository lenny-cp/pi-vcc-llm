import type { BudgetHost } from "./semantic-budget";
import type { PiVccCompactionDetails as Details } from "../details";
import { committedCheckpoints } from "../semantic/memory";
import { updatePlan } from "../semantic/incremental";
import { readSemanticAttempts, readSummaryBudget, validateSemanticAttemptsInReport } from "./compaction-report";
import { indexedFileCount } from "./file-index";
import type { SemanticCompactionSettings } from "./settings";

type Tone = "success" | "accent" | "warning" | "error";
type Theme = { fg: (tone: Tone, text: string) => string };
const number = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const fmt = (n?: number | null) => n == null ? "?" : n.toLocaleString("en-US");
const short = (n?: number | null) => n == null ? "?" : n < 1000 ? String(n) :
  (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
const time = (ms: number) => ms < 60000 ? (ms / 1000).toFixed(1) + "s" :
  Math.floor(ms / 60000) + "m " + Math.floor(ms / 1000) % 60 + "s";
const paint = (theme: Theme | undefined, tone: Tone, text: string) => theme?.fg?.(tone, text) ?? text;
const failures = new Set(["timeout", "truncated", "network", "http", "aborted", "invalid-json", "empty-response",
  "empty-candidate", "schema-validation", "persistence", "response-too-large", "endpoint-policy", "insufficient-context", "internal"]);

function cutsOf(branch: unknown[]) {
  return branch.flatMap((entry, index) => {
    const cut = entry as { type?: string; details?: Details; summary?: string };
    const d = cut?.details;
    if (cut?.type !== "compaction" || d?.compactor !== "pi-vcc") return [];
    const report = d.report?.schemaVersion === 1 ? d.report : undefined;
    const sem = report?.semantic;
    const plan = d.updatePlan?.schemaVersion === 1 ? d.updatePlan : undefined;
    const mode = plan?.mode === "delta" ? "Δ" : plan?.mode === "full" ? "Full" : "";
    const status = sem?.status ?? d.semanticCompaction?.status;
    const reason = sem?.failureCode ?? d.semanticCompaction?.failureCode;
    const state = status === "disabled" ? "deterministic" :
      status === "success" && sem?.memory === "fresh" ? "fresh" :
      status === "failed" && sem?.memory === "stale" ? "stale" :
      status === "failed" && sem?.memory === "none" ? "none" : "unknown";
    const attempts = validateSemanticAttemptsInReport(report) === "contradictory" ? undefined :
      readSemanticAttempts(report?.semanticAttempts).value?.attempts;
    const output = attempts?.map(a => number(a.usage.completionTokens)) ?? [];
    const tokens = output.reduce<number>((total, n) => total + (n ?? 0), 0);
    const missing = output.filter(n => n === undefined).length;
    const budget = readSummaryBudget(report?.summaryBudget).value;
    const chars = number(report?.summaryChars) ?? (typeof cut.summary === "string" ? cut.summary.length : undefined);
    const max = budget?.maxChars;
    const over = budget?.status === "infeasible" || (!!max && chars !== undefined && chars > max);
    const near = !!max && chars !== undefined && chars >= max * 0.9;
    const issue = d.semanticCompaction?.schemaIssue;
    return [{ d, index, mode, state, report, plan, chars, max, over, near, tokens, missing,
      failed: status === "failed", failure: reason && failures.has(reason) ? reason : "failed",
      lastReasoning: number(attempts?.at(-1)?.usage.reasoningTokens),
      lastOutput: output.at(-1), requests: attempts?.length, ms: number(d.preparationMs),
      issue: typeof issue === "string" ? issue.replace(/\s+/g, " ").slice(0, 160) : undefined }];
  });
}

type Cut = ReturnType<typeof cutsOf>[number];

function describe(cuts: Cut[], theme?: Theme) {
  const last = cuts.at(-1)!;
  const { mode, state, failed, plan, failure, over, near, requests, missing, tokens } = last;
  const prior = cuts.findLastIndex(c => c.state === "fresh");
  const age = prior >= 0 ? cuts.length - 1 - prior : plan?.ageBefore != null ? plan.ageBefore + 1 : null;
  const repeated = failed && cuts.at(-2)?.failed;
  const retry = requests !== undefined && requests > 1;
  const tone: Tone = over || repeated || state === "none" ? "error" :
    near || retry || state === "stale" || state === "unknown" || failed ? "warning" :
    state === "deterministic" ? "accent" : "success";
  const label = state === "stale" && age !== null ? `stale (${age} cut${age === 1 ? "" : "s"} ago)` :
    state === "none" ? "no memory" : state;
  const headline = [tone === "error" || tone === "warning" ? "⚠" : "", mode, failed ? "failed " + failure : "", label]
    .filter(Boolean).join(" ");
  const flags = [
    failed && "VCC fallback",
    last.lastReasoning !== undefined && `last reasoning ${fmt(last.lastReasoning)} tok`,
    retry && `retry ${requests}/2`,
    repeated && "repeated",
    plan?.reducedInput && "reduced input",
    last.d.retention?.policy === "cold-prefix" && "cold-prefix",
  ].filter(Boolean);
  const output = failed && failure === "truncated" && last.lastOutput != null && plan?.outputTokens
    ? `last ${fmt(last.lastOutput)}/${fmt(plan.outputTokens)} tok`
    : requests ? (missing === requests ? "? tok" : fmt(tokens) + (missing ? "+? tok" : " tok")) : "";
  return { tone, headline: paint(theme, tone, headline), flags, output };
}

export function compactionNotice(branch: unknown[], theme?: Theme) {
  const cuts = cutsOf(branch);
  const last = cuts.at(-1);
  if (!last) return;
  const { report, d, chars, max, ms } = last;
  const { tone, headline, flags, output } = describe(cuts, theme);
  const files = indexedFileCount(branch);
  const processed = number(report?.sourceMessageCount) ?? number(d.sourceMessageCount);
  const kept = number(report?.retainedMessageCount) ?? number(d.keptCount);
  const estimate = number(report?.retainedTokensEstimate) ?? number(d.keptTokensEst);
  const first = [`${fmt(processed)} processed`, `${fmt(kept)} kept (~${short(estimate)} tok)`,
    ms != null && time(ms), files != null && `${fmt(files)} file${files === 1 ? "" : "s"}`].filter(Boolean);
  const size = chars != null ? `summary ${short(chars)}${max ? "/" + short(max) : ""} chars` : "";
  const second = [headline, ...flags, output, last.over ? "budget exceeded " + size : size].filter(Boolean);
  const tag = "pi-vcc #" + cuts.length;
  return { tone, text: tag + " │ " + first.join(" · ") + "\n" + " ".repeat(tag.length) + " │ " + second.join(" · ") };
}

// This is usage reported for a later request. It can include new turns and tool
// results. Never fill tokensAfter or calculate a compression ratio from it.
function nextInput(branch: unknown[], last: Cut) {
  for (const value of branch.slice(last.index + 1)) {
    const e = value as { type?: string; message?: { role?: string; usage?: Record<string, number>; stopReason?: string } };
    if (e?.type === "compaction") return;
    if (e?.type !== "message" || e.message?.role !== "assistant") continue;
    const { usage, stopReason } = e.message;
    if (!usage || stopReason === "error" || stopReason === "aborted") return;
    const input = number(usage.input), read = number(usage.cacheRead), write = number(usage.cacheWrite);
    if (input === undefined || read === undefined || write === undefined) return;
    return input + read + write || undefined;
  }
}

export function sessionStatistics(branch: unknown[], settings: SemanticCompactionSettings, model?: string, theme?: Theme, host?: BudgetHost) {
  const cuts = cutsOf(branch);
  const last = cuts.at(-1);
  const snapshot = committedCheckpoints(branch, true).next().value;
  const plan = settings.enabled && settings.lifecycle && settings.incremental
    ? updatePlan(branch, snapshot?.index ?? -1, !!snapshot?.active, settings, model, host) : undefined;
  const budget = plan?.adaptiveBudget;
  const preview = budget && plan
    ? `${fmt(plan.outputTokens)} tok / ${fmt(budget.timeoutMs)} ms · ${budget.reason} · ${budget.observations} prior` : "";
  if (!last) return "pi-vcc · No VCC compactions on the active branch yet." +
    (preview ? "\nNext Full budget        " + preview : "");
  const stats = describe(cuts, theme);
  const count = (state: string) => cuts.filter(c => c.state === state).length;
  const fresh = count("fresh");
  const hybrid = fresh + count("stale") + count("none");
  const durations = cuts.flatMap(c => c.ms === undefined ? [] : [c.ms]);
  const total = durations.reduce((a,b) => a+b, 0);
  const sum = cuts.reduce((n,c) => n+c.tokens, 0);
  const missing = cuts.reduce((n,c) => n+c.missing, 0);
  const known = cuts.reduce((n,c) => n+(c.requests ?? 0), 0) - missing;
  const untracked = cuts.filter(c => c.state !== "deterministic" && c.requests === undefined).length;
  const output = known ? fmt(sum) + " tok" : missing || untracked ? "unknown" : "0 tok";
  const snapshots = Array.from(committedCheckpoints(branch, false)).length;
  const next = !settings.enabled ? "deterministic" : plan?.mode === "delta" ? "Δ" : "Full";
  const nextTokens = nextInput(branch, last);
  const percent = last.max && last.chars != null ? " (" + (100 * last.chars / last.max).toFixed(1) + "%)" : "";
  const row = (key: string, value: string | number) => key.padEnd(24) + value;
  return [
    paint(theme, "accent", "VCC Session Statistics · active branch"),
    row("Compactions", cuts.length),
    row("Full / Delta", cuts.filter(c => c.mode === "Full").length + " / " + cuts.filter(c => c.mode === "Δ").length +
      " · unclassified " + cuts.filter(c => !c.mode).length),
    row("Fresh memory", hybrid ? `${fresh}/${hybrid} (${(100*fresh/hybrid).toFixed(1)}% of classified semantic cuts)` : "—"),
    row("Stale memory", count("stale")),
    row("Failed without memory", count("none")),
    row("Deterministic / unknown", count("deterministic") + " / " + count("unknown")),
    "",
    row("Semantic output", output + (missing ? ` · ${missing} attempt${missing === 1 ? "" : "s"} unknown` : "") +
      (untracked ? ` · ${untracked} cut${untracked === 1 ? "" : "s"} untracked` : "")),
    row("Average VCC duration", durations.length ? time(total / durations.length) : "—"),
    row("Total VCC duration", (durations.length ? time(total) : "—") + ` (${durations.length}/${cuts.length} timed)`),
    row("Summary budget", fmt(last.chars) + (last.max ? "/" + fmt(last.max) : "") + " chars" + percent + (last.over ? " · infeasible" : "")),
    ...(nextTokens ? [row("Next request input", fmt(nextTokens) + " tok incl. cache")] : []),
    row("Indexed files", fmt(indexedFileCount(branch))),
    row("Active constraints", fmt(snapshot?.active?.constraints.length)),
    row("Active decisions", fmt(snapshot?.memory.decisions.filter(d => d.status === "active").length)),
    row("Historical snapshots", snapshots),
    "",
    row("Last update", [stats.headline, ...stats.flags, stats.output].filter(Boolean).join(" · ")),
    ...(last.issue ? [row("Last schema issue", last.issue)] : []),
    row("Next planned update", next),
    ...(preview ? [row("Next semantic budget", preview)] : []),
  ].join("\n");
}
