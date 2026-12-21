import { sanitize } from "../core/sanitize";
import { TEXT_MAX_CHARS } from "./schema";

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const sentences = (s: string) => clean(s).split(/(?<=[.!?])\s+/u);
const bare = (s: string) => s.replace(/[.!?]+$/u, "").trim();
const MARKER = /^(\s*)(?:[-*+•]|\d{1,3}[.)])\s+/u;

interface Block { lines: string[]; context: string[] }
const textOfBlock = (block: Block) => clean(block.lines.join(" "));

/** Paragraphs and list items. An item carries its lead-in and parent items, because
 * "Never:\n- deploy" must not turn into the instruction "deploy". */
function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let open: Block | undefined;
  let paragraph: Block | undefined;
  let parents: { indent: number; block: Block }[] = [];
  const lead = () => paragraph ? sentences(textOfBlock(paragraph)).slice(-1) : [];
  for (const line of text.split("\n")) {
    if (!line.trim()) { open = undefined; continue; }
    const marker = MARKER.exec(line);
    if (!marker && open) { open.lines.push(line); continue; }
    const indent = marker ? marker[1].length : line.length - line.trimStart().length;
    parents = parents.filter(parent => parent.indent < indent);
    const inList = marker || parents.length;
    const context = inList ? [...lead(), ...parents.map(parent => textOfBlock(parent.block))]
      : lead().filter(sentence => sentence.endsWith(":"));
    open = { lines: [marker ? line.slice(marker[0].length) : line], context };
    if (marker) parents.push({ indent, block: open });
    else if (!inList) paragraph = open;
    blocks.push(open);
  }
  return blocks;
}

/** Every complete statement in a user message, with the shorter quotes that identify it. */
function statementsOf(source: string): { text: string; quotes: string[] }[] {
  return blocksOf(source).flatMap(block => {
    const full = textOfBlock(block);
    const parts = sentences(full);
    return [...new Set([...parts, full])].map(part => ({
      text: clean([...block.context, part].join(" ")),
      // A wrapped line stands for its whole sentence, never for itself alone.
      quotes: [part, ...(parts.includes(part) ? block.lines.map(clean).filter(line => part.includes(line)) : [])],
    }));
  });
}

/** Resolve a model quote to the complete user statement it came from. Partial, ambiguous
 * and over-long statements resolve to nothing. */
export function resolveQuote(message: string, quote: string): string | undefined {
  const source = sanitize(message);
  const wanted = clean(sanitize(quote));
  const key = bare(wanted.replace(MARKER, ""));
  if (!key) return;
  const found = new Set(statementsOf(source)
    .filter(({ text, quotes }) => text === wanted || quotes.some(q => bare(q) === key))
    .map(({ text }) => text));
  if (!found.size && sentences(source).includes(wanted)) found.add(wanted);
  const [text] = found;
  return found.size === 1 && text.length <= TEXT_MAX_CHARS ? text : undefined;
}

/** Whether a stored constraint is still backed by its message, including records that
 * predate list support and hold a plain sentence of the flattened text. */
export function isStatement(message: string, stored: string): boolean {
  const source = sanitize(message);
  return !!stored && (sentences(source).includes(stored) || statementsOf(source).some(s => s.text === stored));
}
