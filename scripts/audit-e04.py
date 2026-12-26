"""Read local Pi JSONL and print aggregate E04/E06 observations only. No inference."""
import argparse
import json
from collections import Counter
from pathlib import Path

MEMORY = ("custom", "pi-vcc-semantic-memory-v1")


def ancestry(path):
    # Keep links and roles, not prompt or tool bodies. Last persisted leaf per file.
    entries = {}
    leaf = None
    with path.open(encoding="utf-8-sig") as stream:
        for line in stream:
            if not line.strip():
                continue
            entry = json.loads(line)
            if entry["type"] == "session":
                continue
            leaf = entry["id"]
            if not isinstance(leaf, str) or not leaf or leaf in entries:
                raise ValueError("invalid or duplicate ID")
            entries[leaf] = (entry["parentId"], entry["type"], entry.get("customType"),
                             (entry.get("message") or {}).get("role"),
                             entry.get("details") if entry["type"] == "compaction" else None)
    chain = []
    while leaf is not None:
        parent, kind, custom, role, details = entries.pop(leaf)
        chain.append((leaf, parent, kind, custom, role, details))
        leaf = parent
    return reversed(chain)


def budget_metrics(counts, plan, report, linked):
    """Fixed labels only. Never copy identifiers, error text or session content."""
    decision = plan.get("adaptiveBudget")
    if "adaptiveBudget" not in plan:
        policy = "fixed"
    elif isinstance(decision, dict) and decision.get("schemaVersion") == 1:
        policy = "adaptive"
    else:
        counts["budget_unclassified"] += 1
        return
    prefix = f"budget_{policy}_{plan['mode']}_"
    counts[prefix + "cuts"] += 1
    semantic = report.get("semantic") or {}
    fresh = linked and semantic.get("status") == "success" and semantic.get("memory") == "fresh"
    counts[prefix + "linked_fresh"] += int(fresh)
    duration = semantic.get("durationMs")
    if type(duration) is int and duration >= 0:
        counts[prefix + "timed"] += 1
        counts[prefix + "duration_ms"] += duration
    code = semantic.get("failureCode")
    if code in ("truncated", "timeout"):
        counts[prefix + code] += 1
    if policy == "adaptive":
        reason = decision.get("reason")
        if reason in ("initial", "hold", "truncated", "timeout", "pressure", "spare"):
            counts[prefix + "decision_" + reason] += 1
        for field, value, label in [
            ("outputLimit", plan.get("outputTokens"), "output_at_cap"),
            ("timeoutLimitMs", decision.get("timeoutMs"), "deadline_at_cap"),
        ]:
            if type(value) is int and value > 0 and decision.get(field) == value:
                counts[prefix + label] += 1
    attempts = report.get("semanticAttempts") or {}
    if attempts.get("schemaVersion") != 1 or not isinstance(attempts.get("attempts"), list):
        counts[prefix + "untracked_cuts"] += 1
        return
    for attempt in attempts["attempts"]:
        tokens = (attempt.get("usage") or {}).get("completionTokens")
        if type(tokens) is int and tokens >= 0:
            counts[prefix + "known_attempts"] += 1
            counts[prefix + "known_completion_tokens"] += tokens
        else:
            counts[prefix + "unknown_attempts"] += 1


def audit(path):
    counts = Counter()
    roles = {}
    kinds = {}
    for entry_id, parent_id, kind, custom, role, details in ancestry(path):
        # Linked means the immediate parent is a memory entry, wherever it sits in the file.
        linked = kinds.get(parent_id) == MEMORY
        kinds[entry_id] = (kind, custom)
        if kind == "message":
            roles[entry_id] = role
        if kind == "compaction" and details and details.get("compactor") == "pi-vcc":
            retention = details.get("retention") or {}
            lifecycle = details.get("lifecycle") or {}
            plan = details.get("updatePlan") or {}
            files = details.get("fileIndex") or {}
            if any(part.get("schemaVersion") == 1 for part in (retention, lifecycle, plan, files)):
                counts["checkpoints"] += 1
                policy = retention.get("policy")
                counts[policy if policy in ("cold-prefix", "budget", "legacy") else "unclassified"] += 1
                report = details.get("report") or {}
                sem = report.get("semantic") or {}
                state = sem.get("memory")
                counts[state if state in ("fresh", "stale", "none") else "unknown_memory"] += 1
                if files.get("schemaVersion") == 1:
                    counts["file_checkpoints"] += 1
                    counts["file_events"] += len(files.get("events", []))
                if plan.get("schemaVersion") == 1 and plan.get("mode") in ("delta", "full"):
                    budget_metrics(counts, plan, report, linked)
                    mode = plan["mode"]
                    counts[mode + "_planned"] += 1
                    counts[mode + "_fresh"] += int(state == "fresh")
                    counts["repeated_failures_before_cut"] += int(plan.get("repeatedFailure") is True)
                    for attempt in (report.get("semanticAttempts") or {}).get("attempts", []):
                        tokens = (attempt.get("usage") or {}).get("completionTokens")
                        if type(tokens) is int and tokens >= 0:
                            counts[mode + "_known_completion_tokens"] += tokens
                            counts[mode + "_known_attempts"] += 1
                        else:
                            counts[mode + "_unknown_attempts"] += 1
                if (report.get("summaryBudget") or {}).get("status") == "infeasible":
                    counts["budget_infeasible"] += 1
                failure = sem.get("failureCode")
                if failure:
                    counts[failure if failure in ("timeout", "truncated", "schema-validation") else "other_failure"] += 1
                if state == "fresh":
                    if not linked:
                        counts["unlinked_memory"] += 1
                    if lifecycle.get("schemaVersion") != 1:
                        counts["missing_index"] += 1
                    counts["active_constraint_occurrences"] += len(lifecycle.get("constraints", []))
                    for item in lifecycle.get("sources", []):
                        counts["indexed_items"] += 1
                        if not item["references"]:
                            counts["without_evidence"] += 1
                        for ref in item["references"]:
                            if ref["entryId"] not in roles or roles[ref["entryId"]] != ref["role"]:
                                counts["invalid_references"] += 1
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sessions", type=Path)
    root = parser.parse_args().sessions
    if not root.is_dir():
        parser.error("Expected a session directory")
    totals = Counter(checkpoints=0, skipped_files=0)
    for file in root.rglob("*.jsonl"):
        try:
            result = audit(file)
        except (ValueError, KeyError, TypeError, AttributeError, OSError):
            totals["skipped_files"] += 1
            continue
        if result["checkpoints"]:
            totals["files_with_e04"] += 1
        totals.update(result)
    print(json.dumps(totals, sort_keys=True))
