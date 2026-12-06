# Weekly review — 2026-12-06

Current-state audit of `/daily` (≤ 4 KB, overwritten weekly). Window
11-29 → 12-06: runs 317–328 (#1321, #1323–#1330, #1332, #1334 open),
#1331 (content & acquisition resumed) and draft bot PR #1333. Focus set:
**`nlq` brand position 75.6 → top 3, `docs.nlqdb.com/cli/` indexed.**

## Worst: the shared D1 cap took signed-in nlqdb down twice (check 1)

`bun scripts/cf-quota.ts` (re-run today): **12-02 closed at 10.32 M =
206 %** (`successful` 8.39 M) and **12-04 at 5.36 M = 107 %**
(`successful` 3.32 M); last week had no breach. Past 5 M every D1 query
fails (7500), so signed-in `app.nlqdb.com` 5xx'd until 00:00 UTC each
time: a `GLOBAL-025` error-rate breach ("any breach pages"). nlqdb's own
share stayed 0.7–1.05 M. Only mailbox #1 fixes it (18 d). KV writes 1–8 %.
GSC 28 d (11-06→12-04): **1,274 impr** (813 last week), **9 clicks** (8),
pos 27.9 (24.9); 7 of 9 clicks still land on `/security/hall-of-fame/`.
Engine KPIs A–C flat for a second week.

## Monoculture (check 2): ten of twelve runs were nulls

Nulls 317–318, 320–326, 328; one SEO read (319, CTR box deleted, no
gain); one rule-6 fix (327, matrix age 65 → 0 d). The null rule held and
the four-null proposal is filed (mailbox #4). The lever is the founder's
queue: the spike call (#3) is 23 d old, 17 d past its 11-19 due date,
and it gates deletion, the playbook and the content lane's `/blog` box.

## Delta integrity (check 5): held

| Claim | Re-run today |
|---|---|
| Matrix age 65 → 0 d (#1332) | `agentMemoryMatrix.test.ts`: 5 pass |
| D1 12-04 closed 107 % (#1334) | `cf-quota.ts`: 5.36 M = 107 % |
| dev.to pending 7 → 6 (#1334) | `syndicate-devto.ts --list`: 6 |
| GSC 1,300 impr / 9 clicks (#1334) | 1,274 / 9 one window on: consistent |
| DR4 0.0 (#1332, #1334) | `ahrefs-dr.ts`: 0.0 / 0.0 |

## Inert output (check 3)

Ten null PRs each re-printed the scorecard header, and row 14a now lists
every day since 11-12 (flagged two weeks running). A null run's PR exists
only to carry the canary's `## Last change`; folding null runs into one
weekly PR would need a `daily.md` step-4 change, so it is a finding, not
this PR's edit.

## Dark metrics (check 4)

Row 16 (spike pass/fail): mailbox #3, 23 d. Row 15 (E2E freshness): mcp,
sdk and examples last passed 11-27, so ~0 by now; agent-dispatchable.
Rows 12–13 (API errors, p50/p95) carried since 07-27; `cf-quota.ts`'s
GraphQL token could read them (agent-fixable, no box asks). Rows 8–9
(BIRD/Spider) dark by rule 8. Draft #1333 (18 dependency bumps) waits on
a `preview-app.yml` skip that #1334's session was refused. Local `bun
run test` timed out 2–3 `packages/db` local-D1 tests at 5 s under full
load in #1332, #1334 and this run (pass alone): agent-fixable, rule 6.

## Prompt drift (check 6)

Every `GLOBAL`/`SK` ID, link and path in `daily.md` and `weekly.md`
resolves (scripted check). #1331's new step 3 (content pass) reads
consistently with step 2's null rule. No `daily.md` change.

## README roadmap (check 7)

Markers hold: "Now" names the attach loop, the spike as `~` pending the
founder's call, and `/app/dba` as `~` (`END_GOAL.md` row 7's per-category
auto-apply and agent limits are unbuilt). No change.

## Free-model roster (check 8)

Plan chain unchanged: groq-qwen `qwen3.8-27b` → gemini → cerebras
`gpt-oss-120b` → groq `gpt-oss-120b` → workers-ai → openrouter →
mistral. Today's search ([OpenRouter](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/),
[awesome-freellm-apis](https://github.com/open-free-llm-api/awesome-freellm-apis),
[wetheflywheel](https://wetheflywheel.com/en/ai-model-access/free-llm-api-tiers-2026/))
names no stronger free model than last week's two candidates, and both
swaps are `/v1/ask` work 🔒 by mailbox #7. No mailbox bullet.
