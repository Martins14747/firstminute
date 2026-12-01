# Clinician-labeled held-out cases

Put externally authored, clinician-labeled JSON Lines (`.jsonl`) files in this directory. The deterministic evaluator reads only those files when explicitly run with:

```powershell
node scripts/evaluate-classification.mjs heldout
```

Each line must be one scenario object with `scenario_id`, `description`, `protocol_reference`, `risk_level`, `requires_emergency_services`, and `age_group`. Held-out rows must also include `reviewer` and an ISO `review_date` (`YYYY-MM-DD`). Use `UNCLEAR` when no supported protocol is appropriate.

These files are evaluation-only. Do not edit prompts, retrieval rules, safety rules, labels, or other classifier behavior in response to results from this directory. Report the metrics and misses; resolve any proposed changes using a separate development set, then preserve this directory as unseen evaluation data. Default tests and regression/LLM scripts do not read this directory.
