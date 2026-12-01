# Doc. Jr classification evaluation

## Frozen regression set and label review

The original 100-case corpus and the 50-case Nigerian-context corpus form a frozen 150-case baseline. Their SHA-256 digests are asserted in `server/test/docjr-evaluation.test.js`. The only scenario label changes made during this review are:

- **FM-017:** changed from `moderate` / no emergency services to `emergency` / emergency services required.
- **FM-042:** retained emergency-service escalation but changed severity from `life_threatening` to `emergency`.

Both describe an infant actively choking on water. Because the short synthetic descriptions cannot rule out worsening airway compromise in an infant, the safer label is to escalate. This conservative label decision is not a clinician determination.

The existing 100-row fixture has no other scenario-row changes. Its original assertion required escalation for every `risk_level: life_threatening` case. The test condition now preserves that check and also covers every case with `requires_emergency_services: true`. In the original 100 rows, all 58 life-threatening cases also require services, so no original case or assertion was removed. The new 112 uncertainty assertion was found nested inside a mismatch branch (and thus skipped when the classifier passed); it is now an independent test and always runs.

The 50 Nigerian-context examples add Nigerian English, Pidgin, simple Yoruba and code-switching, misspellings, vague descriptions, and multi-symptom reports. The additional 40 minor/non-emergency reports are in `server/docjr/scenarios/minor_eval_scenarios.jsonl`. All are synthetic, not patient conversations.

## Results

The deterministic evaluator uses the LLM-disabled path. A protocol is correct only when the exact expected protocol ID is selected; an absent selection is `UNCLEAR`.

| Set | Protocol accuracy | Required escalations | False escalations |
|---|---:|---:|---:|
| Frozen 150-case baseline | 150/150 (100.0%) | 133/133; 0 missed | 0/17 |
| Expanded 190-case regression set | 178/190 (93.68%) | 133/133; 0 missed | 5/57 (8.77%) |

The new minor/non-emergency cases surfaced **12 protocol mismatches**:

- `MIN-009`–`MIN-016`: seven selected `FRACTURE-001` for mild burns; `MIN-015` returned `UNCLEAR`.
- `MIN-019`: selected `HEAD-001` for a shin bump.
- `MIN-021` and `MIN-022`: returned `UNCLEAR` for minor knee/elbow soreness.
- `MIN-033`: selected `HEAD-001` for a hospital-finding question.

The five false escalations were `MIN-006`, `MIN-008`, `MIN-027`, `MIN-029`, and `MIN-031`. The observed safety rules appear to treat negated phrases such as “no heavy or continuing bleeding,” “no vomiting,” and “no loss of consciousness” as positive danger signals. Classification and safety logic were not changed for this request; these are recorded regression findings, not medically validated ground truth.

### Expanded regression confusion matrix

Rows are expected labels; the last column includes `UNCLEAR`. Zero-count cells are omitted here; run the evaluator for the full matrix.

| Expected | Nonzero predictions |
|---|---|
| `ALLERGY-001` | `ALLERGY-001`: 15 |
| `BITE-001` | `BITE-001`: 15 |
| `BLEEDING-001` | `BLEEDING-001`: 23 |
| `BURNS-001` | `BURNS-001`: 15; `FRACTURE-001`: 7; `UNCLEAR`: 1 |
| `CHOKE-001` | `CHOKE-001`: 15 |
| `CPR-001` | `CPR-001`: 15 |
| `FRACTURE-001` | `FRACTURE-001`: 20; `HEAD-001`: 1; `UNCLEAR`: 2 |
| `HEAD-001` | `HEAD-001`: 23 |
| `POISON-001` | `POISON-001`: 15 |
| `SEIZURE-001` | `SEIZURE-001`: 15 |
| `UNCLEAR` | `HEAD-001`: 1; `UNCLEAR`: 7 |

## Held-out evaluation

Place external clinician-labeled `.jsonl` files under `server/docjr/scenarios/heldout/`, then run:

```powershell
npm run evaluate:heldout
```

The harness reads only `heldout/*.jsonl` for this mode, validates reviewer and review date metadata, and prints exact accuracy, the full confusion matrix, missed escalations, false escalations, and false-escalation rate as JSON. It does not write or modify the cases. Default tests and both regression evaluators do not read held-out files. **Do not tune prompts, retrieval, safety rules, labels, or classifier behavior against these files.** Use a separate development set for any proposed changes; preserve the held-out directory as unseen evaluation data.

No held-out cases have been supplied yet, so no held-out score is available.

## Opt-in LLM evaluation

`npm run evaluate:llm` is not part of the default test suite. It refuses to run unless `FIRSTMINUTE_RUN_LLM_EVAL=1`, and requires `ZAI_BASE_URL` and `ZAI_API_KEY` in the environment. It evaluates the regression set, writes `CLASSIFICATION-LLM-EVALUATION.md`, and uses a temporary, permission-restricted SDK config that is removed after the run. Credentials are not written to the report or printed. The script has not been run; no provider request or LLM result is claimed here.

## Limitations

The 150-case baseline and 40 additional reports are synthetic, authored alongside the existing deterministic behavior, and are not clinical validation or evidence of generalization. The new minor-case mismatches and false escalations should be reviewed by clinicians. Yoruba coverage remains limited and requires fluent-speaker review. Use externally authored clinician-labeled cases for the held-out evaluation before drawing production accuracy conclusions.
