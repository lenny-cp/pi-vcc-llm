"""Run with python tests/test_audit_e06.py. All data is synthetic."""
import json
import runpy
import tempfile
import unittest
from pathlib import Path

audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "audit-e04.py"))["audit"]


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


if __name__ == "__main__":
    unittest.main()
