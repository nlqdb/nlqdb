# Weekly review — 2026-12-27

Current-state audit of `/daily` (≤ 4 KB, overwritten weekly). Window
12-20 → 12-26: runs 355–366 (#1373–#1383, #1386), bot bumps #1384–#1385.
Focus set: **the spike's kept index read on its latest window, 0 → 1.**

## Worst: the spike's gain is fading behind a cumulative read (checks 1, 5)

Row 16 and CI's `spike-attach` job read the index's fingerprint since the
11-09 apply: 12-26 "p95 est. 20.2 ms, keep". Diffing the last three
reads (calls, mean, σ = (p95 − mean)/1.65): 12-23→12-24, 871 calls, mean
5.35 ms, p95 est. ≈ 28 ms; **12-24→12-26, 932 calls, mean 8.81 ms, p95 est.
≈ 41 ms** — against 7.706 / 65.2 ms before. The mean is back above the
pre-index level, and mailbox #3's pass case cited "33×" (now re-based:
recommend wait for the windowed read).
`GLOBAL-043` reads Tier 1 by snapshot-and-diff; this PR adds the fix-first
box (`ROADMAP.md` § 0), the `daily.md` Gates line and the 12-26 re-read in
the mailbox. Ops: row 12 5xx 0.12 % (0.75 % last week; floor < 0.1 %);
row 13 p95 1.11–1.90 s/day (0.86–3.01), every day over 1.0 s; row 14a D1
cap breached 12-21 (108 %) and 12-23 (104 %), other projects (mailbox #1,
39 d). GSC 28 d 1,775 impr (1,624), 16 clicks (15); DR4 0.0.

## Monoculture: twelve playbook runs, zero real applies (check 2)

11 of 12 runs built playbook kinds 1–3; run 366 was fix-first; 0 nulls
(9 last week). Synthetic KPI B moved 0 → 1 for kind 1 (Postgres #1373,
D1 #1375), 2 (#1379) and 3 (#1382) and KPI C held 100 %. Real KPI B is still 0: the
spike's drop (and a tune that was gone by 12-26) wait on mailbox #5;
rateme12 has 0 drops and its run-359 Tier 1 proposal did not persist.
Consecutive sequence steps, so rule 7 stays suspended; the real number
needs an honest instrument first, hence the focus.

## Delta integrity (check 5): held

| Claim | Re-run today |
|---|---|
| App-planted code run 22,492 → 0 (#1386) | `dba-search-path.pg.test.ts`, local PG 16: 2/2 |
| Retype judge wrong verdicts 11 → 0 (#1383) | `dba-retype-judge.pg.test.ts`: "81 statements, 0 wrong", 10/10 |
| D1 drops via the jobs, rows written 3 → 2 (#1376) | `attach.d1.test.ts`: prints 3 → 2, 8/8 |
| Spike drop proposed (#1378) | CI 12-26: still 1 proposed |
| Spike tune proposed (#1381) | CI 12-26: 0 — true then, gone now |

## Inert output (check 3)

Rows 14a/14b now keep `cf-quota.ts`'s 7 days (last week's fix held). Row
22 and the KPI B cell still accrete run-by-run history (~2 KB each); next
`/daily` step 1 trims to current state.

## Dark metrics (check 4)

Rows 8–9 dark (rule 8). Rows 4–5 N = 0 until builders. Row 15 0.70,
opencheck dark (costs money). Row 16 waits on mailbox #3 (44 d). Row 20
reads 12-19; stale a week, agent-fixable on the next read.

## Prompt drift (check 6)

Every `GLOBAL`/`SK` ID, link and path in `daily.md` and `weekly.md`
resolves (scripted). One gap: `daily.md`'s Gates line asked for "the
measured delta" with no window, so runs read cumulative counters,
against `GLOBAL-043`'s snapshot-and-diff. Fixed in one line.

## README roadmap (check 7)

Spike line now carries the fading window; rateme12's "first missing index"
is corrected to 0; playbook adds retypes (synthetic) and the spike tune
gone 12-26. Markers unchanged (`~`).

## Free-model roster (check 8)

Chain unchanged: groq `qwen/qwen3.8-27b` → gemini (`gemini-3.8-flash`) →
cerebras `gpt-oss-120b` → groq `gpt-oss-120b` → workers-ai → openrouter →
mistral. Search ([OpenRouter](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/),
[awesome-freellm-apis](https://github.com/open-free-llm-api/awesome-freellm-apis),
[wetheflywheel](https://wetheflywheel.com/en/ai-model-access/free-llm-api-tiers-2026/))
names Gemini 3.5–3.7 Flash, Groq Llama 3.3 70B and Cerebras as top free
tiers; nothing stronger than the roster. No mailbox bullet.
