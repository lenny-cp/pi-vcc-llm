const HEREDOC_OPEN_RE = /(?<![\w)])<<-?\s*["']?([A-Za-z_]\w*)["']?/;

/**
 * If `lines[i]` opens a heredoc whose terminator actually appears on a later
 * line, return that terminator's line index; otherwise -1. Callers use -1 to
 * leave following lines intact instead of treating a stray `<<` (a shift op, a
 * quoted string, or a truncated body) as a heredoc and skipping real commands.
 */
const heredocCloseIndex = (lines: string[], i: number): number => {
  const hd = lines[i].match(HEREDOC_OPEN_RE);
  if (!hd) return -1;
  const term = hd[1];
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() === term) return j;
  }
  return -1;
};

// A shell named on the opener line (`bash <<EOF`, `/usr/bin/ssh host <<EOF`, `cat <<EOF | sh`) runs the body as commands.
const SHELL_ON_LINE_RE = /(?:^|[\s;&|(/])(?:bash|sh|zsh|dash|ksh|ssh)(?:\s|$)/;

/**
 * Test for "is this position of `cmd` inside a heredoc body that is data":
 * text written to a file, a script for another program, a commit message. A
 * command name there did not run, so extractors skip it. The body of a heredoc
 * fed to a shell is commands, and is not data.
 */
export const inHeredocData = (cmd: string): ((pos: number) => boolean) => {
  const lines = cmd.split("\n");
  const offsets: number[] = [];
  let at = 0;
  for (const line of lines) {
    offsets.push(at);
    at += line.length + 1;
  }
  const ranges: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    const close = heredocCloseIndex(lines, i);
    if (close < 0 || SHELL_ON_LINE_RE.test(lines[i])) continue;
    ranges.push([offsets[i + 1], offsets[close]]);
    i = close;
  }
  return (pos) => ranges.some(([from, to]) => pos >= from && pos < to);
};
