"""Run with python tests/test_audit_e06.py. All data is synthetic."""
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "audit-e04.py"
audit = runpy.run_path(str(SCRIPT))["audit"]


def cut(entry_id, parent, adaptive, failure=None):
    plan = {"mode": "delta", "schemaVersion": 1, "outputTokens": 4000}
    if adaptive:
        plan["adaptiveBudget"] = {"schemaVersion": 1, "provider": "private-provider",
                                  "reason": "truncated", "outputLimit": 4000,
                                  "timeoutMs": 30000, "timeoutLimitMs": 60000}
    report = {"schemaVersion": 1, "semantic": {
        "status": "failed" if failure else "success", "failureCode": failure,
        "durationMs": 3500, "memory": "stale" if failure else "fresh",
    }, "semanticAttempts": {"schemaVersion": 1, "attempts": [
        {"usage": {"completionTokens": None}}, {"usage": {"completionTokens": 425}},
    ]}}
    return {"type": "compaction", "id": entry_id, "parentId": parent,
            "details": {"compactor": "pi-vcc", "updatePlan": plan, "report": report}}


def memory(entry_id, parent, custom_type="pi-vcc-semantic-memory-v1"):
    return {"type": "custom", "customType": custom_type, "id": entry_id, "parentId": parent}


def message(entry_id, parent):
    return {"type": "message", "id": entry_id, "parentId": parent, "message": {"role": "user"}}


class BudgetAudit(unittest.TestCase):
    def read(self, entries):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "fixture.jsonl"
            path.write_text("\n".join(map(json.dumps, entries)), encoding="utf-8")
            return audit(path)

    def test_isolated_branch_and_counters(self):
        counts = self.read([
            cut("fixed", None, False, "timeout"),
            cut("sibling", "fixed", True, "timeout"),
            {"type": "custom", "customType": "pi-vcc-semantic-memory-v1",
             "id": "m", "parentId": "fixed", "data": "private-state"},
            cut("fresh", "m", True),
        ])
        self.assertEqual(counts["budget_fixed_delta_timeout"], 1)
        self.assertEqual(counts["budget_adaptive_delta_timeout"], 0)
        self.assertEqual(counts["budget_adaptive_delta_linked_fresh"], 1)
        self.assertEqual(counts["budget_adaptive_delta_known_completion_tokens"], 425)
        self.assertEqual(counts["budget_adaptive_delta_unknown_attempts"], 1)
        self.assertEqual(counts["budget_adaptive_delta_duration_ms"], 3500)
        self.assertEqual(counts["budget_adaptive_delta_output_at_cap"], 1)
        self.assertEqual(counts["budget_adaptive_delta_deadline_at_cap"], 0)
        self.assertNotIn("private", json.dumps(counts))

    def test_unlinked_success_and_unknown_decisions(self):
        entry = cut("first", None, True)
        decision = entry["details"]["updatePlan"]["adaptiveBudget"]
        decision["reason"] = "private-reason"
        counts = self.read([entry])
        self.assertEqual(counts["budget_adaptive_delta_linked_fresh"], 0)
        self.assertNotIn("private", json.dumps(counts))
        decision["schemaVersion"] = 2
        counts = self.read([entry])
        self.assertEqual(counts["budget_unclassified"], 1)
        self.assertEqual(counts["budget_fixed_delta_cuts"], 0)

    def assert_linked(self, entries, linked):
        counts = self.read(entries)
        self.assertEqual(counts["budget_adaptive_delta_cuts"], 1)
        self.assertEqual(counts["fresh"], 1)
        self.assertEqual(counts["budget_adaptive_delta_linked_fresh"], int(linked))
        self.assertEqual(counts["unlinked_memory"], int(not linked))

    def test_linked_fresh_follows_parent_not_file_order(self):
        # The line before the cut belongs to a sibling branch.
        self.assert_linked([
            message("root", None), memory("m", "root"), message("sibling", "root"),
            cut("fresh", "m", True),
        ], True)

    def test_fresh_after_foreign_memory_is_unlinked(self):
        # A memory entry directly precedes the cut in the file, but is not its parent.
        self.assert_linked([
            message("root", None), memory("orphan", "root"), cut("fresh", "root", True),
        ], False)

    def test_only_the_immediate_parent_links(self):
        self.assert_linked([
            message("root", None), memory("m", "root"), message("between", "m"),
            cut("fresh", "between", True),
        ], False)
        self.assert_linked([
            message("root", None), memory("other", "root", "another-extension"),
            cut("fresh", "other", True),
        ], False)

    def test_failed_cut_with_memory_parent_is_not_fresh(self):
        counts = self.read([memory("m", None), cut("failed", "m", True, "timeout")])
        self.assertEqual(counts["budget_adaptive_delta_cuts"], 1)
        self.assertEqual(counts["budget_adaptive_delta_linked_fresh"], 0)

    def test_broken_ancestry_is_rejected_not_counted(self):
        # The command line reports these files as skipped_files.
        for entries in (
            [memory("m", "missing"), cut("fresh", "m", True)],
            [memory("m", None), cut("fresh", "missing", True)],
            [memory("m", "fresh"), cut("fresh", "m", True)],
        ):
            with self.subTest(entries=[(e["id"], e["parentId"]) for e in entries]):
                with self.assertRaises(KeyError):
                    self.read(entries)

    def test_command_line_skips_broken_files(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, entries in {
                "good": [memory("m", None), cut("fresh", "m", True)],
                "broken": [memory("m", "missing"), cut("fresh", "m", True)],
            }.items():
                Path(folder, name + ".jsonl").write_text(
                    "\n".join(map(json.dumps, entries)), encoding="utf-8")
            run = subprocess.run([sys.executable, str(SCRIPT), folder],
                                 capture_output=True, text=True, check=True)
        totals = json.loads(run.stdout)
        self.assertEqual(totals["skipped_files"], 1)
        self.assertEqual(totals["checkpoints"], 1)
        self.assertEqual(totals["budget_adaptive_delta_linked_fresh"], 1)


if __name__ == "__main__":
    unittest.main()
