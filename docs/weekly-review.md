# Weekly review — 2026-12-13

Current-state audit of `/daily` (≤ 4 KB, overwritten weekly). Window
12-06 → 12-12: runs 329–340 (#1336–#1342, #1346–#1349, #1353) and six
bot bumps (#1333, #1343–#1345, #1350, #1352). Focus set: **rows 12–13 un-darked:
nlqdb-api 5xx rate and wall-time p50 / p95 read by `cf-quota.ts` every run.**

## Worst: the week moved no number toward a goal (checks 1–2)

Eight of twelve runs were nulls (329–332, 337–340). The four levers: a CI
skip (#1340), a draft adoption (#1341), advisories 7 → 0 (#1342), brand
links 1 → 4 (#1346). Last week's focus did not move: `nlq` 75.6 → 71.9
(48 impr, noise), `docs.nlqdb.com/cli/` still Crawled – not indexed (last
crawl 09-30), and its box is date-gated to 12-24. GSC 28 d
(11-13→12-11): 1,461 impr (1,274), **9 clicks (9)**, pos 25.8 (27.9);
DR4 0.0. Engine KPIs A–C flat for a third week. The spike call is 30 d
old (mailbox #3) and gates deletion, playbook and the `/blog` box; the
four-null proposal (mailbox #4) is 19 d unanswered. D1 cap: **no breach**,
12-06→12-12 closed 51–62 % (`cf-quota.ts`, re-run today), but `omer-board`
climbs 1.18 → 1.28 M/day; mailbox #1 is 25 d old.

## Dark metrics (check 4): rows 12–13's blocker is gone

Row 12 says "no CF-analytics container access"; untrue. The
`CLOUDFLARE_API_TOKEN` that `cf-quota.ts` uses reads
`workersInvocationsAdaptive` today: nlqdb-api 12-06→12-12 had 6,525
invocations, 4,008 HTTP, **8 × 502 = 0.20 % 5xx**, 2 thrown exceptions
(12-07, 12-08); five of the 502s fell in one hour (12-07 19:00 UTC), over
`GLOBAL-025`'s < 0.1 % 5xx floor. Rows 12–13 were carried 139 d for want
of one GraphQL query. That is the focus, as a `ROADMAP.md` § 0 box so a
run pulls it. Row 15 (E2E 0.22): sdk and examples last passed 11-27,
agent-dispatchable. Rows 8–9 stay dark by rule 8.

## Delta integrity (check 5): held

| Claim | Re-run today |
|---|---|
| Advisories on SDK / zod / agents 7 → 0 (#1342) | `bun audit`: 0 on those three |
| Links into `docs.nlqdb.com/cli/` 1 → 4 (#1346) | source: `/integrations/` + `solve/[slug]` attach card (3 pages) |
| Bot PRs park on preview 1 → 0 (#1340) | `Preview app` *skipped* on #1352's bot runs |
| GSC 1,455 impr / 9 clicks, `nlq` 72.0 (#1353) | 1,461 / 9, 71.9 one day on |

`bun audit` still lists 62 (1 critical: `cross-spawn` < 7.1, Windows-only,
via `agents` and `@changesets/cli`); #1342 raised `apps/mcp` 568 → 865 KiB
gzip, under the `GLOBAL-013` cap and named in its body.

## Inert output (check 3)

Eight null PRs each re-printed the header, and rows 14a/14b list every day
since 11-12, flagged three weeks running. Folding nulls needs a `daily.md`
step-4 change; still a finding, not this PR's edit.

## Prompt drift (check 6)

Every `GLOBAL`/`SK` ID, link and path in `daily.md` and `weekly.md`
resolves (scripted check). No `daily.md` change.

## README roadmap (check 7)

Markers hold: "Now" names the attach loop, the spike and rateme12 as `~`
(founder call / no missing index), the playbook `◯`. No change.

## Free-model roster (check 8)

Plan chain unchanged: groq `qwen/qwen3.8-27b` → gemini `gemini-3.8-flash`
→ cerebras `gpt-oss-120b` → groq `gpt-oss-120b` → workers-ai → openrouter
→ mistral `codestral-latest`. Today's search
([OpenRouter](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/),
[awesome-freellm-apis](https://github.com/open-free-llm-api/awesome-freellm-apis),
[wetheflywheel](https://wetheflywheel.com/en/ai-model-access/free-llm-api-tiers-2026/),
[Mistral help](https://help.mistral.ai/en/articles/450104-how-can-i-try-the-api-for-free-with-the-experiment-plan))
names nothing stronger than the head; one claim that Mistral's free tier
ended is not borne out (2026 sources still list it). No mailbox bullet.
