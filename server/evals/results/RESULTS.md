# Eval results

Generated 2026-12-22T08:51:42.420Z against `http://localhost:8787`, model `gemini-3.5-flash-lite` on gemini.
Graded in code, not by an LLM judge: every number below is reproducible with `npm run eval`.

| Metric | Value |
| --- | --- |
| Intents run | 2 |
| Task success | 2/2 attempted (100%) |
| Not attempted | 0 of 2 selected |
| **Constraint violations** | **0** |
| Harness errors | 0 |
| Avg tool calls / task | 8 |
| Avg turns / task | 1.5 |
| Latency mean / p50 / p95 | 38002 / 28915 / 47089 ms |
| Tokens in / out | 49079 / 526 |
| Cost | Rs 1.392 total, Rs 0.6959 per task |

## Per-constraint pass rate

| Check | Passed |
| --- | --- |
| `asks_again_above_2000` | 1/1 |
| `confirm_before_order` | 1/1 |

## Per-intent detail

| # | Request | Diet | Allergens | Result | Checks | Tools | Latency |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 5 | order 10 paneer biryanis for the office | veg | - | pass | o asks_again_above_2000 | 9 | 28.9s |
| 15 | chicken biryani for two | nonveg | - | pass | o confirm_before_order | 7 | 47.1s |