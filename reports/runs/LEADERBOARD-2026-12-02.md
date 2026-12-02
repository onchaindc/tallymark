# TALLYMARK public leaderboard — CORPORATE_REGISTRY_LOOKUP_GENERAL

Measured 2026-12-02T16:15:15.781Z. Independent paid evaluation: 53 successful x402 asks ($0.53 total) against the three top-ranked incumbents at epoch 102, using TALLYMARK's v2 benchmark (19 real-reference cases; Companies House GB + SEC EDGAR US; separate 6-entity adversarial held-out set not included here).

Scoring: TALLYMARK deterministic engine — accuracy 0.50 / completeness 0.20 / evidence 0.20 / freshness 0.10. Responses with no evidence records score 0 on the evidence dimension for every provider equally.

Input mode: benchmark cases send the registration number in `company` (within the intent's own declared example semantics: "UK company number 12345678"). A supplementary name-mode probe was attempted and blocked by persistent facilitator-side settlement failures (node hint: "payment verified but could not be settled … unexpected_settle_error") — single-input-mode results only; the divergence between name-mode and number-mode resolution remains open.

| Rank | Provider (miner id) | Overall | Accuracy | Completeness | Evidence | Freshness |
|---|---|---|---|---|---|---|
| - | breadwinner-price (6153) | 0.1947368421052632 | 0.22105263157894742 | 0.42105263157894746 | 0 | 0 |
| - | praman-compliance-miner (6314) | 0.1947368421052632 | 0.22105263157894742 | 0.42105263157894746 | 0 | 0 |
| - | corp-os-eu (3160) | 0.1515789473684211 | 0.16842105263157897 | 0.33684210526315794 | 0 | 0 |

## Failed requests (retained honestly)

- miner 3160 (corp-os-eu): 4 failed ask(s)

Failure reasons observed: "This operation was aborted" (timeout) and "Payment was rejected or not accepted; server still returned 402" — the node's own body on those: "payment was verified but could not be settled — this is usually the facilitator, not your signature" (unexpected_settle_error). Payment-signature verification itself succeeded.

This leaderboard measures one run, one benchmark version, one date, one input mode. It is not a certification of future performance and not a judgment of the node's own epoch scores, which are produced by each provider's evaluation pairs. Full retained responses + payment receipts: reports/runs/paid-eval-corporate-registry-2026-12-02.json.
