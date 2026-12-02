import type { NormalizedBlock } from "../types";
import { nonEmptyLines, clip } from "../core/content";
import { collapseSkillLines } from "../core/skill-collapse";

const SCOPE_CHANGE_RE =
  /\b(instead|actually|change of plan|forget that|new task|switch to|now I want|pivot|let'?s do|stop .* and|stattdessen|eigentlich|planänderung|neue aufgabe|wechseln wir|lass uns|gehen wir|überspringen wir|bleiben wir)\b/i;

const TASK_RE =
  /\b(fix|implement|add|create|build|refactor|debug|investigate|update|remove|delete|migrate|deploy|test|write|set up|beheben|implementieren|hinzufügen|erstellen|bauen|refaktorieren|untersuchen|prüfen|aktualisieren|entfernen|löschen|migrieren|testen|schreiben|angehen|auflösen|weitermachen|umsetzen|umsetzung|beginnen|beginne|starten|starte)\b/i;

const NOISE_SHORT_RE = /^(ok|yes|no|sure|yeah|yep|go|hi|hey|thx|thanks|ok\b.*|y|n|k)\s*[.!?]*$/i;
const ACK_ONLY_RE =
  /^(?:ja|jep|okay|ok|super|perfekt|prima|danke|vielen dank|das wäre super|ja bitte|gerne)\s*[.!?]*$/i;
const ACK_PREFIX_RE =
  /^(?:(?:ja|jep|okay|ok|super|perfekt|prima|danke)\s*[,.:;-]?\s*)?(?:das wäre (?:super|gut|perfekt)\s*[,.:;-]?\s*)?(?:bitte\s+)?(?:und\s+)?/i;

// Reject lines that are clearly not user goals (pasted output, code, paths, tool dumps)
// or meta-prompt boilerplate (command templates like `/issues` that start with "For each issue:"
// followed by numbered "Read the issue in full..." steps).
const NON_GOAL_RE =
  /^\s*[\[│├└─╭╰]|```|^\s*(=[A-Z]+\(|function |const |let |var |import |export |class )|^(https?:|file:|\/[A-Za-z])|^\s*(?:"[A-Za-z]:\\[^"\n]*"|[A-Za-z]:\\\S*)\s*$|\\n|^\s*For each\b|\bin full\b[^\n]*\b(comments|issue|issues|PRs?|linked)\b/;

// Signals that the rest of the user message is a command template (e.g. /issues),
// in which case we should stop collecting goals at the signal line.
const TEMPLATE_SIGNAL_RE =
  /^\s*(For each\b|Do NOT implement\b|Analyze and propose\b|If Task\/context\b|Output:\s*$)/i;

const truncateAtTemplate = (lines: string[]): string[] => {
  const idx = lines.findIndex((l) => TEMPLATE_SIGNAL_RE.test(l));
  return idx >= 0 ? lines.slice(0, idx) : lines;
};

const stripLeadingBullet = (line: string): string =>
  line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").trim();

const MAX_GOAL_CHARS = 200;

const isSubstantiveGoal = (text: string): boolean => {
  const t = text.trim();
  if (t.length <= 5) return false;
  if (t.length > MAX_GOAL_CHARS) return false;
  if (NOISE_SHORT_RE.test(t)) return false;
  if (ACK_ONLY_RE.test(t)) return false;
  if (NON_GOAL_RE.test(t)) return false;
  return true;
};

// Test scope-change / task intent only on the leading portion of a user block
// so that pasted outputs below the actual instruction do not trigger matches.
const LEADING_CHARS = 200;

// Quoted strings and path-like tokens carry no intent, but two pasted paths alone
// push the actual instruction past the leading window.
const intentText = (text: string): string =>
  text.replace(/"[^"\n]*"|\S*[\\/]\S*/g, "").slice(0, LEADING_CHARS);

// A bare go-ahead ("ja bitte umsetzen", "please continue") has no goal of its own:
// it answers the assistant's last question, or just resumes after a stop.
const BARE_ANSWER_RE =
  /^(?:(?:ja|jep|yes|yep|ok|okay|sure|gerne|klar|super|perfekt|prima|bitte|please|und|and|dann|then)[\s,.!]*)*(?:continue|go on|go ahead|proceed|do it|weiter|mach weiter|weitermachen|fortfahren|machen|mach das|umsetzen|loslegen|los)?[\s,.!]*$/i;

// ponytail: sentence split on ". " / "! " misreads abbreviations like "z. B.";
// only the last sentence of the question line is kept.
const lastQuestion = (text: string): string | undefined => {
  const line = nonEmptyLines(text).slice(-3).reverse().find((l) => /\?[*_`)\s]*$/.test(l));
  const sentence = line?.split(/(?<=[.!])\s+/).pop()?.replace(/[*_`]/g, "").trim();
  return sentence ? clip(sentence, MAX_GOAL_CHARS) : undefined;
};

const normalizeGoalLine = (line: string): string => {
  const stripped = stripLeadingBullet(line);
  const withoutAck = stripped.replace(ACK_PREFIX_RE, "").trim();
  return withoutAck || stripped;
};

export const extractGoals = (blocks: NormalizedBlock[]): string[] => {
  const goals: string[] = [];
  let latestScopeChange: string[] | null = null;
  let lastAssistantText = "";

  for (const b of blocks) {
    if (b.kind === "assistant") lastAssistantText = b.text;
    if (b.kind !== "user") continue;
    const text = b.text.trim();
    if (text.length <= 60 && BARE_ANSWER_RE.test(text)) {
      const question = lastQuestion(lastAssistantText);
      if (question && goals.length === 0) goals.push(question);
      else if (question) latestScopeChange = [question];
      continue;
    }
    const rawLines = nonEmptyLines(b.text);
    const truncated = truncateAtTemplate(rawLines);
    const lines = collapseSkillLines(truncated.filter(isSubstantiveGoal))
      .map(normalizeGoalLine)
      .filter((l) => l.length > 5);
    if (lines.length === 0) continue;

    if (goals.length === 0) {
      goals.push(...lines.slice(0, 6));
      continue;
    }

    const leading = intentText(b.text);
    if (SCOPE_CHANGE_RE.test(leading)) {
      latestScopeChange = lines.slice(0, 3).map((l) => clip(l, MAX_GOAL_CHARS));
    } else if (TASK_RE.test(leading) && lines[0].length > 15) {
      latestScopeChange = lines.slice(0, 2).map((l) => clip(l, MAX_GOAL_CHARS));
    }
  }

  // Only emit the [Scope change] marker when we actually captured bullets.
  if (latestScopeChange && latestScopeChange.length > 0) {
    goals.push("[Scope change]", ...latestScopeChange);
  }

  return goals.slice(0, 8);
};
