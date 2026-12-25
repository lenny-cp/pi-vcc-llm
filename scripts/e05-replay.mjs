// Run with Node 24 or Bun. Supply one or two local checkouts with installed dependencies.
// All inputs are synthetic. Each measurement gets a fresh process.
import { closeSync, mkdtempSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const count = 16384;
const mid = count / 2;

function fixture(file) {
  const fd = openSync(file, "wx");
  try {
    for (let i = 0; i < count; i++) {
      const content = (i === mid ? "needlemarker" : "ordinary") + " " + "x".repeat(2048);
      writeSync(fd, JSON.stringify({ type: "message", id: "m" + i, message: { role: "user", content } }) + "\n");
    }
  } finally { closeSync(fd); }
}

async function measure(root, file, mode) {
  // Node 24 strips TS types but requires an extension on relative imports.
  if (!process.versions.bun) (await import("node:module")).registerHooks({
    resolve(specifier, context, next) {
      if (/^\.{1,2}\//.test(specifier) && context.parentURL?.endsWith(".ts") && !specifier.endsWith(".ts")) {
        return next(specifier + ".ts", context);
      }
      return next(specifier, context);
    },
  });
  const { registerRecallTool } = await import(pathToFileURL(join(root, "src/tools/recall.ts")).href);
  let recall;
  registerRecallTool({ registerTool(tool) { recall = tool; } });
  const params = { scope: "all" };
  if (mode === "expand") params.expand = [mid];
  if (mode === "query") params.query = "needlemarker";
  const start = performance.now();
  const reply = await recall.execute("probe", params, undefined, undefined, {
    sessionManager: { getSessionFile: () => file },
  });
  const elapsed = performance.now() - start;
  const text = reply.content[0].text;
  if (mode === "recent") {
    assert.equal((text.match(/#\d+ \[user\]/g) ?? []).length, 25);
    assert.ok(text.includes("#" + (count - 1) + " [user]"));
  } else {
    assert.ok(text.includes("#" + mid) && text.includes("needlemarker"));
  }
  return { ms: Math.round(elapsed), peakMiB: Math.round(process.resourceUsage().maxRSS / 1024) };
}

const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const args = process.argv.slice(2);
if (args[0] === "--measure") {
  console.log(JSON.stringify(await measure(...args.slice(1))));
} else {
  const roots = (args.length ? args : ["."]).map(root => resolve(root));
  const folder = mkdtempSync(join(tmpdir(), "e05-replay-"));
  const file = join(folder, "session.jsonl");
  try {
    fixture(file);
    console.log(JSON.stringify({ records: count, bytes: statSync(file).size, runtime: process.versions.bun ?? process.version }));
    for (const mode of ["recent", "expand", "query"]) {
      const rows = roots.map(() => []);
      for (let trial = 0; trial < 5; trial++) {
        const order = [...roots.keys()];
        if (trial % 2) order.reverse();
        for (const i of order) {
          const child = spawnSync(process.execPath, [
            fileURLToPath(import.meta.url), "--measure", roots[i], file, mode,
          ], { encoding: "utf8" });
          assert.equal(child.status, 0, child.stderr);
          rows[i].push(JSON.parse(child.stdout));
        }
      }
      rows.forEach((samples, checkout) => console.log(JSON.stringify({
        mode, checkout, ms: median(samples.map(x => x.ms)), peakMiB: median(samples.map(x => x.peakMiB)), samples,
      })));
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
