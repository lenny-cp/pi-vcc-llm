import { closeSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

/** Parse a chunk at a time. The decoder carries split UTF-8 sequences, and
 * the unfinished line is joined once even when it spans many chunks. */
export function forEachSessionEntry(file: string, visit: (entry: any) => void): void {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (error) {
    // Pi creates a new session file only when the first entry is persisted.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  const accept = (line: string) => {
    if (!line) return;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return; // tolerate malformed records and an incomplete final write
    }
    if (entry && typeof entry.type === "string") visit(entry);
  };

  try {
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const pending: string[] = [];
    let n: number;
    while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      const chunk = decoder.write(buffer.subarray(0, n));
      let start = 0;
      for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
        const part = chunk.slice(start, end);
        if (pending.length) {
          pending.push(part);
          accept(pending.join(""));
          pending.length = 0;
        } else {
          accept(part);
        }
        start = end + 1;
      }
      if (start < chunk.length) pending.push(chunk.slice(start));
    }
    pending.push(decoder.end());
    accept(pending.join(""));
  } finally {
    closeSync(fd);
  }
}
