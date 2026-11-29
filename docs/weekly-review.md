# Weekly review — 2026-11-29

Current-state audit of `/daily` (≤ 4 KB, overwritten weekly). Window
11-22 → 11-29: runs 305–316 (#1300–#1305, #1307–#1308, #1310–#1311,
#1313, #1320), #1306, #1309, #1312 and 4 bot PRs. Focus set: **page-1
`/solve` CTR, 1.6 % (3 / 187) → up.**

## Worst: the only movable number slid, the engine lane sat idle (check 1)

No `GLOBAL-025` alert fired, and ops held: `bun scripts/cf-quota.ts`
(re-run today) reads D1 42–57 % and KV writes 7–8 % on every day from
11-23 to 11-28, with no outage (two last week). But GSC 28 d clicks went
**22 (11-07) → 11 (11-21) → 8** (`bun scripts/gsc-pull.ts` today, 28 d
to 11-27: 813 impr, pos 24.9), and 6 of them land on
`/security/hall-of-fame/`, not a DBA page. Engine KPIs A–C didn't move:
every sequence box is ⛔ on the founder.

## Monoculture (check 2): half the runs were nulls

12 runs: 6 nulls (307–310, 315–316), 3 CLI install fixes found on walks
(312–314), 2 LogSnag (305–306, last week's focus, met), 1 SEO (311). The
null rule held: no busywork, and run 310 filed the one four-null proposal
(mailbox #4). The lever is the founder's queue: the spike call (#3) is
10 d past its 11-19 due date.

## Delta integrity (check 5): held

| Claim | Re-run today |
|---|---|
| LogSnag rows 25 → 21, pushes 21 → 2 (#1300) | `logsnag-pager-walk.ts`: 25 / 21 / 2 |
| Binaries stamped with their version (#1308) | v0.1.33 tarball: `nlq 0.1.33 (curl-sh, linux/amd64)` |
| npm `nlq` = latest release (#1310) | `npm view @nlqdb/cli`: 0.1.33 = tag v0.1.33 |
| `/install/latest.json` serves the manifest (#1311) | 302 → `{"version":"0.1.33",…}` |
| GSC 833 impr / 9 clicks (#1320) | 813 / 8 one day on: consistent |

The 11-22 focus named LogSnag's monthly count (2,023 / 2,500) but no run
re-read it live: the walk proves the mechanism, not the count.
`latest.json`'s `url_template` uses `{os}_{arch}` while the assets are
named `linux_x86_64` / `macOS_arm64`; no code reads it today.

## Inert output (check 3)

Six null PRs each re-printed the header and the same paragraph. Row EA's
spike reads, flagged two weeks running, are now one range (this PR); row
16 and 14a still list every run or day.

## Dark metrics (check 4)

Row 16 (spike pass/fail): mailbox #3, 16 d. Row 15 (E2E freshness) 0
since 10-22. Rows 12–13 (API errors, p50/p95) carried since 07-27 for
want of Workers analytics; `cf-quota.ts` already reads Cloudflare's
GraphQL with the env token, so the gap is agent-fixable once a box wants
it. Rows 2/3 measure `/v1/ask`, which the deletion series removes.

## Prompt drift (check 6)

Every `GLOBAL`/`SK` ID, path and link in `daily.md` and `weekly.md`
resolves. `ROADMAP.md` now holds no §0 or §1a box (both done), which
`daily.md` step 2's phase list still names: correct, since runs file §0
boxes when a walk finds one. No `daily.md` change.

## README roadmap (check 7)

Markers hold against shipped reality; "Now" names the live focus. Fixed:
stdio `@nlqdb/mcp` "0.4.0" → "0.4.0 and later" (npm serves 0.5.0).

## Free-model roster (check 8)

Plan chain unchanged: groq-qwen `qwen3.8-27b` → gemini → cerebras
`gpt-oss-120b` → groq `gpt-oss-120b` → workers-ai → openrouter →
mistral `codestral`. Today's search
([OpenRouter, 2026](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/),
[awesome-freellm-apis](https://github.com/open-free-llm-api/awesome-freellm-apis))
adds nothing past last week's two candidates (Workers AI `qwen3.8-27b`,
`gemini-4-hydrogen`). Both keys exist, but both swaps are `/v1/ask` work,
🔒 by mailbox #7, so they wait. Check 8 and `GLOBAL-043`'s depth-only rule
stay in tension until that lock. No mailbox bullet.
