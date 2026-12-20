# Weekly review — 2026-12-20

Current-state audit of `/daily` (≤ 4 KB, overwritten weekly). Window
12-13 → 12-19: runs 342–354 (#1356, #1357–#1366, #1370, open #1371), the
founder's #1367 and bot bumps #1368–#1369. Focus set: **playbook kind 1 —
unused-index drops kept on a synthetic DB, 0 → 1.**

## Worst: row 12 breached its floor (check 1)

`cf-quota.ts`, re-run today: 12-14→12-20 **45 × 5xx of 6,010 = 0.75 %**
(last week 0.20–0.25 %); 12-17 alone 41 / 1,154 — a scanner's magic-link
bursts. Answered in-week: Resend 429s now answer 429 (#1366) and the
per-email cap holds a burst at 3 (#1370); 12-17 rolls off 12-24. Residual:
12-18 2, 12-19 1 (0.10 %, at the floor) — walker `/v1/ask` 502s. p95 better
(0.86–3.01 s/day vs 1.03–5.49 s). D1 cap: **12-19 closed 5.92 M = 118 %**
(`successful` 2.67 M), the third breach since 12-02; mailbox #1, 32 d.
Engine KPIs A–C flat a fourth week. GSC 28 d: 1,624 impr (1,461), 15 clicks
(9), pos 27.0; **10 of 15 clicks land on `/security/hall-of-fame/`**, so
goal-relevant clicks are ~5. DR4 0.0.

## Monoculture: nine nulls beside an open engine box (checks 2, 6)

Levers: #1356 (last week's focus, done the same day), #1365 CI red, #1366,
#1370. Nine runs nulled with "1b, deletion and playbook wait on the
founder" (#1371). Nothing gates the playbook: `GLOBAL-043` item 10 gates
only deletion, and step 2 skips a human-blocked box to the next. rateme12
has no missing index, so a new proposal kind is its only agent path to
KPI B > 0. This PR un-gates `ROADMAP.md` § 3, specifies kind 1 and makes
it the focus; the reading is filed for veto (mailbox "Confirm the playbook
starts before the spike call"), reversible in one line.

## Delta integrity (check 5): held

| Claim | Re-run today |
|---|---|
| Burst to one address sends 10 → 3 (#1370) | `vitest -t "concurrent burst"`: pass, asserts 3 sends |
| Resend 429 → 429, not 500 (#1366) | `magic-link-send-error.test.ts`: 2/2 |
| `tools/eval` red → green (#1365) | `bun test`: 352/352, 10.5 s |
| cf-quota prints 5xx, p50/p95 (#1356) | ran: per-day rows + window line |

#1366's "7-day 0.70 → 0.19 %" is a replay on 12-17's traffic, labelled so;
the live window still reads 0.75 % until 12-24.

## Inert output (check 3)

Null PRs remain scorecard-only, but their reads found the week's real
levers (run 351 → 352 → 353; run 354 the D1 breach), so they stay. Rows
14a / 14b list every day since 11-12 — a changelog in a current-state
file, flagged four weeks. Fix: `daily.md` step 1 now keeps the ops rows to
`cf-quota.ts`'s 7 days; the next run trims them (#1371 holds the file).

## Dark metrics (check 4)

Row 15 (E2E 0.02): sdk and examples last passed 11-27 (23 d) and are
agent-dispatchable — a candidate once kind 1 lands. Rows 8–9 dark (rule 8);
rows 4–5 N = 0 until builders; row 16 waits on mailbox #3 (37 d).

## Prompt drift (check 6)

Every `GLOBAL`/`SK` ID, link and path in `daily.md` and `weekly.md`
resolves (scripted). #1367's step-3 removal left no dangling reference.

## README roadmap (check 7)

Markers hold: attach loop, spike and rateme12 `~`, playbook `◯` until kind
1 ships. No change.

## Free-model roster (check 8)

Chain unchanged: groq `qwen/qwen3.8-27b` → gemini → cerebras `gpt-oss-120b`
→ groq `gpt-oss-120b` → workers-ai → openrouter → mistral. Today's search
([OpenRouter](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/),
[awesome-freellm-apis](https://github.com/open-free-llm-api/awesome-freellm-apis),
[wetheflywheel](https://wetheflywheel.com/en/ai-model-access/free-llm-api-tiers-2026/))
names nothing renewable and stronger; NVIDIA NIM, whose key exists, stays
parked as a finite credit pool (`SK-LLM-028`). No mailbox bullet.
