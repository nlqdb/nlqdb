// `/solve/<slug>` source of truth. One object per page; `[slug].astro`,
// `solve/index.astro`, `sitemap.xml.ts`, and `llms.txt.ts` all read
// from this file — adding a `/solve/<slug>` is a one-file edit.
//
// AEO best-practice (Tripledart, HubSpot 2026): direct-answer capsule
// (≤60 words) above the fold, named pain in <h1>, FAQPage + HowTo
// JSON-LD, honest "what nlqdb doesn't do" section. Pages that hide
// limits get demoted by Perplexity / ChatGPT cited-source heuristics.
//
// h1 shape: a natural-language search query — NOT a fabricated
// "verbatim" user quote. Once the ICP-mining cluster pipeline
// (docs/features/icp-mining) ships its first evidence file
// (2026-05-26), follow-up entries can quote the verbatim cluster
// label; until then, an honest paraphrased search-intent question
// outperforms a quote that would have to be invented.

import type { Persona } from "./personas";
import { ringNeighbours } from "./related";

export type SolveSource = {
  // Enduring URL (a search-result page, a subreddit, a pricing page, a
  // GitHub label) — not a single-thread URL that may rot. The reader
  // can verify the theme is observable in public discussion at click
  // time, not at our publish time.
  url: string;
  label: string;
};

export type SolveFaq = {
  q: string;
  a: string;
};

// A page's demo beat is one of two shapes, never both: the `<nlq-data>` embed
// that answers a query (`demoGoal`), or the attach command that hands nlqdb a
// database you already run (`attachCommand`) — the DBA searches' answer.
type SolveDemo =
  | {
      // Plain-English goal piped into `<nlq-data goal="...">` on the page.
      // Picked so the rendered snippet directly answers the search query.
      demoGoal: string;
      attachCommand?: never;
    }
  | {
      // The shell command that attaches the reader's database; the page's
      // CTA is the signed-in `/app/connect`, not anonymous `/app/new`.
      attachCommand: string;
      demoGoal?: never;
    };

export type SolveEntry = SolveDemo & {
  // URL-safe lower-kebab; appears in the canonical URL.
  slug: string;
  // The persona this page primarily serves — rendered as
  // `PERSONAS[persona].label`, never as the raw code (see `personas.ts`).
  persona: Persona;
  // <h1> — written as the natural-language search query the buyer
  // types. Under 80 chars so it doesn't wrap awkwardly in LLM
  // citation panels.
  searchTitle: string;
  // Direct-answer capsule for AEO crawlers — under 60 words, capsule
  // shape ("If you need X, do Y."). Lifted verbatim by Perplexity /
  // ChatGPT into "direct answer" boxes.
  oneLiner: string;
  // 1-2 sentences of pain context that name the trade-off honestly.
  // Avoid superlatives; cite the persona's situation.
  painContext: string;
  // One-sentence "why this demo speaks to the question" — appears as
  // the lede above the snippet card.
  demoWhy: string;
  // 3-4 bullets — "What nlqdb actually does for this query". Each ≤25
  // words. No marketing fluff; describe shipped behaviour only.
  howNlqdbAnswers: string[];
  // 2-3 honest "what nlqdb does NOT do here" bullets. Mandatory per
  // SK-SOLVE-002 (AEO honest-trade-off rule); pages that hide limits
  // get demoted by cited-source heuristics.
  whatItDoesnt: string[];
  // 3-5 Q&As. LLMs lift FAQ Q&A pairs verbatim — keep answers 2-3
  // sentences, declarative, name the search topic in at least one
  // question.
  faqs: SolveFaq[];
  // ≥2 enduring discussion-hub URLs where the pain is observable.
  // SK-SOLVE-003: this is the page's evidence trail — the reader can
  // confirm the theme is real without trusting our framing.
  sources: SolveSource[];
  // Optional contextual internal links to sibling solve slugs in the same
  // topic cluster, rendered as descriptive anchors (the target's searchTitle).
  // The `/blog ↔ /solve` mesh already exists; this adds the `/solve ↔ /solve`
  // one. Purpose is crawl-priority: a page discovered only via the flat
  // `/solve/` index + sitemap gets deprioritised ("Discovered - currently not
  // indexed"); 2–5 links from indexed, topically-relevant siblings is the
  // documented remedy. Keep every slug in the same cluster — Google devalues
  // topically-forced internal links. Validated in solve.test.ts (resolves,
  // no self-ref, no dupes).
  related?: string[];
  // Hand-written SERP `<title>` / `<meta description>` — required when the
  // on-page source field is over ~60 / ~155 chars; the visible copy is
  // untouched (lib/meta.ts, guarded by meta-length-integrity.test.ts).
  metaTitle?: string;
  metaDescription?: string;
};

export const SOLVE_ENTRIES: SolveEntry[] = [
  {
    slug: "database-claude-cursor-can-query",
    metaTitle: "Give Claude or Cursor a SQL database via MCP",
    metaDescription:
      "Point Claude Desktop or Cursor at nlqdb's MCP server: it provisions Postgres from the agent's first English goal and answers with the SQL shown.",
    persona: "P2 agent builder",
    searchTitle: "How do I give Claude or Cursor a SQL database it can create and query?",
    oneLiner:
      "If you want Claude Desktop, Cursor, or any MCP host to have a SQL database — not just a connection to one you configured yourself — point it at nlqdb's hosted MCP server. The `nlqdb_query` tool provisions Postgres from the agent's first English goal (no connection string, no schema) and answers in English with the SQL shown.",
    painContext:
      "Every database MCP server (Postgres, SQL Server, SQLite) assumes you've already provisioned the database, designed the schema, and pasted a connection string into the host config. That's the right shape when an existing warehouse is the source of truth. But an agent that needs a scratch database to write to and query — a place to log what it does and answer 'how many' over it — has nowhere to put one without a human doing the DBA work first.",
    demoGoal: "tasks grouped by status with a count of each",
    demoWhy:
      "The first thing an MCP host does with a fresh database — provision it, then ask an aggregate over it — is one English goal here, not a connection string plus a CREATE TABLE.",
    howNlqdbAnswers: [
      "Point Claude Desktop, Cursor, Cline, or Claude Code at `mcp.nlqdb.com/mcp` — the `nlqdb_query` tool needs no connection string and no schema setup.",
      "Calling `nlqdb_query` with no `db` set provisions Postgres from the agent's first English goal — create and query are one call, no separate create tool.",
      "`nlqdb_list_databases` and `nlqdb_describe` let the host enumerate and inspect schemas; every answer returns rows plus the compiled SQL to audit.",
      "Per-`(mcp_host, device_id)` `sk_mcp_*` keys scope access per agent and device; revocation is per-device and shown in the dashboard.",
    ],
    whatItDoesnt: [
      "This page is about nlqdb provisioning a fresh database for the agent — no connection string. To point nlqdb at a Postgres you already run instead, use the signed-in BYO connect verb (see /solve/query-existing-postgres-in-natural-language), not the zero-config provisioning path shown here.",
      "No native vector search — nlqdb is Postgres-first; unstructured similarity recall over text strings is Mem0 or pgvector's job.",
      "No public `nlqdb_create_database` verb — provisioning is implicit in `nlqdb_query` by design (trust boundary).",
    ],
    faqs: [
      {
        q: "How is this different from a Postgres or SQL Server MCP server?",
        a: "Those connect an MCP host to a database you already provisioned, configured, and supplied a connection string for. nlqdb provisions the Postgres itself from the agent's first English goal — no connection string, no schema authored by hand. The trade-off is honest: nlqdb owns its database, so it can't query one you already run.",
      },
      {
        q: "Which MCP hosts can use the nlqdb database?",
        a: "Any host that speaks MCP — Claude Desktop, Cursor, Cline, Claude Code. Point it at the hosted server `mcp.nlqdb.com/mcp` (no local install). The `@nlqdb/sdk` TypeScript client is the typed fallback for non-MCP integrations.",
      },
      {
        q: "How does the agent create the database — is there a create tool?",
        a: "No separate create tool. The agent calls `nlqdb_query` with no `db` set and an English goal; when it has no database, nlqdb provisions Postgres from the goal and answers in the same call. Keeping create implicit in query is a deliberate trust-boundary choice.",
      },
      {
        q: "Can the agent see the SQL it ran?",
        a: "Yes — every `nlqdb_query` answer returns the result rows plus the compiled SQL, so the host (and you) can audit the grain before trusting it. nlqdb never hides the SQL behind the answer.",
      },
    ],
    sources: [
      {
        url: "https://github.com/modelcontextprotocol/servers",
        label:
          "MCP server registry — the recurring 'database MCP server' demand hub (many DB connectors, all assuming an existing DB).",
      },
      {
        url: "https://www.reddit.com/r/mcp/search/?q=database",
        label: "r/mcp — recurring 'database for my MCP agent' threads.",
      },
      {
        url: "https://hn.algolia.com/?q=mcp+database",
        label: 'HN search: "mcp database" — discussion on giving AI assistants a queryable store.',
      },
    ],
  },
  {
    slug: "cheap-internal-dashboard",
    persona: "P3 analyst",
    metaTitle: "Build an internal dashboard without per-seat pricing",
    metaDescription:
      "Build an internal dashboard without per-seat fees: drop an <nlq-data> tag in any HTML page, ask for the report in plain English, and see the SQL below.",
    searchTitle: "How do I build an internal dashboard without per-seat pricing?",
    oneLiner:
      "If you need an internal view over your data and per-seat tooling is out of budget, drop an `<nlq-data>` tag in any HTML page and ask for the report in English — no SQL, no schema setup, no per-viewer fee.",
    painContext:
      "Operations and ops-adjacent teams that want one dashboard for a handful of business questions end up evaluating Retool, Metabase, or a bespoke React build. Per-seat licensing punishes occasional viewers; self-hosted OSS shifts the cost from money to ops burden — neither fits a five-person team that wants to read three numbers a day.",
    demoGoal: "today's orders aggregated by drink with revenue",
    demoWhy:
      "The query a small team would otherwise write by hand (or pay per viewer to render) is the one nlqdb answers from a single English goal.",
    howNlqdbAnswers: [
      'One HTML element (`<nlq-data goal="...">`) renders the answer with the compiled SQL toggle-revealed underneath.',
      "Anonymous mode provisions an ephemeral Postgres database in seconds — no signup before first answer.",
      "Pricing is free forever for the free LLM chain; paid tiers add a flat sub with included requests, never per-viewer.",
    ],
    whatItDoesnt: [
      "No drag-and-drop chart builder — nlqdb returns tables and one-sentence summaries; charting is the consumer's choice.",
      "No role-based row-level security on shared dashboards yet — per-DB API keys scope by database, not by row.",
    ],
    faqs: [
      {
        q: "How does this compare to Retool's per-user pricing?",
        a: "Retool charges per seat across paid tiers; nlqdb's free chain is free forever and the paid tier is a flat sub with included requests + soft-meter overage. For a comparison page see nlqdb vs Supabase — Retool-specific is on the roadmap; in the meantime the persona overlap with Supabase is the closest published shape.",
      },
      {
        q: "Can a non-engineer read the dashboard?",
        a: "Yes — the page only needs an HTML host (or `/app/new` for the hosted chat). The query stays in English; the compiled SQL is collapsed under a `Show trace` toggle so curious viewers can audit it without it cluttering the answer.",
      },
      {
        q: "Do I have to migrate my existing database?",
        a: "No — you have two paths. nlqdb can provision a fresh Postgres for the dashboard (no migration), or you can connect a Postgres you already run with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and query it in place. Either way there's no ETL into a separate store.",
      },
      {
        q: "What happens when the dashboard hits a paid LLM?",
        a: "Free chain (Groq → Gemini) handles the free tier indefinitely; BYO-LLM at 0% markup lets you point any provider key at the same request shape. Hosted-premium adds a soft-meter overage — no surprise bills, no auto-upgrade.",
      },
    ],
    sources: [
      {
        url: "https://retool.com/pricing",
        label: "Retool pricing — per-user tier ladder (industry context for the pain).",
      },
      {
        url: "https://hn.algolia.com/?q=retool+pricing",
        label: 'HN search: "retool pricing" — recurring threads on per-seat cost in small teams.',
      },
      {
        url: "https://www.reddit.com/r/SaaS/search/?q=retool+alternative",
        label: 'r/SaaS — "retool alternative" threads (active discussion hub).',
      },
    ],
  },
  {
    slug: "give-ai-agent-persistent-memory",
    metaTitle: "Give your AI agent persistent memory via MCP",
    metaDescription:
      "Give your agent a real database via MCP: nlqdb provisions Postgres from its first goal and answers GROUP BY, top-N, and per-period questions in English.",
    persona: "P2 agent builder",
    searchTitle: "How do I give my AI agent persistent memory across sessions?",
    oneLiner:
      "If your agent needs to remember facts across sessions and later *aggregate* them, give it a real database via MCP — nlqdb's `nlqdb_query` tool provisions Postgres from the agent's first English goal and answers `GROUP BY` / top-N / per-period questions over what it stored. Retrieval gets you one fact; analytics gets you the report.",
    painContext:
      "Agent builders pick between unstructured memory (vector recall over chat history, e.g. Mem0) and structured memory (typed rows the agent can aggregate later). Vector recall returns the top-k similar facts — but it has no query planner, so the moment the agent needs `average per group` or `top 10 this month` it ends up doing arithmetic over a list of search hits. Retrieval ≠ analytics.",
    demoGoal: "top 5 things the agent remembered this week by frequency",
    demoWhy:
      "The query an agent runs to summarise its own memory — `GROUP BY` + count + top-N — is exactly what a vector store can't answer and a real database can.",
    howNlqdbAnswers: [
      "MCP `nlqdb_query` provisions Postgres from the agent's first English goal and answers in English — plus `nlqdb_list_databases` / `nlqdb_describe`, no human in the loop.",
      "Memory is typed rows in Postgres, so the agent can `GROUP BY`, rank top-N, and aggregate over what it stored — not just similarity recall.",
      'Schema evolves via English: `"add a priority column"` migrates the table; the diff is shown before apply.',
      "Per-(mcp_host, device_id) keys (`sk_mcp_*`) let one tenant share memory across an agent fleet without leaking other tenants' rows.",
    ],
    whatItDoesnt: [
      "No native vector search yet — nlqdb is Postgres-first; for unstructured fact recall over chat-text strings, Mem0 or pgvector are the right shape.",
      "No explicit per-row TTL / forget primitive yet — anonymous DBs auto-sweep at 72h, but authed rows persist until deleted.",
    ],
    faqs: [
      {
        q: "Is nlqdb a replacement for Mem0 for AI agent memory?",
        a: 'It\'s the structured, analytical half — and the only half that can answer analytical questions. Mem0 owns unstructured similarity recall ("the user prefers Celsius"); nlqdb owns typed rows the agent later aggregates ("top 10 topics this month by count"). Both can sit behind one MCP-aware agent.',
      },
      {
        q: 'Why can\'t a vector store answer "average per group" about agent memory?',
        a: "A vector store returns the top-k most similar facts; it has no query planner. So an aggregation becomes the LLM doing arithmetic over a list of search hits — a hallucination generator, not a `GROUP BY`. nlqdb runs the actual aggregation in Postgres and shows the SQL.",
      },
      {
        q: "How does the agent create its own database?",
        a: 'Via `nlqdb_query` with no `db` set — the agent sends an English goal (`"a memory store for my research assistant"`); when it has no database, nlqdb provisions Postgres from the goal and answers in one call. There is no separate `create_database` tool — provisioning and querying are the same call.',
      },
      {
        q: "What about agent frameworks like LangChain or AutoGen?",
        a: "Any framework that speaks MCP can connect; the `@nlqdb/sdk` (TypeScript) is the typed fallback for non-MCP integrations. The `mcp` surface is the no-glue path — point the host (Claude Desktop, Cursor, Cline) at `mcp.nlqdb.com/mcp`.",
      },
      {
        q: "Does the agent need its own credentials?",
        a: "Yes — agents authenticate with `sk_mcp_*` keys minted with `(mcp_host, device_id)` claims. Per-device tagging means the dashboard shows `Cursor on macbook-air ran 14 queries today`; revocation is per-device, not per-user.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/LocalLLaMA/search/?q=agent+memory",
        label: 'r/LocalLLaMA — "agent memory" threads (recurring discussion hub).',
      },
      {
        url: "https://www.reddit.com/r/LangChain/search/?q=memory",
        label: "r/LangChain — memory-pattern recurring threads.",
      },
      {
        url: "https://hn.algolia.com/?q=agent+memory",
        label: 'HN search: "agent memory" — recent posts on the structured-vs-vector split.',
      },
    ],
  },
  {
    slug: "analytical-queries-over-agent-memory",
    metaTitle: "Run reports over what your AI agent remembered",
    metaDescription:
      "Point an MCP agent at nlqdb and ask in English: it runs the GROUP BY and returns rows plus SQL. A vector store recalls one fact; a database reports.",
    persona: "P2 agent builder",
    searchTitle: "How do I run reports over what my AI agent remembered?",
    oneLiner:
      "If your agent stores what it learns and you now need *reports* over that memory — counts, top-N, averages per group — point an MCP-aware agent at nlqdb and ask in English. It runs the `GROUP BY` in Postgres and returns rows plus the SQL. A vector store recalls one fact; a database answers 'top 10 this month.'",
    painContext:
      "An agent that already logs what it learns hits a wall the moment the question turns analytical: 'top 10 topics this month by count', 'average deal size per stage', 'tasks completed per day this week'. Vector / graph memory (Mem0, Zep, LangMem, a Letta archival tier) returns the top-k similar rows — it has no query planner — so the rollup becomes the LLM doing arithmetic over search hits. Retrieval is the wrong tool for aggregation.",
    demoGoal: "count of facts the agent logged per category this month, highest first",
    demoWhy:
      "The query an agent runs to summarise its own memory — `GROUP BY` category + count + order — is exactly what retrieval can't do and a real database can.",
    howNlqdbAnswers: [
      "The agent's memory is typed rows in Postgres, so `GROUP BY`, top-N, and per-period rollups run as actual SQL — not arithmetic over search hits.",
      "Ask the report in English via MCP `nlqdb_query`; the answer returns rows plus the compiled SQL under a trace toggle, so you audit the grain.",
      "Plans are content-addressed on `(goal-fingerprint, schema-hash)` — a repeated weekly rollup hits the cache and returns in single-digit ms.",
      "Same database the agent writes to and reports over — no ETL into a separate analytics store, no second connection string to keep in sync.",
    ],
    whatItDoesnt: [
      "No native vector / similarity search — the analytical half assumes the agent already chose what to store as rows; unstructured recall over chat-text is Mem0 or pgvector's job.",
      "No prebuilt charting — nlqdb returns the aggregated table + a one-sentence summary; rendering it as a chart is the consumer's choice.",
    ],
    faqs: [
      {
        q: "How is this different from giving my agent persistent memory?",
        a: "Persistent memory is the write side — the agent storing facts so it can recall them later (see /solve/give-ai-agent-persistent-memory). This page is the read side: running analytical reports — counts, top-N, averages per group — over what it stored. nlqdb is the same Postgres for both, so there's no second store to sync.",
      },
      {
        q: 'Why can\'t my vector memory just answer "top 10 topics this month"?',
        a: "A vector store returns the top-k most similar rows; it has no query planner. An aggregation then becomes the LLM doing arithmetic over a list of search hits — a hallucination generator, not a `GROUP BY`. nlqdb runs the aggregation in Postgres and shows you the SQL it ran.",
      },
      {
        q: "What does the report query actually look like?",
        a: "You write the goal in English — 'count of facts the agent logged per category this month, highest first' — and nlqdb compiles it to SQL over the memory table, runs it, and returns the ranked rows. The compiled SQL shows under the trace toggle so you can verify the grain.",
      },
      {
        q: "Do I need a separate analytics database for this?",
        a: "No. The agent writes its memory rows to nlqdb's Postgres and reports over the same database — no ETL pipeline, no second connection string. Phase 2's workload analyser proposes a ClickHouse migration automatically if scan volume ever crosses the threshold, without an app-side rewrite.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/AI_Agents/search/?q=memory",
        label: "r/AI_Agents — recurring threads on analytics / stats over agent memory.",
      },
      {
        url: "https://hn.algolia.com/?q=agent+memory",
        label: 'HN search: "agent memory" — discussion on the retrieval-vs-aggregation split.',
      },
      {
        url: "https://www.reddit.com/r/LangChain/search/?q=memory",
        label: 'r/LangChain — "aggregate / GROUP BY over memory" recurring questions.',
      },
    ],
  },
  {
    slug: "skip-postgres-setup-side-project",
    persona: "P1 solo builder",
    metaTitle: "Add a database to a side project without Postgres setup",
    metaDescription:
      "Skip Postgres setup: one <nlq-data> tag provisions a real Postgres on your first English query and infers the schema — no CREATE TABLE, no migrations.",
    searchTitle: "How do I add a database to a side project without setting up Postgres?",
    oneLiner:
      "If your side project needs a database but you don't want to provision Postgres, choose an engine, or wire migrations, drop one `<nlq-data>` tag in any HTML page — nlqdb mints the database, infers the schema from your first English query, and exposes the same data via SDK / CLI / MCP.",
    painContext:
      "Indie builders shipping a side project frequently bail at the database step: choosing Postgres vs SQLite, picking a hosting tier, wiring an ORM, writing the first migration. Most weekend ideas die between `npm create` and `CREATE TABLE`. The right shape for a side project is the one that fits inside an HTML file — but the existing tooling assumes you'll write SQL first.",
    demoGoal: "show recent customer contacts sorted by last touch",
    demoWhy:
      'The CRM-style table is the most common "my side project needs to remember things" shape — nlqdb mints it from one English goal with no schema authored by hand.',
    howNlqdbAnswers: [
      "One HTML element on any page provisions a Postgres database on the first query; subsequent queries reuse it via a per-device anonymous identity.",
      'Schema is inferred from the query intent — no `CREATE TABLE` written by hand; subsequent fields are added via English (`"add a status column"`).',
      "Adopt the anonymous database into your account with one click within 72 hours; no data loss, no re-import.",
    ],
    whatItDoesnt: [
      "Anonymous databases sweep after 72h unless adopted — designed for trial, not for storing the next year of your data without an account.",
      "No SQLite, no in-browser-only mode — the engine is always a real Postgres on Cloudflare-region infrastructure (Phase 2 adds ClickHouse).",
    ],
    faqs: [
      {
        q: "Can I keep a database from a side project after the 72-hour anonymous window?",
        a: 'Yes — sign in inside the 72h window and click "Adopt this database". The DB is re-keyed to your account, all rows persist, and the original anonymous device key keeps working until you rotate it.',
      },
      {
        q: "Does this work without a build step or a framework?",
        a: "Yes — `<nlq-data>` is a vanilla web component; drop the script tag, drop the element. It also ships as `@nlqdb/react`, `@nlqdb/vue`, `@nlqdb/svelte`, `@nlqdb/solid`, `@nlqdb/astro`, `@nlqdb/next`, and `@nlqdb/sveltekit` if you prefer the typed wrapper.",
      },
      {
        q: "What about hosting — do I need Cloudflare?",
        a: "No — the embedded element calls `app.nlqdb.com` from any origin (CORS-permissive on the public endpoints). Your side project can be on Vercel, Netlify, GitHub Pages, or a single static HTML file.",
      },
      {
        q: "How do I migrate later if the project takes off?",
        a: "The SDK's `runSql` (`POST /v1/run` raw-SQL escape hatch) lets you stream out an arbitrary `SELECT` of your data for a parameterised migration. Phase 2 adds engine migration (Postgres → ClickHouse) without an app-side rewrite — the workload analyser proposes it; you approve.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/sideproject/search/?q=database",
        label: 'r/sideproject — recurring "how do I add a DB" threads.',
      },
      {
        url: "https://hn.algolia.com/?q=side+project+database",
        label: 'HN search: "side project database" — repeated yak-shaving complaints.',
      },
      {
        url: "https://www.reddit.com/r/webdev/search/?q=database+setup",
        label: 'r/webdev — "database setup" recurring discussion.',
      },
    ],
  },
  {
    slug: "natural-language-sql-without-training-data",
    persona: "P3 analyst",
    metaTitle: "Natural-language SQL without training on your schema",
    metaDescription:
      "Run English-to-SQL on your data with no training corpus or RAG layer: nlqdb prompts from your live schema, caches the plan, and shows the SQL to verify.",
    searchTitle:
      "How do I run natural-language queries on a database without training a model on my schema?",
    oneLiner:
      "If you want English → SQL on your data but don't want to maintain a training corpus or RAG layer, point `<nlq-data>` at your goal — nlqdb prompts directly from the live schema fingerprint, caches the plan, and shows the compiled SQL so you can verify before trusting it.",
    painContext:
      'Text-to-SQL tools commonly assume you\'ll curate training examples, embed schema docs, or fine-tune on prior queries. That\'s the right shape for a long-lived analytical estate, but it\'s overhead for a small team that wants "who are my top customers this week?" answered now and "what changed?" answered next month — without keeping a training loop alive.',
    demoGoal: "feedback from the last 24 hours grouped by channel",
    demoWhy:
      "The query an ad-hoc analyst would run from a fresh schema is the no-training-data sweet spot — schema fingerprint + recent-tables hint is enough.",
    howNlqdbAnswers: [
      "Plans are content-addressed on `(goal-fingerprint, schema-hash)`; a cache hit returns in single-digit ms and avoids a model call entirely.",
      "Quality is measured against BIRD Mini-Dev + Spider 2.0-lite and published openly — the numbers are visible, not asserted.",
      "Every reply renders the compiled SQL under a `Cmd+/` trace toggle; you audit before you trust.",
    ],
    whatItDoesnt: [
      "No retrieval-augmented training corpus — if you have years of curated query examples and want a tool that exploits them, Vanna AI's training loop is the right shape.",
      "Connecting an existing database is a signed-in account verb (SDK / CLI / MCP), not the public `<nlq-data>` embed — the embed holds a read-scoped key, never a connection credential. To query a Postgres you already own, use the BYO connect path (see /solve/query-existing-postgres-in-natural-language), not the zero-config embed shown here.",
    ],
    faqs: [
      {
        q: "Is nlqdb's natural-language accuracy comparable to fine-tuned text-to-SQL?",
        a: "We publish BIRD Mini-Dev + Spider 2.0-lite scores openly. They are still climbing toward our public target and the numbers are visible rather than asserted — measurement is honest, not a marketing claim.",
      },
      {
        q: "Do I need to write training examples like Vanna AI requires?",
        a: "No. nlqdb prompts directly from the live schema fingerprint plus a recent-tables hint — there is no per-tenant training corpus you maintain. The equivalent of training is the plan cache, which is automatic.",
      },
      {
        q: "How does the system avoid wrong SQL on a complex schema?",
        a: "Three guardrails: (1) the SQL validator allowlists the verbs the orchestrator may emit; (2) destructive operations show a row-count diff and require second confirmation; (3) the trace toggle surfaces the SQL so the analyst can audit before applying.",
      },
      {
        q: "Can I see the SQL nlqdb generated?",
        a: "Always — every chat reply and every `<nlq-data>` render includes a collapsible trace block. The SQL is the audit surface; we never hide it behind the answer.",
      },
    ],
    sources: [
      {
        url: "https://hn.algolia.com/?q=text+to+sql",
        label: 'HN search: "text to sql" — recurring threads on accuracy + training overhead.',
      },
      {
        url: "https://www.reddit.com/r/dataengineering/search/?q=text+to+sql",
        label: "r/dataengineering — practitioner threads on text-to-SQL trade-offs.",
      },
      {
        url: "https://hn.algolia.com/?q=natural+language+database",
        label: 'HN search: "natural language database" — adjacent discussion hub.',
      },
    ],
  },
  {
    slug: "ship-leaderboard-no-sql",
    persona: "P1 solo builder",
    metaTitle: "Add a leaderboard to your product without writing SQL",
    metaDescription:
      "Add a leaderboard or top-N table by writing the goal in English in one <nlq-data> tag — nlqdb handles the database, schema, and index, and shows the SQL.",
    searchTitle: "How do I add a leaderboard to a small product without writing SQL?",
    oneLiner:
      'If your product needs a leaderboard, a top-N table, or a ranked list and you don\'t want to author SQL or wire a ranking ORM call, write the goal in English in one `<nlq-data goal="top players by score">` tag — the database, the schema, and the index decisions are all behind the element.',
    painContext:
      'Leaderboards are the canonical "I just need one table and a `ORDER BY DESC LIMIT N`" feature — but indie builders still spend the weekend wiring Postgres, picking an ORM, deciding whether to denormalise, and then making it render. The persona overlap with side projects and hackathon demos is high; the SQL is trivial — the yak-shave isn\'t.',
    demoGoal: "leaderboard scores by region top 5",
    demoWhy:
      "The most common indie-product ranking query — `ORDER BY score DESC LIMIT N` — written as the English goal that ships it without an ORM.",
    howNlqdbAnswers: [
      "One element renders the ranked table; the engine indexes the sort column automatically based on the workload analyser's observations.",
      'Adding the next dimension is an English edit — `"now by region"`, `"now this month only"` — not an ORM rewrite.',
      "Anonymous mode ships the leaderboard inside 72h on the free chain; adopt the database to keep it past the window.",
    ],
    whatItDoesnt: [
      "No realtime websocket push of rank changes today — the leaderboard refreshes on poll / on user action. Realtime is open in the roadmap; not shipped.",
      "No drag-rearrange UI — the element renders a typed table + summary, not a styled leaderboard card. Style it in your own CSS.",
    ],
    faqs: [
      {
        q: "Can the leaderboard span multiple regions or shards?",
        a: "Yes for region-bucketed leaderboards — the demo above shows region as a column. Multi-region replicated writes are not in Phase 1; the database is single-region per tenant (Cloudflare-region of provisioning).",
      },
      {
        q: "How do I add a new field — say, a player's badge?",
        a: 'Ask in English: `"add a badge column to players"`. The diff (and migration plan) shows under the confirmation; press Enter to apply. No `ALTER TABLE` written by hand.',
      },
      {
        q: "Does it scale beyond a hackathon-sized leaderboard?",
        a: "The Phase 1 engine is Postgres on Neon Free tier; single-tenant scales to small-product traffic. The Phase 2 workload analyser proposes a ClickHouse migration when row-count + scan patterns cross the threshold — without an app-side rewrite.",
      },
      {
        q: "Can my game client write scores via the API?",
        a: "Yes — `@nlqdb/sdk` (TypeScript), the Go `nlq` CLI, and the Swift Package all speak the same `/v1` wire contract today (Ruby + Rust are placeholders). The `POST /v1/ask` endpoint accepts an English goal; the `POST /v1/run` raw-SQL escape hatch is available when you want to send a parameterised `INSERT` instead.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/sideproject/search/?q=leaderboard",
        label: 'r/sideproject — "leaderboard" recurring threads.',
      },
      {
        url: "https://hn.algolia.com/?q=leaderboard+postgres",
        label: 'HN search: "leaderboard postgres" — recurring discussion hub.',
      },
    ],
  },
  {
    slug: "store-query-chatbot-conversation-history",
    metaTitle: "Store and query your chatbot's conversation history",
    metaDescription:
      "Give your chatbot a real database: nlqdb provisions Postgres from your first English goal and runs 'messages per day' or 'active users' as real SQL.",
    persona: "P2 agent builder",
    searchTitle: "How do I store and query my chatbot's conversation history?",
    oneLiner:
      "If your chatbot needs to keep its conversation history and answer questions like 'messages per day' or 'most active users this week', give it a real database. nlqdb provisions Postgres from your first English goal and runs the GROUP BY in SQL — a vector store recalls one message, a database counts them all.",
    painContext:
      "Teams building a chatbot or support assistant log every turn somewhere — but the moment a PM asks 'how many conversations did we have this week?' or 'which users send the most messages?', a transcript dumped in a JSON column or a vector store is the wrong shape. Vector memory (Mem0, Zep) recalls the most similar past message; it has no query planner, so an engagement rollup becomes the LLM doing arithmetic over search hits instead of a real GROUP BY.",
    demoGoal: "conversations grouped by day with a message count for each",
    demoWhy:
      "The first engagement question a chatbot team asks — volume over time — is one English goal here, not a hand-written GROUP BY over a transcript table.",
    howNlqdbAnswers: [
      "Conversation turns are typed rows in Postgres, so 'messages per day' and 'average turns per session' run as SQL GROUP BY — not log math.",
      "Ask the engagement question in English via MCP `nlqdb_query` or the `@nlqdb/sdk`; every answer returns rows plus the compiled SQL to audit.",
      "Write turns with the deterministic `nlqdb_remember` tool (or a `POST /v1/run` INSERT) and report over the same database — no second store, no ETL.",
      'Schema evolves in English: `"add a sentiment column to messages"` migrates the table; the diff is shown before apply.',
    ],
    whatItDoesnt: [
      "No semantic search over message text — finding the most similar past message is a vector store's job (Mem0, pgvector); nlqdb answers the counting questions, not the similarity ones.",
      "No ingesting your existing logging pipeline — nlqdb stores the conversation rows you write to it. If your transcripts already live in a Postgres or ClickHouse you run, connect it with the signed-in BYO connect verb and query it in place.",
      "No built-in PII redaction or retention policy on message text — you choose what to write; anonymous DBs auto-sweep at 72h, authed rows persist until deleted.",
    ],
    faqs: [
      {
        q: "How is this different from giving my agent persistent memory?",
        a: "Persistent memory stores the facts an agent learns so it can recall them later (see /solve/give-ai-agent-persistent-memory). This page is the raw conversation transcript plus engagement analytics over it — messages per day, most active users, turns per session. nlqdb is the same Postgres for both, so there's no second store to keep in sync.",
      },
      {
        q: "Why can't a vector store answer 'how many conversations this week'?",
        a: "A vector store returns the top-k most similar messages; it has no query planner. A count or a per-day rollup then becomes the LLM doing arithmetic over a list of search hits — a hallucination generator, not a GROUP BY. nlqdb runs the aggregation in Postgres and shows you the SQL it ran.",
      },
      {
        q: "How do I get conversation turns into the database?",
        a: "Write each turn with the deterministic `nlqdb_remember` MCP tool, or send a parameterised INSERT through `POST /v1/run`. Then ask engagement questions in English over the same table. The remember path builds the INSERT server-side, so the row shape stays a trust boundary, not LLM-guessed.",
      },
      {
        q: "Can I see the SQL behind the engagement numbers?",
        a: "Always — every answer returns the result rows plus the compiled SQL under a trace toggle, so you can verify the grain (per message vs per conversation) before trusting a dashboard number. nlqdb never hides the SQL behind the answer.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/LangChain/search/?q=conversation+history",
        label: 'r/LangChain — recurring "store / query conversation history" threads.',
      },
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=chat+history",
        label: "r/LLMDevs — recurring threads on storing and analysing chat history.",
      },
      {
        url: "https://hn.algolia.com/?q=chatbot+conversation+history",
        label: 'HN search: "chatbot conversation history" — logging + analytics over chat logs.',
      },
    ],
  },
  {
    slug: "track-ai-token-usage-and-cost",
    metaTitle: "Track your AI app's token usage and cost per user",
    metaDescription:
      "Log each LLM call as a row and ask in English. nlqdb provisions Postgres and runs the GROUP BY, so 'spend per user this month' is a real query.",
    persona: "P2 agent builder",
    searchTitle: "How do I track and query my AI app's token usage and cost per user?",
    oneLiner:
      "If your LLM app needs to track token usage and cost — per user, per model, per day — log each call as a row and ask in English. nlqdb provisions Postgres from your first goal and runs the GROUP BY in SQL, so 'spend per user this month' is a real query, not arithmetic over a JSON log.",
    painContext:
      "Teams shipping LLM features need to answer 'how much are we spending per customer?' and 'which model cost the most this week?' — but token counts and dollar costs usually land in application logs or a JSON column. Pulling those back to total them in app code (or asking the LLM to add them up) is fragile and doesn't scale; these questions are aggregations, and aggregations want a query planner, not a log scan.",
    demoGoal: "total tokens and cost grouped by model this month, highest cost first",
    demoWhy:
      "The first cost question an LLM team asks — spend broken down by model — is one English goal here, not a hand-written GROUP BY over a usage log.",
    howNlqdbAnswers: [
      "Log each call as a row — user, model, tokens, cost, timestamp — so cost-per-user and tokens-per-model run as SQL GROUP BY, not log math.",
      "Ask the cost question in English via the `<nlq-data>` element, the `@nlqdb/sdk`, or MCP `nlqdb_query`; every answer returns rows plus the compiled SQL.",
      "Write usage rows with the deterministic `nlqdb_remember` tool or a `POST /v1/run` INSERT, and report over the same database — no separate store, no ETL.",
      "Plans are content-addressed on `(goal-fingerprint, schema-hash)`, so a repeated weekly cost rollup hits the cache and returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "No automatic token metering — nlqdb stores and aggregates the usage rows you write; counting tokens and computing cost per call is your app's job (or your provider SDK's).",
      "No ingesting your existing logging or billing pipeline — nlqdb stores the usage rows you write to it. If those rows already live in a Postgres or ClickHouse you run, connect it with the signed-in BYO connect verb and query it in place.",
      "No live streaming cost meter — the table refreshes on query, not via websocket push; realtime dashboards are roadmap, not shipped.",
    ],
    faqs: [
      {
        q: "Why not just total token usage in my application code?",
        a: "Because the questions are aggregations — spend per user, tokens per model, cost per day — and pulling rows back to sum them in app code is fragile and slow as volume grows. Asking the LLM to add them up is worse: arithmetic over a list is a hallucination generator. nlqdb runs the GROUP BY in Postgres and shows you the SQL it ran.",
      },
      {
        q: "How do the token and cost numbers get into the database?",
        a: "Write one row per LLM call — user, model, prompt and completion tokens, computed cost, timestamp — with the deterministic `nlqdb_remember` MCP tool or a parameterised INSERT through `POST /v1/run`. The row shape stays a trust boundary, built server-side, not LLM-guessed. Then ask the cost questions in English over the same table.",
      },
      {
        q: "Can I see the SQL behind the cost numbers?",
        a: "Always — every answer returns the result rows plus the compiled SQL under a trace toggle, so you can verify the grain (per call vs per user) before trusting a spend figure. nlqdb never hides the SQL behind the answer.",
      },
      {
        q: "Is this a replacement for an LLM observability tool like Langfuse or Helicone?",
        a: "No — those proxy or instrument your calls and capture token and cost automatically, with tracing UIs built for it. nlqdb is the database half: you decide what to log, and you get a SQL query planner over it for ad-hoc 'spend per X' questions without a per-seat dashboard tool. They compose; nlqdb doesn't proxy your traffic.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=token+cost",
        label: "r/LLMDevs — recurring threads on tracking token usage and cost per user.",
      },
      {
        url: "https://hn.algolia.com/?q=llm+token+cost",
        label: 'HN search: "llm token cost" — discussion on metering and attributing LLM spend.',
      },
      {
        url: "https://www.reddit.com/r/LocalLLaMA/search/?q=token+usage",
        label: 'r/LocalLLaMA — "token usage / cost tracking" recurring discussion hub.',
      },
    ],
  },
  {
    slug: "analyze-agent-tool-call-logs",
    metaTitle: "Log AI agent tool calls and query which fails most",
    metaDescription:
      "Log every agent tool call as a row and ask in English. nlqdb provisions Postgres and runs the GROUP BY, so 'error rate per tool' is a real query.",
    persona: "P2 agent builder",
    searchTitle: "How do I log my AI agent's tool calls and query which tool fails most?",
    oneLiner:
      "If your agent calls tools and you need to know which tool fails most and how slow each one is — log every tool call as a row and ask in English. nlqdb provisions Postgres from your first goal and runs the GROUP BY in SQL, so 'error rate per tool' is a real query, not a grep over traces.",
    painContext:
      "Agents fail across steps — a tool returns the wrong shape, a call times out, a retrieval step finds the wrong doc — and the questions that matter are aggregations: which tool fails most, p95 latency per tool, calls per session, success rate this week. Those answers live in flat trace logs or a JSON column, where you grep instead of GROUP BY. Counting failures by hand (or asking the LLM to tally a log) doesn't scale; these are queries, and queries want a planner.",
    demoGoal: "error rate and average latency grouped by tool name this week, worst first",
    demoWhy:
      "The first reliability question an agent team asks — which tool is failing and how slow — is one English goal here, not a hand-written GROUP BY over a trace log.",
    howNlqdbAnswers: [
      "Log each tool call as a typed row — tool, session id, status, latency_ms, timestamp — so error-rate-per-tool and p95-latency run as SQL GROUP BY.",
      "Ask the reliability question in English via `<nlq-data>`, the `@nlqdb/sdk`, or MCP `nlqdb_query`; every answer returns rows plus the compiled SQL.",
      "Write call records with the deterministic `nlqdb_remember` tool or a `POST /v1/run` parameterised INSERT, then report over the same database — no separate analytics store.",
      "Plans are content-addressed on `(goal-fingerprint, schema-hash)`, so a repeated weekly reliability rollup hits the cache and returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "No automatic tracing — nlqdb stores and aggregates the call rows you write; capturing each tool invocation, its status, and its latency is your agent framework's job (or an OTel/tracing SDK's).",
      "No nested trace-tree UI — nlqdb answers tabular 'per tool / per session' aggregations, not the multi-step span waterfall a dedicated agent-observability tool draws.",
      "No ingesting your existing tracing pipeline — nlqdb stores the call rows you write to it. If those rows already live in a Postgres or ClickHouse you run, connect it with the signed-in BYO connect verb and query it in place.",
    ],
    faqs: [
      {
        q: "Why not just count tool failures in my application code?",
        a: "Because the questions are aggregations — failures per tool, p95 latency, calls per session — and pulling rows back to tally them in app code is fragile and slow as call volume grows. Asking the LLM to count a log is worse: arithmetic over a list hallucinates. nlqdb runs the GROUP BY in Postgres and shows you the SQL it ran, so you can trust the grain.",
      },
      {
        q: "How do the tool-call records get into the database?",
        a: "Write one row per tool call — tool name, session id, status, latency, timestamp — with the deterministic `nlqdb_remember` MCP tool or a parameterised INSERT through `POST /v1/run`. The row shape stays a trust boundary, built server-side, not LLM-guessed. Then ask the reliability questions in English over the same table.",
      },
      {
        q: "Can I see the SQL behind the error rates?",
        a: "Always — every answer returns the result rows plus the compiled SQL under a trace toggle, so you can check the grain (per call vs per session) before trusting a failure rate. nlqdb never hides the SQL behind the answer.",
      },
      {
        q: "Is this a replacement for an agent-observability tool like Langfuse or AgentOps?",
        a: "No — those instrument your agent and capture every span automatically, with nested trace-tree UIs built for debugging one run. nlqdb is the database half: you decide what to log, and you get a SQL query planner over it for ad-hoc 'per tool / per week' questions without a per-seat dashboard. They compose; nlqdb doesn't trace your runs.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=agent+tool+call+logging",
        label: "r/LLMDevs — recurring threads on logging and debugging agent tool calls.",
      },
      {
        url: "https://hn.algolia.com/?q=agent+observability",
        label:
          'HN search: "agent observability" — discussion on tracing and analyzing agent tool calls.',
      },
      {
        url: "https://www.reddit.com/r/LangChain/search/?q=tool+call+errors",
        label: 'r/LangChain — "tool call errors / reliability" recurring discussion hub.',
      },
    ],
  },
  {
    slug: "analyze-rag-retrieval-logs",
    metaTitle: "Log RAG retrievals and query which sources rank top",
    metaDescription:
      "Log each RAG retrieval as a row and ask in English. nlqdb provisions Postgres and runs the GROUP BY, so 'retrievals per source this week' is a real query.",
    persona: "P2 agent builder",
    searchTitle: "How do I log my RAG retrievals and query which sources get used most?",
    oneLiner:
      "If your RAG agent retrieves chunks and you need to know which sources get used most — log each retrieval as a row and ask in English. nlqdb provisions Postgres from your first goal and runs the GROUP BY in SQL, so 'retrievals per source this week' is a real query, not a scan over a vector-store log.",
    painContext:
      "RAG agents retrieve chunks from a vector store on every query, and the questions that tell you whether retrieval is healthy are aggregations: which source documents get retrieved most, which ones never surface, average relevance score per source, retrievals per session. Those answers live in flat retrieval logs or scattered across vector-store query traces, where you scan instead of GROUP BY. Tallying by hand — or asking the LLM to count a log — doesn't scale; these are queries, and queries want a planner.",
    demoGoal:
      "retrieval count and average relevance score grouped by source document this week, most retrieved first",
    demoWhy:
      "The first retrieval-quality question a RAG team asks — which sources get pulled most and how relevant they score — is one English goal here, not a hand-written GROUP BY over a retrieval log.",
    howNlqdbAnswers: [
      "Log each retrieval as a typed row — query id, source doc, relevance score, timestamp — so retrievals-per-source and avg-score run as SQL GROUP BY.",
      "Ask the retrieval-quality question in English via `<nlq-data>`, the `@nlqdb/sdk`, or MCP `nlqdb_query`; every answer returns rows plus the compiled SQL.",
      "Write retrieval records with the deterministic `nlqdb_remember` tool or a `POST /v1/run` parameterised INSERT, then report over the same database — no separate analytics store.",
      "Plans are content-addressed on `(goal-fingerprint, schema-hash)`, so a repeated weekly retrieval rollup hits the cache and returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "No vector search or embedding — nlqdb stores and aggregates the retrieval rows you write; the similarity search that picks the chunks stays in your vector store (Pinecone, pgvector, Chroma).",
      "No automatic capture — logging each retrieval, its source, and its relevance score is your RAG pipeline's job (or your framework's callback hook).",
      "No ingesting your existing log or vector store — nlqdb stores the retrieval rows you write to it. If those rows already live in a Postgres or ClickHouse you run, connect it with the signed-in BYO connect verb; the vector similarity search stays in your vector store regardless.",
    ],
    faqs: [
      {
        q: "Why not just count RAG retrievals in my application code?",
        a: "Because the questions are aggregations — retrievals per source, average relevance, sources that never surface — and pulling rows back to tally them in app code is fragile and slow as your corpus grows. Asking the LLM to count a log is worse: arithmetic over a list hallucinates. nlqdb runs the GROUP BY in Postgres and shows you the SQL it ran.",
      },
      {
        q: "How do the retrieval records get into the database?",
        a: "Write one row per retrieval — query id, source document, chunk id, relevance score, timestamp — with the deterministic `nlqdb_remember` MCP tool or a parameterised INSERT through `POST /v1/run`. The row shape stays a trust boundary, built server-side, not LLM-guessed. Then ask the retrieval-quality questions in English over the same table.",
      },
      {
        q: "Does nlqdb do the vector search or retrieval itself?",
        a: "No — the embedding and similarity search that picks which chunks to retrieve stays in your vector store (Pinecone, pgvector, Chroma, Weaviate). nlqdb is the database half: you log what got retrieved, and you get a SQL query planner over that log for 'per source / per week' questions. They compose; nlqdb doesn't embed or rank your documents.",
      },
      {
        q: "Can I see the SQL behind the retrieval numbers?",
        a: "Always — every answer returns the result rows plus the compiled SQL under a trace toggle, so you can check the grain (per retrieval vs per query) before trusting a usage figure. nlqdb never hides the SQL behind the answer.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/LangChain/search/?q=rag+retrieval+evaluation",
        label: "r/LangChain — recurring threads on evaluating and debugging RAG retrieval quality.",
      },
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=rag+evaluation",
        label:
          'r/LLMDevs — "RAG evaluation / which chunks get retrieved" recurring discussion hub.',
      },
      {
        url: "https://hn.algolia.com/?q=rag+retrieval",
        label:
          'HN search: "rag retrieval" — discussion on measuring and analyzing what RAG pipelines retrieve.',
      },
    ],
  },
  {
    slug: "track-llm-eval-scores-across-prompt-versions",
    metaTitle: "Track LLM eval scores across prompt versions",
    metaDescription:
      "Log each scored eval case as a row and ask in English. nlqdb runs the GROUP BY in Postgres, so 'pass rate per prompt version' is a real query.",
    persona: "P2 agent builder",
    searchTitle: "How do I track and query my LLM eval scores across prompt versions?",
    oneLiner:
      "If you run LLM evals and need to know which prompt version regressed — log each scored case as a row and ask in English. nlqdb provisions Postgres from your first goal and runs the GROUP BY in SQL, so 'pass rate per prompt version this month' is a real query, not a spreadsheet pivot.",
    painContext:
      "Teams shipping LLM features run evals on every prompt change — a set of test cases scored pass/fail or 0-1 — and the questions that tell you whether a change helped are aggregations: pass rate per prompt version, average score per model, which test cases regressed between v3 and v4, score trend over the last month. Those answers live in eval-tool exports, JSON run logs, or spreadsheets, where you pivot by hand instead of GROUP BY. Asking the LLM to tally a run log doesn't scale and miscounts; these are queries, and queries want a planner.",
    demoGoal:
      "pass rate and average score grouped by prompt version this month, newest version first",
    demoWhy:
      "The first eval-tracking question a team asks — did pass rate go up or down across prompt versions — is one English goal here, not a hand-built pivot over a run log.",
    howNlqdbAnswers: [
      "Log each scored eval case as a typed row — prompt version, test case, model, score, pass/fail — so pass-rate-per-version runs as SQL GROUP BY.",
      "Ask the regression question in English via `<nlq-data>`, the `@nlqdb/sdk`, or MCP `nlqdb_query`; every answer returns rows plus the compiled SQL.",
      "Write eval records with the deterministic `nlqdb_remember` tool or a `POST /v1/run` parameterised INSERT, then trend over the same database — no separate analytics store.",
      "Plans are content-addressed on `(goal-fingerprint, schema-hash)`, so a repeated weekly pass-rate rollup hits the cache and returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "No running the evals or scoring outputs — your eval harness (promptfoo, Braintrust, LangSmith, or a custom judge) produces the scores; nlqdb stores and aggregates them.",
      "No LLM-as-judge built in — you bring the score per case; nlqdb is the query planner over the scored results, not the grader.",
      "No ingesting your existing eval store or LangSmith project — nlqdb stores the scored rows you write to it. If those scores already live in a Postgres or ClickHouse you run, connect it with the signed-in BYO connect verb and query it in place.",
    ],
    faqs: [
      {
        q: "Why not track LLM eval results in a spreadsheet?",
        a: "Because a spreadsheet can't answer 'which test cases regressed between v3 and v4' or 'pass rate per model this month' without manual pivoting, and it breaks as runs pile up. Those are GROUP BY and trend queries. Log each scored case as a row and nlqdb runs the aggregation in Postgres, showing the SQL it ran.",
      },
      {
        q: "How do the eval results get into the database?",
        a: "Write one row per scored case — prompt version, test case id, model, score, pass/fail, timestamp — with the deterministic `nlqdb_remember` MCP tool or a parameterised INSERT through `POST /v1/run`. The row shape stays a trust boundary, built server-side, not LLM-guessed. Then ask the trend questions in English over the same table.",
      },
      {
        q: "Does nlqdb run the evals or score the outputs itself?",
        a: "No — your eval harness (promptfoo, Braintrust, LangSmith, or a custom LLM-as-judge) runs the cases and produces the scores. nlqdb is the database half: you log the scored results and get a SQL query planner over them for 'per version / over time' questions. They compose; nlqdb doesn't grade your outputs.",
      },
      {
        q: "Can I see the SQL behind a regression number?",
        a: "Always — every answer returns the result rows plus the compiled SQL under a trace toggle, so you can check the grain (per case vs per run) before trusting a pass-rate figure. nlqdb never hides the SQL behind the answer.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=eval",
        label: "r/LLMDevs — recurring threads on tracking and comparing LLM eval results.",
      },
      {
        url: "https://www.reddit.com/r/LangChain/search/?q=evaluation",
        label:
          'r/LangChain — "how do you track eval scores across prompt versions" recurring discussion hub.',
      },
      {
        url: "https://hn.algolia.com/?q=llm+eval",
        label: 'HN search: "llm eval" — discussion on measuring and tracking LLM output quality.',
      },
    ],
  },
  {
    slug: "safely-give-ai-agent-database-access",
    metaTitle: "Safely give an AI agent database access",
    metaDescription:
      "nlqdb keeps agents on the data side of a trust boundary: parameterised writes, a fail-closed SQL validator, Postgres RLS per row, and the SQL always shown.",
    persona: "P2 agent builder",
    searchTitle:
      "How do I safely give an AI agent database access without it running dangerous SQL?",
    oneLiner:
      "If you want an AI agent to use a database without handing it a connection string and hoping it never emits a DROP, nlqdb keeps the agent on the data side of a trust boundary: writes are server-built parameterised inserts, read SQL passes a fail-closed three-stage validator, Postgres RLS isolates every row, and the compiled SQL is always shown.",
    painContext:
      "Teams wiring an agent to SQL reach for the obvious shape — a read-only database role and a connection string in the tool config — then find it's leaky. A 'read-only' check enforced in app code is one SQL-comment trick away from a DELETE, a perfectly valid join can expose an oauth_tokens column, a single heavy query can exhaust the connection pool, and prompt-injected text sitting in a stored row can steer the next query. The risk is the agent holding credentials and authoring the SQL.",
    demoGoal: "things the agent logged grouped by type with a count of each",
    demoWhy:
      "The agent asks in English; nlqdb compiles and shows the exact SELECT, so you audit the grain — and the validator would have rejected anything that wasn't a read before it ran.",
    howNlqdbAnswers: [
      "Agent writes go through `nlqdb_remember`: the server builds a parameterised INSERT from a fixed column allow-list, so the agent supplies data, never SQL.",
      "Read SQL passes a three-stage validator — leading-verb gate, `node-sql-parser` AST parse, embedded-verb walk — that fails closed, so a CTE-hidden DROP is rejected.",
      "Postgres row-level security isolates tenant rows at the engine, enforced on reads and writes regardless of SQL shape — not a guard in app code.",
      "Every answer returns the compiled SQL under a trace toggle, and destructive operations show a row-count diff that needs a second confirmation before applying.",
    ],
    whatItDoesnt: [
      "nlqdb can connect to a Postgres you already run (the signed-in BYO connect verb), but connecting one does not import these guardrails onto it — the server-built-write boundary and per-tenant RLS apply to databases nlqdb provisions, so the safe-store model on this page is the provisioned database, not a connected prod DB. On a connected database, scope safety with a least-privilege role.",
      "No per-query statement-timeout or cost cap yet — a heavy SELECT can still run long; resource-exhaustion guards are tracked in the db-adapter, not wired.",
      "No per-agent (sub-tenant) row scoping yet — `app.agent_id` RLS is roadmap; today isolation is per-tenant / per-database, not per-agent-within-a-tenant.",
    ],
    faqs: [
      {
        q: "Is a read-only Postgres role enough to let an AI agent query my database safely?",
        a: "It's a start, but on its own it's leaky: a 'read-only' check enforced in app code is one SQL-comment trick from a write, a valid join can still expose a credentials column, and one heavy query can exhaust your connection pool. nlqdb layers engine-level guards — a fail-closed three-stage SQL validator plus Postgres row-level security — instead of trusting a single role or a single regex.",
      },
      {
        q: "How does nlqdb stop an agent from running a destructive or injected query?",
        a: "Writes never use agent-authored SQL — `nlqdb_remember` builds a parameterised INSERT server-side from a fixed column allow-list. Read SQL passes three independent stages (a leading-verb gate, a `node-sql-parser` AST parse, and an embedded-verb/function walk) and fails closed, so a CTE-hidden DROP, a `pg_sleep`, or an unparseable statement is rejected before it runs.",
      },
      {
        q: "Can I see exactly what SQL the agent ran?",
        a: "Always — every answer returns the result rows plus the compiled SQL under a trace toggle, and any destructive operation shows a row-count diff that needs a second confirmation before it applies. The SQL is the audit surface; nlqdb never hides it behind the answer.",
      },
      {
        q: "Can I point nlqdb at my existing production database to make it agent-safe?",
        a: "You can connect an existing database (the signed-in BYO connect verb), but that doesn't make it agent-safe — the server-built writes and per-tenant RLS on this page apply to databases nlqdb provisions, not one you connect. On a connected prod DB, scope a least-privilege role; for hard isolation, a read replica plus the validated read path is the safer shape.",
      },
    ],
    sources: [
      {
        url: "https://hn.algolia.com/?q=ai+agent+database",
        label:
          'HN search: "ai agent database" — recurring threads on giving agents safe DB access.',
      },
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=agent+database+access",
        label:
          "r/LLMDevs — recurring threads on safe agent/LLM database access and SQL guardrails.",
      },
      {
        url: "https://www.reddit.com/r/AI_Agents/search/?q=database",
        label: 'r/AI_Agents — "let my agent query a database safely" recurring discussion hub.',
      },
    ],
  },
  {
    slug: "share-memory-across-multiple-ai-agents",
    metaTitle: "Give multiple AI agents shared persistent memory",
    metaDescription:
      "Give a crew of agents one Postgres they all write to with nlqdb_remember and recall in English — every row tagged by agent, so you can roll memory up.",
    persona: "P2 agent builder",
    searchTitle: "How do I give multiple AI agents shared, persistent memory?",
    oneLiner:
      "If you want a crew of agents to share one memory instead of each keeping its own, nlqdb gives them a single Postgres they all write to with `nlqdb_remember` and recall in English — every row tagged with the agent that wrote it, so you can roll the team's memory up per agent.",
    painContext:
      "Teams running multi-agent systems (CrewAI, LangGraph, AutoGen) hit the same wall: each agent keeps its own context, so they duplicate work, contradict each other, and lose decisions between steps. The usual fix is a shared vector store, but embeddings can't answer 'what did the research agent decide?' or 'how many tasks did each agent close?' — those are structured-query questions, not similarity ones.",
    demoGoal: "memories grouped by the agent that wrote them with a count of each",
    demoWhy:
      "Each agent's writes carry an `agent_id`, so one English question rolls the shared memory up per agent — the cross-team view a per-agent store can't give you.",
    howNlqdbAnswers: [
      "Every agent writes to one shared Postgres via `nlqdb_remember`: the server builds a parameterised insert, so each agent supplies data, never SQL.",
      "Every row carries `agent_id`; facts and episodes also carry `end_user_id` and `thread_id`, so you attribute shared memory by which agent, user, or thread wrote it.",
      "Any agent recalls in English via `nlqdb_query` — nlqdb compiles NL→SQL over shared tables, so one agent reads what another wrote, with the SQL shown.",
      "It's one Postgres, so the engine handles concurrent writes; entities upsert on `(agent_id, kind, canonical_name)` so two agents recording the same thing don't duplicate.",
    ],
    whatItDoesnt: [
      "No per-agent access control yet — every agent sharing one nlqdb database sees the same rows. Engine-enforced private-vs-shared scoping (`app.agent_id` RLS) is roadmap, not shipped; today the boundary is per-database / per-tenant.",
      "No semantic / vector recall — recall is structured SQL (filter, `GROUP BY`, aggregate), not embedding similarity. Keep embeddings in your vector store; nlqdb is the structured shared memory beside it, not a replacement for it.",
      "This shared memory is a database nlqdb provisions for the crew — not a layer over a store you already run. You can connect an existing Postgres with the signed-in BYO connect verb instead, but the shared-memory model here assumes nlqdb owns the database all agents write to.",
    ],
    faqs: [
      {
        q: "How do multiple AI agents share memory in nlqdb?",
        a: "All agents write to and read from one shared Postgres database. Writes go through `nlqdb_remember` (a server-built parameterised insert); reads go through `nlqdb_query` (English compiled to SQL). Every row is tagged with the `agent_id` that wrote it, so one agent can recall another's memory and you can roll the whole crew's memory up per agent.",
      },
      {
        q: "Do I need a vector database for shared multi-agent memory?",
        a: "Only if your recall is similarity search. A lot of multi-agent memory is structured — 'what did each agent decide', 'count tasks per agent', 'the latest fact about this project' — which is a SQL question, not an embedding one. nlqdb covers that structured half; keep a vector store alongside it for semantic recall (that stays in your vector store, it's not shipped here).",
      },
      {
        q: "Can one agent read what another agent remembered?",
        a: "Yes — all agents sharing an nlqdb database query the same tables, so the research agent's facts are visible to the writer agent via `nlqdb_query`. The honest limit: there's no per-agent access control yet (`app.agent_id` RLS is roadmap), so today it's shared-by-default — every agent on that database sees every row.",
      },
      {
        q: "How does nlqdb handle concurrent writes from many agents at once?",
        a: "It's one Postgres, so concurrent inserts from multiple agents are handled by the database, not a hand-rolled merge loop. Entities upsert on `(agent_id, kind, canonical_name)`, so two agents recording the same project don't create duplicate rows — the conflict resolves to a single updated entity.",
      },
    ],
    sources: [
      {
        url: "https://hn.algolia.com/?q=multi-agent%20memory",
        label:
          'HN search: "multi-agent memory" — recurring threads on sharing state/memory across a crew of agents.',
      },
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=shared%20memory%20agents",
        label: "r/LLMDevs — recurring threads on shared/persistent memory across multiple agents.",
      },
      {
        url: "https://www.reddit.com/r/AI_Agents/search/?q=shared%20memory",
        label: 'r/AI_Agents — "how do my agents share memory" recurring discussion hub.',
      },
    ],
  },
  {
    slug: "isolate-ai-agent-memory-per-tenant",
    metaTitle: "Isolate AI agent memory per tenant, safely",
    metaDescription:
      "nlqdb enforces tenant isolation in the database: every Postgres carries a row-level-security policy that fails closed — no scope returns no rows.",
    persona: "P2 agent builder",
    searchTitle: "How do I isolate AI agent memory per tenant so accounts can't read each other?",
    oneLiner:
      "If your agent stores memory for many customers and one tenant's rows must stay invisible to another, nlqdb enforces it in the database: every provisioned Postgres carries a row-level-security policy keyed on the tenant, set per request, and fails closed — a missing scope returns no rows, never someone else's.",
    painContext:
      "The moment agent memory goes multi-tenant in production, the fear is a cross-tenant leak: one customer's facts surfacing in another's answer. The usual defence is a `WHERE tenant_id = ?` filter in application code, but it lives in the same layer that writes the query — one forgotten predicate, one LLM-generated statement that drops it, and every tenant's memory is exposed at once. Scope you can forget isn't isolation.",
    demoGoal: "memories grouped by user with a count of each",
    demoWhy:
      "The per-user breakdown an agent runs over its own memory — group by user, count each — is the same grain the engine isolates at the row level, below whatever SQL the model writes.",
    howNlqdbAnswers: [
      "Every Postgres gets a `tenant_isolation` RLS policy keyed on `app.tenant_id`, set per request — the engine filters reads and writes, whatever SQL the LLM emits.",
      "RLS fails closed: if tenant id is unset, the policy blocks all rows — a missing scope returns nothing, not another tenant's data.",
      "Per-`(mcp_host, device_id)` `sk_mcp_*` keys scope access per agent and device, so one tenant can share memory across an agent fleet without exposing another tenant's rows.",
      "Want hard physical isolation? Give each customer their own database — `nlqdb_query` with no `db` set provisions a fresh Postgres from the first English goal.",
    ],
    whatItDoesnt: [
      "No per-end-user row scoping *within one shared database* yet — agent-scope RLS keyed on `app.agent_id` is in progress; today sub-tenant isolation is one key or one database per agent, not a single-DB row policy.",
      "No role hierarchy or app-level RBAC — isolation is tenant-grained RLS plus per-device keys, not a permissions matrix; model roles and grants in your own app.",
      "No applying this RLS isolation onto a database you already run — the tenant-isolation policy is set up on databases nlqdb provisions. You can connect an existing Postgres with the signed-in BYO connect verb, but nlqdb does not add its row-level-security policy to a database you bring; isolation there stays your schema's responsibility.",
    ],
    faqs: [
      {
        q: "How does nlqdb isolate AI agent memory between tenants?",
        a: "Every table in a provisioned database has a `tenant_isolation` row-level-security policy keyed on `current_setting('app.tenant_id')`, and the read/write path sets that value transaction-locally on every request. Postgres applies the predicate to each statement, so isolation lives in the engine, not in application code you have to remember to write.",
      },
      {
        q: "What stops the LLM's SQL from reading another tenant's rows?",
        a: "Row-level security runs below the SQL. The policy predicate is enforced on every read regardless of the CTEs, JOINs, or aliases the model writes — the compiled SQL can't widen its own scope. Even a query with no tenant filter at all only sees the current tenant's rows, because the engine adds the boundary, not the query.",
      },
      {
        q: "Can I isolate AI agent memory per end-user, not just per account?",
        a: "Within a single shared database, per-user / per-agent row scoping (`app.agent_id`) is in progress — not shipped yet. Today the shipped boundaries are per-tenant RLS and per-device API keys; for hard per-user isolation now, give each end-user their own provisioned database.",
      },
      {
        q: "How is this multi-tenant isolation different from a WHERE clause?",
        a: "A `WHERE tenant_id = ?` filter lives in application code, so one forgotten predicate — or one LLM-generated query that omits it — leaks every tenant. RLS lives in the database and applies to every statement, and it fails closed: a missing scope returns no rows instead of someone else's. The blast radius of a mistake is nothing, not everything.",
      },
    ],
    sources: [
      {
        url: "https://www.postgresql.org/docs/current/ddl-rowsecurity.html",
        label:
          "Postgres Row Security Policies — the engine-level mechanism nlqdb's tenant isolation is built on.",
      },
      {
        url: "https://hn.algolia.com/?q=multi-tenant%20row%20level%20security",
        label:
          'HN search: "multi-tenant row level security" — recurring threads on isolating tenants in one Postgres.',
      },
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=multi-tenant%20memory",
        label:
          "r/LLMDevs — recurring threads on multi-tenant / per-user isolation for agent memory.",
      },
    ],
  },
  {
    slug: "query-existing-postgres-in-natural-language",
    persona: "P4 backend engineer",
    metaTitle: "Query your existing Postgres in plain English — nlqdb",
    metaDescription:
      "Connect your Postgres with nlq db connect and ask it questions in English — nlqdb introspects the live schema, runs SQL in place, and shows it every time.",
    searchTitle: "How do I add a natural-language query layer over my existing Postgres?",
    oneLiner:
      "If you already run Postgres and want to ask it questions in English — without building or training a text-to-SQL stack — connect it to nlqdb with `nlq db connect` (or `POST /v1/db/connect`). nlqdb introspects your live schema, compiles English to SQL, runs it on your own database, and shows the SQL every time. Your data never leaves your Postgres.",
    painContext:
      "Backend engineers at small startups already own a Postgres and don't want a second store — they want a natural-language admin layer over the one they run, so a teammate (or an agent) can ask 'how many signups per plan this month?' without filing a SQL ticket. Most text-to-SQL tooling assumes you'll curate a training corpus, embed schema docs, or stand up a RAG layer first. The simple want — point it at the database I already have and let me ask — has had no clean shape.",
    demoGoal: "users grouped by signup month with a count of each",
    demoWhy:
      "The kind of ad-hoc admin question you'd otherwise hand-write SQL for — a grouped count over your own schema — answered from one English goal.",
    howNlqdbAnswers: [
      "Connect your database once with `POST /v1/db/connect` (or `nlq db connect`, the SDK, or `nlqdb_connect_database`); nlqdb introspects the live schema — no training corpus.",
      "Your connection URL is sealed at rest (AES-256-GCM); the host is egress-guarded and re-checked before every query; only a redacted pill stays unsealed.",
      "English compiles to SQL and runs on your own Postgres — every answer returns rows plus the compiled SQL to audit.",
      "The data never moves — nlqdb queries your database in place over its own connection; no copy, no ETL, no second store to sync.",
    ],
    whatItDoesnt: [
      "No anonymous connect — pointing nlqdb at a database you run is a signed-in account verb on the SDK, CLI, and MCP; the public `<nlq-data>` embed holds a read-scoped key, never a connection credential, so the connect step isn't an embed.",
      "No engine-side guardrails imported onto your database — the per-tenant RLS and server-built-write trust boundary nlqdb applies to databases it provisions are not added to a database you already run; nlqdb executes the compiled SQL with whatever privileges your connection role has, so scope it with a least-privilege (read-only) role.",
      "ClickHouse can be connected too, but the planner emits Postgres-flavored SQL and the validator is Postgres-dialect today (a known correctness gap, not a security one) — Postgres is the smooth path; ClickHouse-only syntax may mis-compile until the engine-aware planner lands.",
    ],
    faqs: [
      {
        q: "How do I connect my existing Postgres to nlqdb?",
        a: 'Once, with the connect verb: `POST /v1/db/connect { engine: "postgres", connection_url }`, or `nlq db connect`, the SDK `client.databases.connect`, or the MCP `nlqdb_connect_database` tool. nlqdb validates the connection, introspects your schema, seals the URL at rest, and mints a per-database key. After that you ask in English over your own database.',
      },
      {
        q: "Does my data leave my database when I use natural-language queries?",
        a: "No. nlqdb queries your Postgres in place over its own connection — there's no copy, no ETL, no analytics mirror. Your connection URL is sealed with AES-256-GCM at rest; only a redacted connection pill is stored unsealed for the dashboard. The rows stay in your database.",
      },
      {
        q: "How is this different from Vanna AI or training a text-to-SQL model on my schema?",
        a: "There's no training corpus or per-tenant fine-tune to maintain. nlqdb prompts directly from your live schema fingerprint plus a recent-tables hint, caches the plan on `(goal-fingerprint, schema-hash)`, and shows the compiled SQL every time. The equivalent of training is the automatic plan cache, not a curated example set you keep alive.",
      },
      {
        q: "Can I limit what nlqdb is allowed to do on my database?",
        a: "Yes — connect with a least-privilege role. nlqdb runs the compiled SQL with exactly the privileges your connection URL's role has, so a read-only role keeps it read-only at the engine. On top of that, the SQL validator allowlists verbs and the trace toggle shows every statement before you trust the answer.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/PostgreSQL/search/?q=natural+language",
        label:
          "r/PostgreSQL — recurring threads on natural-language / English querying over an existing Postgres.",
      },
      {
        url: "https://hn.algolia.com/?q=text+to+sql",
        label:
          'HN search: "text to sql" — discussion on querying your own database in English without a training loop.',
      },
      {
        url: "https://www.reddit.com/r/dataengineering/search/?q=text+to+sql",
        label: "r/dataengineering — practitioner threads on text-to-SQL over production databases.",
      },
    ],
  },
  {
    slug: "store-form-submissions-without-backend",
    persona: "P1 solo builder",
    metaDescription:
      "Store waitlist, contact, or survey submissions without a backend: write each with the SDK or POST /v1/run, then ask 'signups per day' in plain English.",
    searchTitle: "How do I store and query form submissions without a backend?",
    oneLiner:
      "If your landing page needs to capture form submissions — a waitlist, contact form, or survey — without running a backend, give nlqdb a database: write each submission with the SDK or a `POST /v1/run` insert, then ask 'signups per day' or 'replies by source' in plain English.",
    painContext:
      "Indie builders shipping a landing page or static site need somewhere to put form submissions — waitlist emails, contact-form messages, early-access signups — and the options all feel heavy: stand up a server and a database, pay a form SaaS that charges per submission, or glue a spreadsheet to a webhook. Then the moment you want 'how many signups this week?' or 'which referrer drove the most?', a pile of rows in a spreadsheet is the wrong shape for the question.",
    demoGoal: "signups grouped by day with a count of each",
    demoWhy:
      "The first question you ask after a launch — how many signups came in and when — is one English goal here, not a hand-written GROUP BY over a submissions table.",
    howNlqdbAnswers: [
      "Write each submission as a row with the `@nlqdb/sdk` or a `POST /v1/run` parameterised insert — no server of your own to run.",
      "Anonymous mode provisions a Postgres in seconds on the free chain — no signup before your first submission lands.",
      "Ask 'signups per day' or 'submissions by source' in English via `<nlq-data>` or the SDK; every answer shows the compiled SQL.",
      "Adopt the anonymous database into your account within 72 hours to keep submissions past the trial window — no re-import.",
    ],
    whatItDoesnt: [
      "The public `<nlq-data>` embed is read-scoped — it renders answers, it is not a write endpoint. Submissions go in through the SDK or `POST /v1/run`, run from your page's own fetch or a tiny serverless function, never from a write key exposed in client HTML.",
      "No email sending, double-opt-in, or autoresponders — nlqdb stores and queries the rows; delivering the welcome email is your ESP's job (Resend, Postmark, Mailchimp).",
      "No built-in spam or CAPTCHA protection — nlqdb stores whatever you write to it; bot-filtering the form is your front-end's responsibility (honeypot, Turnstile, rate-limit).",
    ],
    faqs: [
      {
        q: "Can I collect form submissions without running a backend server?",
        a: "Yes — provision an nlqdb database (anonymous mode mints one in seconds) and write each submission as a row with the `@nlqdb/sdk` or a `POST /v1/run` parameterised insert. The insert call runs from your page's fetch or a small serverless function, so there's no server of your own to maintain. Then query the submissions in English. The honest limit: the public `<nlq-data>` embed reads, it doesn't write.",
      },
      {
        q: "How do I see how many signups I got per day or per source?",
        a: "Ask in English — 'signups grouped by day with a count' or 'submissions by referrer this week'. nlqdb compiles it to SQL over your submissions table, runs it, and returns the ranked rows with the compiled SQL under a trace toggle so you can verify the grain before trusting the number.",
      },
      {
        q: "Is this a replacement for a form service like Formspree or Tally?",
        a: "No — those render the form, capture the POST, and email you the entry, with spam filtering built in. nlqdb is the database half: you decide what to store and you get a SQL query planner over it for ad-hoc 'how many / by source' questions, without a per-submission fee or a spreadsheet pivot. They compose — point your form's handler at an nlqdb insert.",
      },
      {
        q: "How do I keep the data if I started in anonymous mode?",
        a: "Sign in within the 72-hour anonymous window and click 'Adopt this database'. The database is re-keyed to your account, every submission row persists, and there's no re-import. Anonymous databases that aren't adopted sweep at 72h, so adopt before launch traffic piles up if you want to keep it.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/webdev/search/?q=form%20without%20backend",
        label: 'r/webdev — recurring "store form submissions without a backend" threads.',
      },
      {
        url: "https://www.reddit.com/r/sideproject/search/?q=waitlist",
        label: 'r/sideproject — "waitlist / signup collection" recurring discussion hub.',
      },
      {
        url: "https://hn.algolia.com/?q=form%20backend",
        label: 'HN search: "form backend" — discussion on capturing form data without a server.',
      },
    ],
  },
  {
    slug: "answer-data-questions-without-the-data-team",
    persona: "P3 analyst",
    metaTitle: "Answer ad-hoc data questions without the data team",
    metaDescription:
      "Skip the data ticket: ask in plain English in the nlqdb chat or an <nlq-data> tag, and get the rows back with the SQL to audit — no analyst in the loop.",
    searchTitle: "How do I answer ad-hoc data questions without waiting on the data team?",
    oneLiner:
      "If a simple number means filing a data ticket and waiting days, ask the question in English instead — drop an `<nlq-data>` tag in any page or open the chat, and nlqdb compiles the SQL, runs it, and returns the rows plus the query to audit. No ticket, no analyst in the loop.",
    painContext:
      "PMs, ops, and customer-success leads who can write SQL but resent it live in a data-ticket queue: every one-off 'what's the count by status this week' becomes a request that sits behind the data team's backlog for days. Self-service BI (Metabase, Looker, ThoughtSpot) helps, but only after someone models the data and builds the dashboard — the modelling step is itself a ticket. The question is simple; the wait is the problem.",
    demoGoal: "open tickets grouped by status this week, highest first",
    demoWhy:
      "The exact 'how many by status this week' rollup that would otherwise be a data-ticket is answered here from one English goal — no analyst, no dashboard build.",
    howNlqdbAnswers: [
      'Ask in plain English — an `<nlq-data goal="...">` tag in any page, or the hosted chat — and the answer returns with the SQL shown.',
      "Point it at a Postgres you already run via the signed-in BYO connect verb, or let nlqdb provision a fresh one — no ETL.",
      "Every answer shows the compiled SQL under a `Show trace` toggle, so a curious teammate can audit the grain before trusting the number.",
      "Free chain (Groq → Gemini) is free forever and never per-seat; occasional viewers cost nothing, unlike per-viewer BI licensing.",
    ],
    whatItDoesnt: [
      "No governed semantic layer or certified-metric catalog — nlqdb answers from the schema as it is; centrally curated metric definitions stay your data team's job.",
      "No drag-and-drop charts or dashboard builder — answers come back as tables plus a one-sentence summary; visualisation is the consumer's choice.",
      "BYO connect to a Postgres you already run is signed-in only (not the public embed), and the ClickHouse dialect isn't covered yet.",
    ],
    faqs: [
      {
        q: "How is this different from self-service BI like Metabase or Looker?",
        a: "Those still need someone to model the data, define metrics, and build the dashboard before a non-analyst can self-serve — and that modelling is itself a ticket. nlqdb skips it: you ask in English and it compiles SQL against the live schema. The honest trade-off is there's no governed semantic layer, so certified company-wide metric definitions still belong with your data team.",
      },
      {
        q: "Can a non-technical teammate answer a data question without writing SQL?",
        a: "Yes — that's the point. The question stays in English; the compiled SQL is collapsed under a `Show trace` toggle so it's there to audit but never required. A PM or ops lead reads three numbers a day without filing a data ticket or learning the schema.",
      },
      {
        q: "Do I have to move our data into nlqdb first?",
        a: "No. Connect a Postgres you already run with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and query it in place — no ETL, no separate store. If you don't have a database yet, nlqdb can provision a fresh Postgres instead. Either path answers the same English question.",
      },
      {
        q: "Does this replace our data team?",
        a: "No — it removes the data-ticket queue for routine one-off questions, not the data team. Complex modelling, governed metrics, and pipeline work still belong with them. nlqdb handles the 'what's the count by status this week' asks that would otherwise sit in a backlog for days.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/analytics/search/?q=data%20team%20backlog",
        label: 'r/analytics — recurring "waiting on the data team / ticket backlog" threads.',
      },
      {
        url: "https://www.reddit.com/r/BusinessIntelligence/search/?q=self-service",
        label: "r/BusinessIntelligence — self-service-analytics discussion hub.",
      },
      {
        url: "https://hn.algolia.com/?q=self-serve%20analytics",
        label:
          'HN search: "self-serve analytics" — recurring threads on the data-ticket bottleneck.',
      },
    ],
  },
  {
    slug: "add-ask-your-data-feature-without-building-text-to-sql",
    persona: "P4 backend engineer",
    metaTitle: "Add an ask-your-data feature without building text-to-SQL",
    metaDescription:
      "Ship an ask-your-data feature without building text-to-SQL: embed <nlq-data> or call POST /v1/ask, and nlqdb returns rows plus the SQL. Buy, don't build.",
    searchTitle: "How do I add an ask-your-data feature to my app without building text-to-SQL?",
    oneLiner:
      "If you want to ship an 'ask your data' feature in your app but don't want to build and maintain a text-to-SQL pipeline, embed nlqdb: drop the `<nlq-data>` element (or call `POST /v1/ask` from your backend), and it compiles English to SQL, runs it, and returns rows plus the SQL — buy the pipeline, don't build it.",
    painContext:
      "Backend engineers at small SaaS teams keep getting the same request: let our users ask questions of their own data in plain English — a search box, a reporting tab, an in-app assistant. Building it yourself means owning a text-to-SQL stack: prompt construction, schema injection, a SQL validator so the model can't drop a table, a plan cache, and an eval harness to keep accuracy from regressing. That's a quarter of work to maintain forever for a feature that isn't your core product. The build-vs-buy question has had no obvious buy answer.",
    demoGoal: "orders grouped by month with total revenue for each",
    demoWhy:
      "The kind of in-app report your users would ask for — a grouped revenue rollup — answered from one English goal, no SQL pipeline of your own.",
    howNlqdbAnswers: [
      'Embed `<nlq-data goal="...">` in your UI, or call `POST /v1/ask` from your backend — the text-to-SQL pipeline is the API, not your code.',
      "The SQL validator allowlists the verbs the model may emit, so a generated query can't drop a table or escape its scope.",
      "Every answer returns rows plus the compiled SQL for users to audit; plans cache on `(goal, schema-hash)`.",
      "Quality is measured against BIRD Mini-Dev + Spider 2.0-lite and published — the accuracy is visible, not a marketing claim.",
    ],
    whatItDoesnt: [
      "It's a hosted pipeline you embed, not a library you vendor into your codebase — there's no self-hosted text-to-SQL container yet (roadmap, infra-gated). If the SQL generation must run inside your own infrastructure, nlqdb isn't that today.",
      "Serving many end-users each over their own data means a database (or per-tenant RLS scope) per tenant — per-user/agent row scoping within one shared database is in progress, not shipped. Today isolation is one database or one key per tenant.",
      "The public `<nlq-data>` embed holds a read-scoped key — it reads, it doesn't write, and a write or connection credential must never sit in client HTML. Writes go through the SDK or `POST /v1/run` from your backend.",
    ],
    faqs: [
      {
        q: "Should I build or buy a text-to-SQL feature for my app?",
        a: "Building it means owning the whole stack — prompt construction, schema injection, a SQL validator so the model can't mutate data, a plan cache, and an eval harness to keep accuracy from regressing — forever, for a non-core feature. nlqdb is the buy answer: embed `<nlq-data>` or call `POST /v1/ask` and the pipeline is the API. The honest trade-off: it's hosted, not a library you vendor in.",
      },
      {
        q: "How do I add a natural-language query feature without writing the SQL generation myself?",
        a: "Embed the `<nlq-data goal=\"...\">` web component in your UI, or call `POST /v1/ask` from your backend with the user's English question. nlqdb introspects the schema, compiles the goal to SQL, runs it, and returns the rows plus the SQL it ran. You write no prompt, no schema-injection glue, and no validator — that's all behind the endpoint.",
      },
      {
        q: "What stops the LLM from generating SQL that drops or corrupts a table?",
        a: "Two guardrails. The SQL validator allowlists the verbs the orchestrator may emit, so destructive statements are rejected before execution; and every answer surfaces the compiled SQL under a trace toggle so you and your users can audit the grain before trusting it. Destructive DDL also requires a row-count diff and second confirmation.",
      },
      {
        q: "Can my users each query only their own data?",
        a: "For a handful of tenants, give each its own provisioned database — clean physical isolation. For many users in one shared database, per-user/agent row scoping (`app.agent_id` RLS) is in progress, not shipped; per-tenant RLS keyed on `app.tenant_id` is the shipped boundary today. So plan on a database or an RLS-scoped key per tenant, not one open database for everyone.",
      },
    ],
    sources: [
      {
        url: "https://hn.algolia.com/?q=natural%20language%20query",
        label:
          'HN search: "natural language query" — recurring threads on adding an English-query feature to a product.',
      },
      {
        url: "https://www.reddit.com/r/SaaS/search/?q=text%20to%20sql",
        label: 'r/SaaS — "text to sql / ask your data" build-vs-buy discussion hub.',
      },
      {
        url: "https://www.reddit.com/r/dataengineering/search/?q=text+to+sql",
        label:
          "r/dataengineering — practitioner threads on building vs buying a text-to-SQL layer.",
      },
    ],
  },
  {
    slug: "store-and-query-webhook-events",
    persona: "P4 backend engineer",
    metaTitle: "Store webhook events in a database, query in plain English",
    metaDescription:
      "Store Stripe, GitHub, or Twilio webhook payloads in Postgres as JSONB, then ask 'how many events per type this week?' in English — nlqdb shows the SQL.",
    searchTitle: "How do I store webhook events in a database I can query in plain English?",
    oneLiner:
      "If you receive webhooks from Stripe, GitHub, or Twilio and want to ask 'how many events per type this week' without standing up a database first, write each verified payload to an nlqdb-provisioned Postgres and ask the report in English — the compiled SQL is shown underneath.",
    painContext:
      "A webhook receiver is easy; the database behind it is the part nobody wants to own. You wire up a tiny endpoint to accept the POST, and then you need somewhere to put the payloads and a way to ask 'how many checkout events failed yesterday' later. Standing up Postgres, designing a schema for an evolving payload, and writing the reporting queries is a side-quest for what should be an afternoon's plumbing.",
    demoGoal: "webhook events grouped by event type with a count of each",
    demoWhy:
      "The first question you ask of a webhook log — how many of each event type arrived — is one English goal here, not a schema design plus a GROUP BY you hand-write.",
    howNlqdbAnswers: [
      "Provision a Postgres in seconds, then write each webhook payload from your receiver via the `@nlqdb/sdk` client or `POST /v1/run`.",
      "Ask 'how many events per type this week' in English — nlqdb compiles the `GROUP BY` and shows the SQL it ran.",
      "Postgres JSONB stores the raw payload, so you query nested fields later without designing every column up front.",
      "Mutating writes accept an `Idempotency-Key`, so a retried delivery isn't processed twice into your store.",
    ],
    whatItDoesnt: [
      "nlqdb is not the webhook receiver — you still need a tiny endpoint (a Cloudflare Worker or serverless function) to accept the provider's POST and verify its signature. nlqdb is where you store and query, not the HTTP listener.",
      "The public `<nlq-data>` embed reads; writes go through the authenticated SDK or `POST /v1/run` with an API key the browser never sees.",
      "No built-in signature verification or dead-letter queue — that stays in your receiver; nlqdb stores the verified payloads and answers questions over them.",
    ],
    faqs: [
      {
        q: "How do I store webhook events without standing up my own Postgres?",
        a: "Point your webhook receiver at nlqdb: it provisions a Postgres for you, and each verified payload is written via the `@nlqdb/sdk` client or `POST /v1/run`. There's no connection string to manage or migration to run before the first event lands. The trade-off is honest — nlqdb owns the database it provisions, so it isn't a connector over a warehouse you already run.",
      },
      {
        q: "Can I query the stored webhook events in plain English?",
        a: "Yes. Ask 'how many checkout events this week, grouped by day' and nlqdb compiles the SQL, runs it, and shows the query alongside the rows so you can audit the grain. The raw payload is kept as JSONB, so you can also filter on nested fields you never promoted to columns.",
      },
      {
        q: "Does nlqdb receive the webhook and verify the signature for me?",
        a: "No — you keep a small receiver (a serverless function or Worker) that accepts the provider's POST and verifies its signature, then writes the payload to nlqdb. nlqdb is the queryable store and natural-language reporting layer, not the HTTP listener. Mutating writes accept an `Idempotency-Key` so a retried delivery isn't double-processed.",
      },
      {
        q: "How is this different from storing form submissions without a backend?",
        a: "Form capture is browser-side — the page's own `fetch` writes a submission behind a key. Webhooks are server-to-server: a provider like Stripe or GitHub POSTs to your endpoint, you verify, then write. Both end at the same place — a Postgres you ask 'how many' over in English — but the write path differs. See /solve/store-form-submissions-without-backend for the form case.",
      },
    ],
    sources: [
      {
        url: "https://hn.algolia.com/?q=webhook+database",
        label:
          'HN search: "webhook database" — recurring threads on where to store and query incoming webhook events.',
      },
      {
        url: "https://www.reddit.com/r/webdev/search/?q=store%20webhooks",
        label: "r/webdev — recurring 'where do I store webhook payloads' threads.",
      },
      {
        url: "https://stackoverflow.com/questions/tagged/webhooks",
        label:
          "Stack Overflow [webhooks] tag — the enduring Q&A hub for receiving and persisting webhook events.",
      },
    ],
  },
  {
    slug: "track-product-usage-without-a-data-warehouse",
    persona: "P1 solo builder",
    metaTitle: "Track product usage events without a data warehouse",
    metaDescription:
      "Track signups, feature clicks, and active users without Snowflake or per-event pricing: write events to nlqdb, then ask the rollup in English, SQL shown.",
    searchTitle: "How do I track product usage events and query them without a data warehouse?",
    oneLiner:
      "If you want to track product usage — signups, feature clicks, retention — and ask 'active users this week' without standing up Snowflake or paying Mixpanel per event, give nlqdb a database: emit each event with the SDK or a `POST /v1/run` insert, then ask the rollup in plain English with the SQL shown.",
    painContext:
      "Indie builders and small teams who want to know what their product is doing — daily active users, which feature got used, how a funnel converts — face two heavy options: pay Mixpanel/Amplitude per event and outgrow the free tier fast, or run a warehouse (Snowflake, BigQuery) plus an ingestion pipeline and learn SQL to query it. The recurring fallback on Indie Hackers and HN is 'just store events in Postgres and query them' — which is right, but then every 'active users this week' is a hand-written GROUP BY you'd rather not own.",
    demoGoal: "active users grouped by day this week, with an event count for each",
    demoWhy:
      "The first question after wiring up event tracking — how many active users per day — is one English goal here, not a windowed GROUP BY over an events table.",
    howNlqdbAnswers: [
      "Emit each event as a row with the `@nlqdb/sdk` or a `POST /v1/run` parameterised insert — no warehouse or pipeline to run.",
      "Anonymous mode provisions a Postgres in seconds on the free chain — start logging events before you sign up.",
      "Ask 'active users per day' or 'top features this week' in English via `<nlq-data>` or the SDK; every answer shows the compiled SQL.",
      "Free chain (Groq → Gemini) is free forever and never priced per event, so growing event volume never pushes you off a billing tier.",
    ],
    whatItDoesnt: [
      "No autocapture SDK, no session replay, no funnel/retention UI — nlqdb stores the events you write and answers SQL questions over them; product-analytics dashboards (PostHog, Mixpanel, Amplitude) are a different shape.",
      "You emit the events yourself — nlqdb doesn't instrument your app or pick which events matter; it's the queryable store and the English-to-SQL layer, not a tracking client.",
      "The public `<nlq-data>` embed is read-scoped — it renders answers, it isn't a write endpoint. Events go in through the SDK or `POST /v1/run`, run from your backend or a serverless function, never a write key in client HTML.",
    ],
    faqs: [
      {
        q: "Can I track product usage events without a data warehouse?",
        a: "Yes — provision an nlqdb database (anonymous mode mints one in seconds) and write each usage event as a row with the `@nlqdb/sdk` or a `POST /v1/run` parameterised insert. There's no Snowflake/BigQuery to stand up and no ingestion pipeline to run. Then ask 'active users this week' in English. The honest limit: you emit the events; nlqdb stores and queries them, it doesn't autocapture.",
      },
      {
        q: "How do I query product analytics events in plain English instead of SQL?",
        a: "Ask the question — 'active users grouped by day this week' or 'top 10 features by event count'. nlqdb compiles it to SQL over your events table, runs it, and returns the ranked rows plus the compiled SQL under a `Show trace` toggle so you can audit the grain before trusting the number.",
      },
      {
        q: "Is this a replacement for Mixpanel, Amplitude, or PostHog?",
        a: "No — those autocapture events, render funnel/retention dashboards, and do session replay. nlqdb is the database-plus-English-query half: you choose what to log and get a SQL planner over it for ad-hoc 'how many / by feature' questions, without per-event billing or a warehouse. They compose — point your tracking client's sink at an nlqdb insert.",
      },
      {
        q: "How do I keep the events if I started in anonymous mode?",
        a: "Sign in within the 72-hour anonymous window and click 'Adopt this database'. The database is re-keyed to your account, every event row persists, and there's no re-import. Anonymous databases that aren't adopted sweep at 72h, so adopt before real traffic piles up if you want to keep the history.",
      },
    ],
    sources: [
      {
        url: "https://www.indiehackers.com/search?q=product%20analytics",
        label:
          "Indie Hackers — recurring 'what do you use for product analytics' threads where 'just store events in Postgres' is the standing fallback.",
      },
      {
        url: "https://www.reddit.com/r/SaaS/search/?q=product%20analytics",
        label: "r/SaaS — recurring 'product analytics without paying per event' discussion hub.",
      },
      {
        url: "https://hn.algolia.com/?q=product%20analytics%20self-hosted",
        label:
          'HN search: "product analytics self-hosted" — discussion on querying usage events without a warehouse.',
      },
    ],
  },
  {
    slug: "track-background-job-run-history",
    persona: "P4 backend engineer",
    metaTitle: "Log background job runs and query which one fails most",
    metaDescription:
      "Log each cron or background job run as a row, then ask 'failure rate per job this week' in plain English — nlqdb runs the GROUP BY in Postgres, SQL shown.",
    searchTitle: "How do I log my background jobs and query which one fails most?",
    oneLiner:
      "If your cron and background jobs fail silently and you need to know which one fails most — log every run as a row and ask in English. nlqdb provisions Postgres from your first goal and runs the GROUP BY in SQL, so 'failure rate per job this week' is a real query, not a grep over scheduler logs.",
    painContext:
      "Teams running scheduled work — nightly cron, queue workers, ETL tasks, cleanup scripts — usually find out a job broke only when something downstream is already wrong. The run history lives in scattered scheduler logs, a JSON column, or stdout nobody reads, so the questions that matter — which job fails most, how long each takes, how many ran today — mean grepping log files instead of a GROUP BY. Counting failures by hand doesn't scale; these are queries, and queries want a planner.",
    demoGoal:
      "job runs grouped by job name this week with a failure count and average duration for each",
    demoWhy:
      "The first reliability question after a job breaks — which job fails most and how slow it runs — is one English goal here, not a grep over scheduler logs.",
    howNlqdbAnswers: [
      "Log each run as a typed row — job name, status, duration_ms, started_at — so failures-per-job and average-duration run as SQL GROUP BY.",
      "Ask the reliability question in English via `<nlq-data>`, the `@nlqdb/sdk`, or MCP `nlqdb_query`; every answer returns rows plus the compiled SQL.",
      "Write run records with a `POST /v1/run` parameterised insert from your job's exit hook, then report over the same database.",
      "Plans are content-addressed on `(goal-fingerprint, schema-hash)`, so a repeated weekly reliability rollup hits the cache and returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "nlqdb is not a scheduler or cron runner — it doesn't run your jobs or trigger them on a schedule; it stores and queries the run records you write after each job finishes.",
      "No dead-man's-switch alerting — nlqdb won't notice a job that never ran and page you; heartbeat monitoring is Healthchecks.io or Cronitor's job. nlqdb answers questions over the runs you did record.",
      "The public `<nlq-data>` embed is read-scoped — it renders answers, it isn't a write endpoint. Run records go in through the SDK or `POST /v1/run` from your job, never a write key in client HTML.",
    ],
    faqs: [
      {
        q: "How do I track which background job fails most without a monitoring service?",
        a: "Log one row per run — job name, status, duration, timestamp — with a `POST /v1/run` parameterised insert from your job's exit hook, then ask 'failure rate per job this week' in English. nlqdb compiles the GROUP BY, runs it in Postgres, and shows the SQL. The honest limit: you write the run records; nlqdb stores and queries them, it doesn't run or watch your jobs.",
      },
      {
        q: "Why not just grep my scheduler or cron logs?",
        a: "Because the questions are aggregations — failures per job, p95 duration, runs per day — and grepping flat logs to tally them by hand is fragile and slow as run volume grows. Asking an LLM to count a log hallucinates. nlqdb runs the GROUP BY in Postgres and shows you the SQL it ran, so you can trust the grain.",
      },
      {
        q: "Is this a replacement for a cron-monitoring tool like Healthchecks.io or Cronitor?",
        a: "No — those ping a heartbeat URL and alert you when a job *doesn't* run, with dead-man's-switch logic built for it. nlqdb is the database half: you log each run that did happen and get a SQL query planner over it for 'per job / per week' reliability questions. They compose; nlqdb doesn't watch for missing runs or page you.",
      },
      {
        q: "Can I see the SQL behind a job's failure rate?",
        a: "Always — every answer returns the result rows plus the compiled SQL under a trace toggle, so you can check the grain (per run vs per job) before trusting a failure rate. nlqdb never hides the SQL behind the answer.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/devops/search/?q=cron+monitoring",
        label: "r/devops — recurring 'how do you monitor cron / scheduled jobs' threads.",
      },
      {
        url: "https://hn.algolia.com/?q=cron+monitoring",
        label:
          'HN search: "cron monitoring" — discussion on tracking scheduled-job failures and run history.',
      },
      {
        url: "https://www.reddit.com/r/sysadmin/search/?q=cron+job+failures",
        label: "r/sysadmin — 'cron job failures / run history' recurring discussion hub.",
      },
    ],
  },
  {
    slug: "find-duplicate-rows-in-my-data",
    persona: "P3 analyst",
    metaDescription:
      "Find duplicate rows with GROUP BY ... HAVING COUNT(*) > 1, or just ask 'which emails appear twice?' in plain English — nlqdb runs it and shows the SQL.",
    searchTitle: "How do I find duplicate rows in my data without writing SQL?",
    oneLiner:
      "If you need to find duplicate rows — the same email twice, an import that ran twice, a customer entered three times — ask in plain English instead of hand-writing GROUP BY ... HAVING. nlqdb compiles the dedup query, runs it in Postgres, and shows the SQL, so you see exactly which rows repeat and how many times.",
    painContext:
      "Analysts, ops, and support leads hit duplicate data constantly — a customer signed up twice, an import ran twice, a join fanned out and doubled every row. The canonical fix is `GROUP BY` the suspect columns and `HAVING COUNT(*) > 1`, but if you don't write SQL every day that's exactly the kind of query you re-Google each time, get subtly wrong (counting the wrong grain), or file a data ticket for. The pain isn't that it's hard SQL — it's that it's recurring, fiddly SQL for a yes/no question.",
    demoGoal:
      "customers that appear more than once by email address, showing how many times each one appears",
    demoWhy:
      "The exact query you'd otherwise hand-write — GROUP BY the column, HAVING count greater than one — is one English goal here, with the SQL shown so you can trust the grain.",
    howNlqdbAnswers: [
      "Ask 'which rows are duplicated by email?' in plain English; nlqdb compiles the `GROUP BY ... HAVING COUNT(*) > 1` and runs it in Postgres.",
      "Every answer returns the duplicate rows plus the compiled SQL under a trace toggle — check the grain before trusting a count.",
      "Works no-code over a provisioned demo, or connect a Postgres you already run (BYO connect) to dedupe your real data.",
      "Repeated checks hit the plan cache — content-addressed on `(goal-fingerprint, schema-hash)` — so the same dedup question returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "nlqdb finds and reports duplicates with a read-only SELECT — it doesn't delete or merge them for you. Which row to keep and how to merge stays a deliberate write you run yourself.",
      "The public `<nlq-data>` embed is read-scoped — it surfaces duplicates, it isn't a data-cleaning pipeline. Bulk fixes go through the SDK or `POST /v1/run`, never a write key in client HTML.",
      "No fuzzy / approximate matching out of the box — 'duplicate' means exact equality on the columns you name. Near-duplicates ('Jon' vs 'John', trailing spaces) need a normalising expression you specify in the question.",
    ],
    faqs: [
      {
        q: "How do I find duplicate rows in my data without writing SQL?",
        a: "Ask in plain English — 'which customers appear more than once by email?' nlqdb compiles the canonical `GROUP BY email HAVING COUNT(*) > 1`, runs it in Postgres, and returns the repeated rows plus the SQL it ran. You see which values duplicate and how many times, without hand-writing the query or filing a data ticket. The honest limit: it reports duplicates; it doesn't delete or merge them.",
      },
      {
        q: "What SQL does nlqdb use to find duplicates?",
        a: "The standard pattern: `GROUP BY` the columns you're checking and `HAVING COUNT(*) > 1` to keep only the groups that repeat. nlqdb writes and runs that query for you and shows it under a trace toggle, so you can confirm it grouped by the right columns. If you need the full duplicate rows (not just the duplicated keys), ask for the rows and it wraps that in a window-function or self-join.",
      },
      {
        q: "Can I dedupe a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask the duplicate question in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb reports the duplicates with a read-only query — deleting or merging them is a write you run deliberately.",
      },
      {
        q: "Why not just ask ChatGPT to find the duplicates in my data?",
        a: "A chat model can write you a `GROUP BY ... HAVING` query, but it can't run it against your data — and if you paste rows in and ask it to count, it hallucinates the tally. nlqdb runs the actual SQL in Postgres and returns real rows plus the query it ran, so the duplicate count is computed, not guessed.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/sql+duplicates",
        label:
          "Stack Overflow — the 'sql + duplicates' tag intersection, a perennial 'how do I find duplicate rows' hub.",
      },
      {
        url: "https://www.reddit.com/r/SQL/search/?q=duplicates",
        label: "r/SQL — recurring 'find / remove duplicate rows' threads.",
      },
      {
        // LearnSQL's guide serves humans but 404s crawler UAs (verified
        // 2026-08-04), so it reads as a dead citation to any audit — the
        // dba.SE tag is the SK-SOLVE-003-preferred enduring hub anyway.
        url: "https://dba.stackexchange.com/questions/tagged/duplication",
        label:
          "DBA Stack Exchange — the 'duplication' tag, a perennial 'find / dedupe duplicate rows' hub (GROUP BY ... HAVING is the canonical answer).",
      },
    ],
    related: [
      "find-rows-with-no-match-in-another-table",
      "countif-sumif-conditional-aggregate-in-sql",
      "pivot-rows-into-columns",
    ],
  },
  {
    slug: "find-top-n-rows-per-group",
    persona: "P3 analyst",
    metaTitle: "Get the top N rows per group in SQL — ROW_NUMBER()",
    metaDescription:
      "Top N per group in SQL is ROW_NUMBER() OVER (PARTITION BY ... ORDER BY ...). Ask 'top 3 products per category' in plain English; nlqdb shows the SQL.",
    searchTitle: "How do I get the top N rows per category without window-function SQL?",
    oneLiner:
      "If you need the top N rows in each group — the 3 best-selling products per category, or the latest order per customer — ask in plain English instead of hand-writing a window function. nlqdb compiles the ranked query, runs it in Postgres, and shows the SQL so you trust the partition and tiebreak.",
    painContext:
      "Analysts and PMs hit this constantly — top 3 products per region, the most recent order per customer, the highest-scoring attempt per user. It's the classic 'greatest-n-per-group' problem, and the correct answer is a window function (`ROW_NUMBER() OVER (PARTITION BY ...)`) or a lateral join — exactly the SQL that trips people up, gets re-Googled every time, or turns into a data ticket. A plain `GROUP BY` gives you the max value but loses the rest of the row; the pain is getting the whole top-N rows, per group, right.",
    demoGoal: "the top 3 best-selling products in each category, by total revenue",
    demoWhy:
      "The exact query you'd otherwise reach for a window function or lateral join — ranked within each group — is one English goal here, with the SQL shown so you can check the partition and the tiebreak.",
    howNlqdbAnswers: [
      "Ask 'top 3 products per category by revenue'; nlqdb compiles the `ROW_NUMBER() OVER (PARTITION BY ... ORDER BY ...)` and runs it in Postgres.",
      "Every answer returns the ranked rows plus the compiled SQL under a trace toggle — confirm the partition and tiebreak before trusting it.",
      "Works no-code over a provisioned demo, or connect a Postgres you already run (BYO connect) to rank your real data.",
      "Repeated rankings hit the plan cache — content-addressed on `(goal-fingerprint, schema-hash)` — so the same top-N question returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "nlqdb answers the top-N question with a read-only SELECT — it's not a BI tool that maintains a live 'top sellers' dashboard or alerts you when the ranking shifts. That's a scheduled job's work.",
      "The public `<nlq-data>` embed is read-scoped — it ranks and surfaces rows, it doesn't write. No write key belongs in client HTML; bulk changes go through the SDK or `POST /v1/run`.",
      "Ranking is exact SQL ordering on the columns you name — ties break by those columns (or `RANK()` / `DENSE_RANK()` if you ask). There's no fuzzy or learned relevance ranking.",
    ],
    faqs: [
      {
        q: "How do I get the top N rows per group without writing window-function SQL?",
        a: "Ask in plain English — 'top 3 products per category by revenue.' nlqdb compiles the canonical `ROW_NUMBER() OVER (PARTITION BY category ORDER BY revenue DESC)` filtered to rank ≤ 3, runs it in Postgres, and returns the ranked rows plus the SQL it ran. You get the per-group top-N without hand-writing a window function or a correlated subquery. The honest limit: it's a one-off ranked answer, not a saved dashboard.",
      },
      {
        q: "What SQL does nlqdb use to rank rows within each group?",
        a: "The modern pattern: a window function — `ROW_NUMBER() OVER (PARTITION BY <group> ORDER BY <metric> DESC)` in a subquery, then keep rows where the rank is ≤ N. nlqdb writes and runs that for you and shows it under a trace toggle, so you can confirm it partitioned by the right column. Ask for ties-included ranking and it switches `ROW_NUMBER` to `RANK` or `DENSE_RANK`.",
      },
      {
        q: "Can I rank rows in a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask the top-N question in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb returns the ranking with a read-only query — it doesn't persist a materialized leaderboard for you.",
      },
      {
        q: "Why not just ask ChatGPT for the top N per group?",
        a: "A chat model can write you a window-function query, but it can't run it against your data — and if you paste rows in and ask it to rank, it miscounts or invents rows. nlqdb runs the actual SQL in Postgres and returns the real ranked rows plus the query it ran, so the top-N is computed, not guessed.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/greatest-n-per-group",
        label:
          "Stack Overflow — the canonical `greatest-n-per-group` tag, the perennial 'top N rows per group' hub.",
      },
      {
        url: "https://en.wikibooks.org/wiki/Structured_Query_Language/Retrieve_Top_N_Rows_per_Group",
        label:
          "Wikibooks SQL — evergreen 'Retrieve Top N Rows per Group' chapter (window-function + join methods).",
      },
      {
        url: "https://blogs.oracle.com/sql/how-to-select-the-top-n-rows-per-group-with-sql-in-oracle-database",
        label:
          "Oracle SQL blog — 'How to select the top-N rows per group with SQL' (window functions as the method of choice).",
      },
    ],
    related: [
      "running-total-cumulative-sum-in-sql",
      "calculate-percentage-of-total-in-sql",
      "count-consecutive-days-streak-in-sql",
    ],
  },
  {
    slug: "pivot-rows-into-columns",
    persona: "P3 analyst",
    metaTitle: "Pivot rows into columns in SQL — no crosstab query",
    metaDescription:
      "Pivot rows into columns in SQL without hand-writing a crosstab — nlqdb compiles the conditional aggregation, runs it, shows the SQL. Ask in plain English.",
    searchTitle: "How do I pivot rows into columns in SQL without writing a crosstab query?",
    oneLiner:
      "If you need a pivot table — rows turned into columns, like revenue per product with one column per month — ask in plain English instead of hand-writing a crosstab. nlqdb compiles the conditional aggregation, runs it in Postgres, and shows the SQL so you can verify the buckets.",
    painContext:
      "PMs, ops, and analysts hit this every reporting cycle — revenue per product with months across the top, signups per plan by week, counts per status as columns. It's the pivot / crosstab problem, and the SQL is fiddly: Postgres has no `PIVOT` keyword, so the answer is conditional aggregation (`SUM(...) FILTER (WHERE ...)` or `SUM(CASE WHEN ... THEN ...)`) — one expression per output column — or the `crosstab()` function from the `tablefunc` extension. Either way it gets re-Googled every time or filed as a data ticket, and a plain `GROUP BY` gives you tall rows, not the wide table the spreadsheet wants.",
    demoGoal: "total revenue per product with one column for each month this year",
    demoWhy:
      "The exact wide report you'd otherwise hand-write with one CASE expression per month is one English goal here, with the SQL shown so you can check each bucket.",
    howNlqdbAnswers: [
      "Ask 'revenue per product, one column per month'; nlqdb compiles the conditional aggregation (`SUM(...) FILTER (WHERE month = ...)`) and runs it in Postgres.",
      "Every answer returns the pivoted table plus the compiled SQL under a trace toggle — confirm each column's bucket before trusting it.",
      "Works no-code over a provisioned demo, or connect a Postgres you already run (BYO connect) to pivot your real data.",
      "Repeated pivots hit the plan cache — content-addressed on `(goal-fingerprint, schema-hash)` — so the same wide report returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "The pivot columns must be ones you can name — 'months this year', 'these three statuses'. A fully dynamic crosstab over a category set unknown until query time needs that list resolved first; nlqdb doesn't generate columns from values it hasn't seen.",
      "nlqdb returns the pivoted table with a read-only SELECT — it's not a BI tool maintaining a live crosstab dashboard or refreshing the wide report on a schedule. That's a scheduled job's work.",
      "The public `<nlq-data>` embed is read-scoped — it reshapes and surfaces rows, it doesn't write. No write key belongs in client HTML; loading the data goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I pivot rows into columns without writing a crosstab query?",
        a: "Ask in plain English — 'revenue per product, one column per month.' nlqdb compiles the conditional aggregation (one `SUM(...) FILTER (WHERE ...)` per output column), runs it in Postgres, and returns the wide table plus the SQL it ran. You get the pivot without hand-writing a CASE expression per column or wiring the `tablefunc` extension. The honest limit: the columns must be ones you can name.",
      },
      {
        q: "Does nlqdb use SQL Server's PIVOT keyword or Postgres crosstab?",
        a: "Neither by default — nlqdb is Postgres-first, and the portable pivot pattern there is conditional aggregation: `SUM(amount) FILTER (WHERE month = 'Jan')` as one column, repeated per bucket. That needs no `PIVOT` keyword (Postgres has none) and no `tablefunc` extension. The compiled SQL shows under the trace toggle so you can confirm each column maps to the bucket you meant.",
      },
      {
        q: "Can I pivot a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the wide report in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb returns the pivot with a read-only query — it doesn't persist a materialized crosstab for you.",
      },
      {
        q: "Why not just pivot in Excel or a spreadsheet?",
        a: "A spreadsheet pivot table works once you've exported the rows — but it's a manual copy each refresh, capped by row count, and detached from the live data. Asking nlqdb runs the aggregation in the database against current rows and shows the SQL, so the wide report is reproducible and auditable rather than a stale paste. Export the result to a sheet afterward if you like.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/pivot",
        label:
          "Stack Overflow — the `pivot` tag, the perennial 'turn rows into columns' hub across SQL dialects.",
      },
      {
        // Replaced wiki.postgresql.org/wiki/Pivot_Tables — that wiki page
        // was deleted (404 for every UA, verified 2026-08-04).
        url: "https://modern-sql.com/use-case/pivot",
        label:
          "modern SQL — the evergreen 'Pivot — rows to columns' use-case page (conditional aggregation + `FILTER`, the method nlqdb compiles).",
      },
      {
        url: "https://www.postgresql.org/docs/current/tablefunc.html",
        label:
          "PostgreSQL docs — the `tablefunc` extension `crosstab()` reference, the canonical Postgres pivot primitive.",
      },
    ],
    related: [
      "combine-multiple-rows-into-one-value-in-sql",
      "find-duplicate-rows-in-my-data",
      "countif-sumif-conditional-aggregate-in-sql",
    ],
  },
  {
    slug: "countif-sumif-conditional-aggregate-in-sql",
    persona: "P3 analyst",
    // Hand-written SERP meta (GSC 28d: the page ranks pos ~5.7 — page 1 — for
    // "postgres countif" with 7 impr / 0 clicks; a click winnable now, not
    // position-gated). The auto-title clamped to "How do I do a COUNTIF or
    // SUMIF (conditional count or sum)…" — 13 chars spent on "How do I do a",
    // keyword buried, "SQL"/"Postgres" clamped off entirely; the auto
    // description clamped mid-sentence at "…ask in plain English…" before the
    // value prop. Both hand-writes front-load the searched function names +
    // both keywords (SQL, Postgres) and land the FILTER-form payoff — see
    // lib/meta.ts.
    metaTitle: "COUNTIF & SUMIF in SQL — conditional count/sum (Postgres)",
    metaDescription:
      "SQL has no COUNTIF: use COUNT(*) FILTER (WHERE ...) or SUM(CASE WHEN ... THEN 1 ELSE 0 END). COUNT(x = 'paid') over-counts. See the SQL.",
    searchTitle: "How do I do a COUNTIF or SUMIF (conditional count or sum) in SQL?",
    oneLiner:
      "SQL has no COUNTIF: use `COUNT(*) FILTER (WHERE status = 'paid')` in Postgres, or `SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END)` anywhere; SUMIF puts the amount in place of 1. `COUNT(status = 'paid')` counts every row whose status isn't NULL, so it over-counts. nlqdb compiles it from a plain-English question and shows the SQL.",
    painContext:
      "Analysts and PMs live in this translation — the spreadsheet has `COUNTIF` and `SUMIF`, SQL has no keyword for either, and each workaround has a trap. `COUNT(status = 'paid')` counts every row, not the paid ones, because `COUNT` counts non-null values and the comparison is non-null (true or false) on every row. `SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END)` works but is verbose and easy to fat-finger across five metrics. `COUNT(*) FILTER (WHERE status = 'paid')` is the clean modern form but keeps getting forgotten — so it's re-Googled every reporting cycle, and the `COUNT` trap over-counts silently without ever erroring.",
    demoGoal: "count of paid orders and total revenue from paid orders",
    demoWhy:
      "The COUNTIF and SUMIF you'd otherwise translate into a CASE expression or a filtered aggregate is one English goal here, with the SQL shown so you can check the exact condition.",
    howNlqdbAnswers: [
      "Ask 'how many paid orders'; nlqdb compiles a conditional aggregate (`COUNT(*) FILTER (WHERE status = 'paid')`) and runs it in Postgres.",
      "Every answer returns the conditional count or sum plus the compiled SQL under a trace toggle — verify the exact `WHERE` condition.",
      "Combine several COUNTIFs in one pass — paid, refunded, pending as separate columns — without scanning the table once per metric.",
      "Works no-code over a provisioned demo, or connect a Postgres you already run (BYO connect) to count over your real rows.",
    ],
    whatItDoesnt: [
      "The condition must be one you can name — 'paid', 'from the pro plan', 'in the last 30 days'. nlqdb filters on columns and values that exist; it won't infer a business rule you haven't stated.",
      "nlqdb returns the conditional totals with a read-only SELECT — it's not a BI tool refreshing a live COUNTIF tile on a schedule. That's a scheduled job's work.",
      "The public `<nlq-data>` embed is read-scoped — it counts and sums existing rows, it doesn't write. No write key belongs in client HTML; loading data goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I do a COUNTIF or SUMIF in SQL?",
        a: "Ask in plain English — 'how many paid orders, and total revenue from them.' nlqdb compiles the conditional aggregate (`COUNT(*) FILTER (WHERE status = 'paid')`, `SUM(amount) FILTER (WHERE status = 'paid')`), runs it in Postgres, and returns the numbers plus the SQL it ran. You get the COUNTIF/SUMIF without hand-writing a CASE expression per metric. The honest limit: you have to name the condition.",
      },
      {
        q: "Why does COUNT(status = 'paid') count everything instead of just the paid rows?",
        a: "Because `COUNT(x)` counts non-null values, not true results — `status = 'paid'` is non-null (either true or false) on every row, so it counts them all. The fixes are `COUNT(*) FILTER (WHERE status = 'paid')` or `SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END)`. nlqdb compiles the FILTER form and shows the SQL, so this over-counting trap can't slip through silently.",
      },
      {
        q: "What's the difference between `COUNT(*) FILTER (WHERE ...)` and `SUM(CASE WHEN ...)`?",
        a: "They compute the same conditional count. `COUNT(*) FILTER (WHERE cond)` is the SQL-standard, readable form (Postgres, SQLite 3.30+); `SUM(CASE WHEN cond THEN 1 ELSE 0 END)` is the portable fallback for engines without FILTER, like MySQL. nlqdb runs on Postgres and compiles the FILTER form, then shows the SQL — paste it, or swap in the CASE version for another engine.",
      },
      {
        q: "Can I get several conditional counts — paid, refunded, pending — in one query?",
        a: "Yes. Ask for 'counts of paid, refunded, and pending orders' and nlqdb writes one query with a filtered aggregate per bucket — `COUNT(*) FILTER (WHERE status = 'paid')` as one column, repeated per status — so the table is scanned once, not once per metric. It's the same conditional-aggregation pattern a pivot uses; the SQL shows under the trace toggle.",
      },
      {
        q: "Can I do a conditional sum (SUMIF) on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (see /solve/query-existing-postgres-in-natural-language) and ask for the conditional total in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb returns the SUMIF with a read-only query — it doesn't persist a materialized conditional column for you.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/aggregate-functions",
        label:
          "Stack Overflow — the `aggregate-functions` tag, the perennial 'COUNTIF / conditional count in SQL' hub across dialects.",
      },
      {
        url: "https://www.postgresql.org/docs/current/sql-expressions.html",
        label:
          "PostgreSQL docs — aggregate expressions, including the `FILTER (WHERE ...)` clause nlqdb compiles for a conditional count or sum.",
      },
      {
        url: "https://dba.stackexchange.com/questions/tagged/aggregate",
        label:
          "DBA Stack Exchange — the 'aggregate' tag, a perennial 'sum/count only the rows that match' hub.",
      },
    ],
    related: [
      "pivot-rows-into-columns",
      "calculate-percentage-of-total-in-sql",
      "find-duplicate-rows-in-my-data",
      "group-numbers-into-ranges-in-sql",
    ],
  },
  {
    slug: "running-total-cumulative-sum-in-sql",
    persona: "P3 analyst",
    metaDescription:
      "A running total (cumulative sum) in SQL is SUM(...) OVER (ORDER BY day). Ask for it in plain English; nlqdb runs it in Postgres and shows the SQL.",
    searchTitle: "How do I calculate a running total or cumulative sum in SQL?",
    oneLiner:
      "If you need a running total — a cumulative sum that grows row by row, like revenue-to-date by day — ask in plain English instead of hand-writing a window function. nlqdb compiles the `SUM(...) OVER (ORDER BY ...)`, runs it in Postgres, and shows the SQL so you can verify the ordering and frame.",
    painContext:
      "Analysts, PMs, and ops leads hit this every reporting cycle — cumulative revenue to date, a running headcount, running balance on an account, a 7-day moving sum. It's the running-total problem, and the SQL trips people up: a plain `SUM() ... GROUP BY` collapses your rows into one number per bucket, but a running total has to keep every row and accumulate down an explicit order — that's a window function, `SUM(amount) OVER (ORDER BY day ROWS UNBOUNDED PRECEDING)`, with `PARTITION BY` to restart the total per group and a frame clause for moving windows. It gets re-Googled every time, and the ORDER BY / frame details are exactly where the result silently goes wrong.",
    demoGoal: "running total of revenue by day so far this year",
    demoWhy:
      "The cumulative curve you'd otherwise hand-write with a window function and a careful ORDER BY is one English goal here, with the SQL shown so you can check the order and frame.",
    howNlqdbAnswers: [
      "Ask 'running total of revenue by day'; nlqdb compiles the window function (`SUM(...) OVER (ORDER BY day)`) and runs it in Postgres.",
      "Every answer returns the accumulating rows plus the compiled SQL under a trace toggle — verify the ORDER BY and frame.",
      "Works no-code over a provisioned demo, or connect a Postgres you already run (BYO connect) to accumulate your real data.",
      "Repeated running totals hit the plan cache — content-addressed on `(goal-fingerprint, schema-hash)` — so the same curve returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "The ordering must be one you can name — 'by day', 'by order date'. A running total needs an explicit, unambiguous sort; over rows with no meaningful order, or ties you haven't broken, the cumulative sequence isn't well-defined and nlqdb won't invent one.",
      "nlqdb returns the accumulating rows with a read-only SELECT — it's not a BI tool maintaining a live running-total chart or refreshing the cumulative curve on a schedule. That's a scheduled job's work.",
      "The public `<nlq-data>` embed is read-scoped — it accumulates and surfaces existing rows, it doesn't write. No write key belongs in client HTML; loading the data goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I calculate a running total or cumulative sum in SQL?",
        a: "Ask in plain English — 'running total of revenue by day.' nlqdb compiles the window function (`SUM(amount) OVER (ORDER BY day)`), runs it in Postgres, and returns the accumulating rows plus the SQL it ran. You get the cumulative curve without hand-writing the `OVER (ORDER BY ...)` clause or debugging the frame. The honest limit: you have to name the order it accumulates in.",
      },
      {
        q: "What's the difference between SUM with GROUP BY and a running total?",
        a: "A plain `SUM() ... GROUP BY` collapses each group to one total row — you lose the per-row detail. A running total keeps every row and shows the sum accumulated up to that row, using a window function: `SUM(amount) OVER (ORDER BY day)`. nlqdb picks the window form when you ask for a 'running' or 'cumulative' total, and shows the compiled SQL so you can confirm which one you got.",
      },
      {
        q: "Can I compute a running total on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the cumulative curve in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb returns the running total with a read-only query — it doesn't persist a materialized cumulative column for you.",
      },
      {
        q: "Can nlqdb do a moving average or 7-day rolling sum too?",
        a: "Yes — those are the same window-function family with a frame clause: `SUM(...) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)` for a 7-day rolling sum. Ask for a 'moving' or 'rolling' total and nlqdb compiles the frame, then shows the SQL so you can confirm the window width. The honest limit: name the window size and the order it slides over.",
      },
      {
        q: "What does a running total (cumulative sum) actually mean?",
        a: "A running total is a column summed in order, so each row shows the total of everything up to and including it — day 1 alone, then day 1 + 2, then day 1 + 2 + 3, and so on. 'Cumulative sum' and 'running total' name the same thing. It differs from a grand total (one final number) because it keeps every row and grows down the sequence you name.",
      },
      {
        q: "Does the running-total query work in Snowflake, BigQuery, or MySQL?",
        a: "The pattern is ANSI-standard: `SUM(amount) OVER (ORDER BY day)` runs unchanged on Postgres, Snowflake, BigQuery, and MySQL 8+. Older MySQL (< 8.0) has no window functions, so it needs a self-join or session variable instead. nlqdb runs your ask on Postgres today and shows the compiled SQL — the running total it writes is the same clause you'd paste into any modern warehouse.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/window-functions",
        label:
          "Stack Overflow — the `window-functions` tag, the perennial 'running total / cumulative sum' hub across SQL dialects.",
      },
      {
        url: "https://www.postgresql.org/docs/current/tutorial-window.html",
        label:
          "PostgreSQL docs — the canonical window-function tutorial (`SUM(...) OVER (ORDER BY ...)`, frames, `PARTITION BY`).",
      },
      {
        // LearnSQL's explainer serves humans but 404s crawler UAs (verified
        // 2026-08-04), so it reads as a dead citation to any audit — the
        // dba.SE tag is the SK-SOLVE-003-preferred enduring hub anyway.
        url: "https://dba.stackexchange.com/questions/tagged/running-totals",
        label:
          "DBA Stack Exchange — the 'running-totals' tag, a perennial 'cumulative sum in SQL' hub.",
      },
    ],
    related: [
      "count-rows-per-day-including-missing-dates",
      "month-over-month-growth-in-sql",
      "calculate-percentage-of-total-in-sql",
      "moving-average-rolling-average-in-sql",
    ],
  },
  {
    slug: "moving-average-rolling-average-in-sql",
    metaTitle: "Calculate a moving (rolling) average in SQL",
    metaDescription:
      "Ask for a moving average in plain English and nlqdb compiles the windowed AVG frame (ROWS BETWEEN N PRECEDING AND CURRENT ROW), runs it, shows the SQL.",
    persona: "P3 analyst",
    searchTitle: "How do I calculate a moving average (rolling average) in SQL?",
    oneLiner:
      "If you need a moving average (a rolling mean over recent rows, like a 7-day average of daily active users), ask in plain English instead of hand-writing the frame clause. nlqdb compiles the `AVG(...) OVER (ORDER BY ... ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)`, runs it in Postgres, and shows the SQL to verify the window and order.",
    painContext:
      "Analysts and ops leads reach for a moving average whenever a raw daily series is too noisy to read — a 7-day average of signups, a rolling 30-day revenue mean, a smoothed active-user curve. The SQL is a window function with a frame clause, `AVG(metric) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)`, and the details are where it silently goes wrong: `ROWS` counts physical rows while `RANGE` counts values, a gap in the dates shifts the window, and the number in `N PRECEDING` is off-by-one against the window length you meant. It gets re-Googled every reporting cycle.",
    demoGoal: "7-day moving average of daily active users",
    demoWhy:
      "The smoothed 7-day curve you'd otherwise hand-write with a windowed AVG and a careful frame is one English goal here, with the SQL shown so you can check the window width and the order it slides over.",
    howNlqdbAnswers: [
      "Ask '7-day moving average of daily active users'; nlqdb compiles the windowed `AVG(...) OVER (ORDER BY day ROWS ...)` and runs it in Postgres.",
      "Every answer returns the smoothed rows plus the compiled SQL under a trace toggle — check the frame width and the slide order.",
      "Works no-code over a provisioned demo, or connect a Postgres you already run (BYO connect) to smooth your real time series.",
      "Change the window in English — 'rolling 30-day average', 'moving average of the last 4 weeks' — and nlqdb recompiles the frame.",
    ],
    whatItDoesnt: [
      "The order must be one you can name — 'by day', 'by week'. A moving average needs an explicit, unambiguous sort; over rows with no meaningful order the sliding window isn't well-defined and nlqdb won't invent one.",
      "nlqdb returns the smoothed rows with a read-only SELECT — it's not a BI tool maintaining a live rolling-average chart or refreshing the curve on a schedule. That's a scheduled job's work.",
      "The public `<nlq-data>` embed is read-scoped — it smooths and surfaces existing rows, it doesn't write. No write key belongs in client HTML; loading the data goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I calculate a moving average (rolling average) in SQL?",
        a: "Ask in plain English — '7-day moving average of daily signups.' nlqdb compiles the window function with a frame, `AVG(signups) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)`, runs it in Postgres, and returns the smoothed rows plus the SQL it ran. You get the rolling curve without hand-writing the frame clause. The honest limit: you name the window size and the order it slides over.",
      },
      {
        q: "What's the difference between a moving average and a running total?",
        a: "A running total accumulates every row from the start, so the sum only grows. A moving average averages a fixed window of recent rows and slides it forward, so old rows drop out — `AVG(...) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)`. nlqdb picks the frame from whether you ask for a 'moving' or 'rolling' average or a 'running' or 'cumulative' total, and shows the compiled SQL either way.",
      },
      {
        q: "How do I change the window size — a 30-day or 4-week moving average?",
        a: "Name the window in your ask: 'rolling 30-day average' compiles `ROWS BETWEEN 29 PRECEDING AND CURRENT ROW`; a '4-week moving average' over weekly rows compiles `ROWS BETWEEN 3 PRECEDING AND CURRENT ROW`. The frame counts rows, so the count is one less than the window length — a 7-day window is 6 preceding plus the current row. nlqdb recompiles the frame when you restate the window and shows the SQL.",
      },
      {
        q: "Should I use ROWS or RANGE, and what about gaps in the dates?",
        a: "`ROWS` counts physical rows; `RANGE` counts by the ordering value. On a dense daily series they agree, but if some days have no row, `ROWS BETWEEN 6 PRECEDING` spans seven rows that skip the gaps — not seven calendar days. Fill the gaps first so every day is a row (see counting rows per day, including missing dates), then the row-based window is a true 7-day average.",
      },
      {
        q: "Does the moving-average query work in Snowflake, BigQuery, or MySQL?",
        a: "The pattern is ANSI-standard: `AVG(x) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)` runs unchanged on Postgres, Snowflake, BigQuery, and MySQL 8+. Older MySQL (< 8.0) has no window functions, so a moving average needs a self-join or correlated subquery instead. nlqdb runs your ask on Postgres today and shows the compiled SQL — the same frame clause you'd paste into any modern warehouse.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/window-functions",
        label:
          "Stack Overflow — the `window-functions` tag, the perennial 'moving average / rolling average' hub across SQL dialects.",
      },
      {
        url: "https://www.postgresql.org/docs/current/tutorial-window.html",
        label:
          "PostgreSQL docs — the canonical window-function tutorial (frames, `ROWS BETWEEN … PRECEDING AND CURRENT ROW`, `AVG(...) OVER (...)`).",
      },
      {
        url: "https://dba.stackexchange.com/questions/tagged/window-functions",
        label:
          "DBA Stack Exchange — the `window-functions` tag, a perennial 'rolling average in SQL' hub.",
      },
    ],
    related: [
      "running-total-cumulative-sum-in-sql",
      "count-rows-per-day-including-missing-dates",
      "month-over-month-growth-in-sql",
    ],
  },
  {
    slug: "month-over-month-growth-in-sql",
    persona: "P3 analyst",
    metaTitle: "Calculate month-over-month growth in SQL with LAG()",
    metaDescription:
      "Month-over-month growth in SQL uses LAG(...) OVER (ORDER BY month) plus a divide-by-zero guard. Ask in plain English; nlqdb runs it and shows the SQL.",
    searchTitle: "How do I calculate month-over-month growth or period-over-period change in SQL?",
    oneLiner:
      "If you need month-over-month growth — this period's value versus the previous one, as a percentage — ask in plain English instead of hand-writing a LAG window function. nlqdb compiles the `LAG(...) OVER (ORDER BY ...)` and the growth formula, runs it in Postgres, and shows the SQL so you can verify the order and the divide-by-zero guard.",
    painContext:
      "Analysts, PMs, and finance leads report this every cycle — MoM revenue growth, week-over-week signups, quarter-over-quarter churn, year-over-year change. It's the period-over-period problem, and the SQL is easy to get subtly wrong: you need `LAG(value) OVER (ORDER BY period)` to reach the previous row, then `(current - previous) / previous` for the percentage — with a `NULLIF` guard so the first period (no prior row) and any zero-baseline row don't divide by zero. It gets re-Googled every reporting cycle, and the ORDER BY plus the zero-guard are exactly where the number silently comes out wrong.",
    demoGoal: "month-over-month revenue growth as a percentage this year",
    demoWhy:
      "The growth-versus-last-period column you'd otherwise hand-write with a LAG window function and a careful divide-by-zero guard is one English goal here, with the SQL shown so you can check the order and the baseline.",
    howNlqdbAnswers: [
      "Ask 'month-over-month revenue growth'; nlqdb compiles the `LAG(...) OVER (ORDER BY month)` window function and the growth formula, then runs it in Postgres.",
      "Every answer returns the per-period rows plus the compiled SQL under a trace toggle — verify the ORDER BY and the zero-baseline guard.",
      "Works no-code over a provisioned demo, or connect a Postgres you already run (BYO connect) to compare your real periods.",
      "Repeated growth reports hit the plan cache — content-addressed on `(goal-fingerprint, schema-hash)` — so the same comparison returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "The period ordering must be one you can name — 'by month', 'by week'. Period-over-period needs an explicit, gap-free sort; if a period has no rows, LAG reaches the previous present row, not a zero — nlqdb won't invent the missing period for you.",
      "nlqdb returns the growth rows with a read-only SELECT — it's not a BI tool maintaining a live MoM chart or refreshing the comparison on a schedule. That's a scheduled job's work.",
      "The public `<nlq-data>` embed is read-scoped — it computes and surfaces the change over existing rows, it doesn't write. No write key belongs in client HTML; loading the data goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I calculate month-over-month growth in SQL?",
        a: "Ask in plain English — 'month-over-month revenue growth as a percentage.' nlqdb compiles the window function (`LAG(value) OVER (ORDER BY month)` to reach last month, then `(current - previous) / previous`), runs it in Postgres, and returns the per-period rows plus the SQL it ran. You get the growth column without hand-writing LAG or the zero-baseline guard. The honest limit: you have to name the period order it compares along.",
      },
      {
        q: "What's the difference between LAG and a self-join for period-over-period change?",
        a: "Both reach the previous period's value, but `LAG(value) OVER (ORDER BY period)` is one pass over ordered rows — no join, no off-by-one on the period key. A self-join on `period = period - 1` breaks on gaps and calendar boundaries (December to January). nlqdb picks the window form and shows the compiled SQL so you can confirm the order it walked.",
      },
      {
        q: "Can I compute year-over-year or week-over-week change too?",
        a: "Yes — they're the same window family with a different order and offset: `LAG(value, 12) OVER (ORDER BY month)` reaches the same month last year, `LAG(value) OVER (ORDER BY week)` the prior week. Ask for 'year-over-year' or 'week-over-week' and nlqdb compiles the offset, then shows the SQL so you can confirm the period and the step. The honest limit: name the period and how far back to look.",
      },
      {
        q: "Can I run period-over-period growth on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the growth report in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb returns the comparison with a read-only query — it doesn't persist a materialized growth column for you.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/window-functions",
        label:
          "Stack Overflow — the `window-functions` tag, the perennial hub for `LAG`-based period-over-period and growth-rate questions across SQL dialects.",
      },
      {
        url: "https://www.postgresql.org/docs/current/functions-window.html",
        label:
          "PostgreSQL docs — the built-in window-function reference (`lag()`, `lead()`, offset + default), the canonical source for the previous-row primitive.",
      },
      {
        url: "https://www.citusdata.com/blog/2016/09/12/fun-with-sql-computing-run-rate-and-growth-with-ctes-and-window-functions/",
        label:
          "Citus Data — evergreen 'Computing run rate and month-over-month growth in Postgres' walkthrough (CTEs + window functions).",
      },
    ],
    related: [
      "running-total-cumulative-sum-in-sql",
      "calculate-percentage-of-total-in-sql",
      "count-rows-per-day-including-missing-dates",
      "moving-average-rolling-average-in-sql",
    ],
  },
  {
    slug: "calculate-median-or-percentile-in-sql",
    persona: "P3 analyst",
    metaDescription:
      "Postgres has no MEDIAN(): use PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x), or 0.9 for p90. Ask in plain English; nlqdb runs it and shows the SQL.",
    searchTitle: "How do I calculate a median or percentile in SQL?",
    oneLiner:
      "If you need a median or a percentile — the middle value, or the p90 of response times — ask in plain English instead of remembering Postgres has no `MEDIAN` function. nlqdb compiles the ordered-set aggregate `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY value)`, runs it in Postgres, and shows the SQL so you can check the order.",
    painContext:
      "Analysts, PMs, and ops leads reach for the median when the mean lies — one whale order or a stalled request drags the average away from the typical row, so you want the middle value or a p90/p95 tail instead. But Postgres has no `MEDIAN()` function the way it has `AVG()`, and this is the trap: median is an ordered-set aggregate, `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY value)`, with a `WITHIN GROUP (ORDER BY ...)` clause that looks nothing like a normal aggregate. It gets re-Googled every time, and the `PERCENTILE_CONT` (interpolate between the two middle rows) vs. `PERCENTILE_DISC` (return an actual row from the set) choice is exactly where two people get two different 'medians' from the same data.",
    demoGoal: "the median and 90th-percentile revenue per order",
    demoWhy:
      "The middle-value-and-tail summary you'd otherwise hand-write with an ordered-set aggregate and the right `WITHIN GROUP` clause is one English goal here, with the SQL shown so you can check the order and whether it interpolated.",
    howNlqdbAnswers: [
      "Ask 'median revenue per order'; nlqdb compiles the ordered-set aggregate (`PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY revenue)`) and runs it in Postgres.",
      "Every answer returns the value plus the compiled SQL under a trace toggle — verify the order and whether it used `PERCENTILE_CONT` or `PERCENTILE_DISC`.",
      "Works no-code over a provisioned demo, or connect a Postgres you already run (BYO connect) to summarise your real rows.",
      "Repeated percentile summaries hit the plan cache — content-addressed on `(goal-fingerprint, schema-hash)` — so the same statistic returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "The median needs a column it can order — a number, date, or duration. Over values with no meaningful sort, or a mix nlqdb can't rank, the 'middle' isn't defined and it won't invent one.",
      "Continuous vs. discrete is a real choice: `PERCENTILE_CONT` interpolates between the two middle rows (median of [1, 2] is 1.5), `PERCENTILE_DISC` returns an actual value from the set (1). nlqdb picks one and shows it in the SQL — it doesn't guess which you meant when you don't say.",
      "nlqdb returns the percentile with a read-only SELECT — it's not a BI tool maintaining a live p95-latency chart or refreshing the summary on a schedule. That's a scheduled job's work.",
      "The public `<nlq-data>` embed is read-scoped — it summarises existing rows, it doesn't write. No write key belongs in client HTML; loading the data goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I calculate a median in SQL?",
        a: "Ask in plain English — 'median revenue per order.' Postgres has no `MEDIAN()` function, so nlqdb compiles the ordered-set aggregate `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY revenue)`, runs it, and returns the value plus the SQL it ran. You get the middle value without remembering the `WITHIN GROUP` syntax. The honest limit: you have to name a column it can order by.",
      },
      {
        q: "What's the difference between PERCENTILE_CONT and PERCENTILE_DISC?",
        a: "`PERCENTILE_CONT` interpolates between the two middle rows — the continuous median of [1, 2] is 1.5. `PERCENTILE_DISC` returns an actual value present in the data — the discrete median of [1, 2] is 1. They diverge on even-sized sets and on categorical-but-ordered data. nlqdb shows which one the compiled SQL used so you can confirm you got the one you meant.",
      },
      {
        q: "Can I get a p90, p95, or p99 percentile too?",
        a: "Yes — they're the same ordered-set aggregate with a different fraction: `PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY latency)` for p90, `0.95` for p95. Ask for 'the 95th percentile of response time' and nlqdb compiles the fraction, then shows the SQL. The honest limit: name the column and the percentile you want.",
      },
      {
        q: "Can I compute a median or percentile on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the summary in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb returns the percentile with a read-only query — it doesn't persist a materialized summary for you.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/median",
        label:
          "Stack Overflow — the `median` tag, the perennial 'how do I get a median in SQL' hub across dialects (Postgres has no `MEDIAN`).",
      },
      {
        url: "https://www.postgresql.org/docs/current/functions-aggregate.html",
        label:
          "PostgreSQL docs — the aggregate-function reference, canonical source for the `percentile_cont` / `percentile_disc` ordered-set aggregates and the `WITHIN GROUP` clause.",
      },
      {
        url: "https://leafo.net/guides/postgresql-calculating-percentile.html",
        label:
          "leafo.net — evergreen 'Calculating Percentile (and Median) in PostgreSQL' walkthrough (`PERCENTILE_CONT` vs `PERCENTILE_DISC`).",
      },
    ],
    related: [
      "calculate-percentage-of-total-in-sql",
      "group-numbers-into-ranges-in-sql",
      "countif-sumif-conditional-aggregate-in-sql",
    ],
  },
  {
    slug: "calculate-percentage-of-total-in-sql",
    persona: "P3 analyst",
    metaTitle: "Calculate each row's percentage of total in SQL — nlqdb",
    metaDescription:
      "Each row's percent of total in SQL is 100.0 * x / SUM(x) OVER (), no self-join. Ask in plain English; nlqdb runs it in Postgres and shows the SQL.",
    searchTitle: "How do I calculate each row's percentage of the total in SQL?",
    oneLiner:
      "If you want each row as a share of the whole — a product's revenue as a percent of all revenue — ask in plain English instead of self-joining to a total. nlqdb compiles the window aggregate `100.0 * revenue / SUM(revenue) OVER ()`, runs it in Postgres, and shows the SQL so you can check the denominator.",
    painContext:
      "Analysts and PMs reach for 'percent of total' constantly — share of revenue per product, share of signups per channel, share of tickets per status — and it's the query people get subtly wrong. The naive path is a second query or a self-join just to get the grand total, then dividing. The clean path is a window aggregate, `SUM(x) OVER ()`, that broadcasts the total onto every row without collapsing them — but two traps bite: integer division silently floors the share to 0 (`revenue / SUM(...)` with integer columns), so you need `100.0 *` or a cast, and 'percent of total' vs. 'percent of my group' is the empty `OVER ()` vs. `OVER (PARTITION BY region)` choice that quietly changes the denominator.",
    demoGoal: "each product's revenue as a percentage of total revenue",
    demoWhy:
      "The share-of-whole breakdown you'd otherwise get with a self-join to the grand total is one English goal here, with the SQL shown so you can check the denominator and that it didn't integer-divide to zero.",
    howNlqdbAnswers: [
      "Ask 'each product's revenue as a percent of total'; nlqdb compiles the window aggregate `100.0 * revenue / SUM(revenue) OVER ()` and runs it.",
      "The `OVER ()` broadcasts the grand total onto every row without a self-join or a second query — the rows stay, the denominator rides along.",
      "Every answer returns the shares plus the compiled SQL under a trace toggle — verify the denominator and the integer-division guard.",
      "Repeated share breakdowns hit the plan cache — content-addressed on `(goal-fingerprint, schema-hash)` — so the same query returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "Percent-of-grand-total (`OVER ()`) and percent-within-a-group (`OVER (PARTITION BY ...)`) are different denominators. nlqdb picks one from your English and shows it in the SQL — it doesn't guess which you meant when you don't name the grouping.",
      "It reports the shares with a read-only SELECT — it's not a BI tool maintaining a live share-of-revenue pie chart or refreshing it on a schedule. That's a scheduled job's work.",
      "A zero total makes the share undefined; nlqdb guards the divide with `NULLIF` so an empty denominator returns null, not a crash — but null is what you get, it won't invent a share.",
      "The public `<nlq-data>` embed is read-scoped — it summarises existing rows, it doesn't write. No write key belongs in client HTML; loading data goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I calculate a percentage of the total in SQL?",
        a: "Ask in plain English — 'each product's revenue as a percent of total.' nlqdb compiles the window aggregate `100.0 * revenue / SUM(revenue) OVER ()`, runs it, and returns each row's share plus the SQL. The `OVER ()` broadcasts the grand total onto every row so you divide without a self-join. The honest limit: the `100.0 *` (or a cast) is what stops integer division flooring the share to 0.",
      },
      {
        q: "Why does my percentage come out as 0 in SQL?",
        a: "Integer division. If both the value and the total are integer columns, `revenue / SUM(revenue) OVER ()` computes an integer quotient — almost always 0 — before any percentage. Multiply by `100.0` (or cast one side to numeric) so the division happens in floating point. nlqdb compiles the `100.0 *` form and shows it in the SQL so you can confirm the share isn't silently floored.",
      },
      {
        q: "What's the difference between percent of total and percent of a group?",
        a: "The denominator. Percent of the grand total uses an empty window, `SUM(x) OVER ()`; percent within each group uses `SUM(x) OVER (PARTITION BY region)`, so each region's rows sum to 100%. They answer different questions from the same rows. nlqdb picks one from how you phrase it and shows the `OVER (...)` clause in the SQL so you can confirm the denominator.",
      },
      {
        q: "Can I calculate percentage of total on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the share breakdown in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb returns the shares with a read-only query — it doesn't persist a materialized breakdown for you.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/window-functions+sql",
        label:
          "Stack Overflow — the `window-functions` tag, the standing hub for 'percent of total', `SUM() OVER ()`, and the integer-division-floors-to-zero traps across dialects.",
      },
      {
        url: "https://www.postgresql.org/docs/current/tutorial-window.html",
        label:
          "PostgreSQL docs — the window-functions tutorial, canonical source for `SUM(...) OVER ()` broadcasting an aggregate across rows without collapsing them.",
      },
      {
        url: "https://www.thoughtspot.com/sql-tutorial/sql-window-functions",
        label:
          "Mode — evergreen SQL window-functions tutorial widely cited for 'percent of total' / running-share patterns.",
      },
    ],
    related: [
      "running-total-cumulative-sum-in-sql",
      "month-over-month-growth-in-sql",
      "find-top-n-rows-per-group",
      "calculate-median-or-percentile-in-sql",
    ],
  },
  {
    slug: "find-rows-with-no-match-in-another-table",
    persona: "P3 analyst",
    metaTitle: "Find rows with no match in another table (SQL anti-join)",
    metaDescription:
      "Use LEFT JOIN ... WHERE b.id IS NULL or NOT EXISTS, not NOT IN, which breaks on NULLs. Ask 'customers who never ordered' in English; nlqdb shows the SQL.",
    searchTitle: "How do I find rows in one table with no match in another (anti-join) in SQL?",
    oneLiner:
      "Use LEFT JOIN b ON ... WHERE b.id IS NULL, or NOT EXISTS — both keep the rows with no match in the other table. Avoid NOT IN (subquery): one NULL in the subquery returns zero rows. nlqdb compiles the NULL-safe anti-join from a plain-English question — 'customers who never ordered' — and shows the SQL.",
    painContext:
      "Analysts ask 'who's missing' all the time — customers who never ordered, products never sold, users with no login this month, invoices with no payment. It's a set difference, and it's the query people get silently wrong. The tempting `WHERE id NOT IN (SELECT customer_id FROM orders)` returns zero rows the instant that subquery contains a single NULL, because `NOT IN` compares against NULL as unknown and the whole predicate collapses. The two correct shapes are a `LEFT JOIN` with `WHERE b.key IS NULL` (keep the left rows that found no partner) or `NOT EXISTS` (a correlated anti-join that's NULL-safe by construction) — and knowing which one, and why `NOT IN` betrayed you, is the whole difficulty.",
    demoGoal: "customers who have never placed an order",
    demoWhy:
      "The canonical 'who's missing' anti-join you'd otherwise hand-write — and get bitten by `NOT IN` on — is one English goal here, with the SQL shown so you can confirm it's the NULL-safe shape.",
    howNlqdbAnswers: [
      "Ask 'customers who never placed an order'; nlqdb compiles the NULL-safe anti-join `LEFT JOIN orders WHERE orders.id IS NULL` and runs it.",
      "The compiled SQL avoids the `NOT IN (subquery)` shape, so a NULL in the inner table can't silently collapse the result to zero rows.",
      "Every answer returns the missing rows plus the SQL under a trace toggle — confirm it's `IS NULL` / `NOT EXISTS`, not `NOT IN`.",
      "Repeated 'who's missing' checks hit the plan cache — content-addressed on `(goal-fingerprint, schema-hash)` — so the same query returns in single-digit ms.",
    ],
    whatItDoesnt: [
      "`LEFT JOIN ... IS NULL` and `NOT EXISTS` are equivalent for a plain anti-join, but a `LEFT JOIN` can multiply rows if the join key isn't unique. nlqdb picks one from your English and shows it — it doesn't guarantee your keys are unique.",
      "It reports the missing rows with a read-only SELECT — it's not a monitor that alerts you when a new row goes unmatched. A scheduled job or your own alerting owns that.",
      "The public `<nlq-data>` embed is read-scoped — it finds the unmatched rows, it doesn't write. No write key belongs in client HTML; loading data goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I find rows in one table with no match in another in SQL?",
        a: "Ask in plain English — 'customers who have never placed an order.' nlqdb compiles an anti-join: `LEFT JOIN orders ON ... WHERE orders.id IS NULL` keeps the customers that found no matching order, or the equivalent `NOT EXISTS (SELECT 1 FROM orders WHERE ...)`. It runs the query and shows the SQL, so you can confirm it used a NULL-safe shape rather than `NOT IN`.",
      },
      {
        q: "Why does NOT IN return no rows in SQL?",
        a: "Because of a NULL in the subquery. `id NOT IN (SELECT customer_id FROM orders)` is true only when `id` differs from every returned value — but if one `customer_id` is NULL, the comparison is 'unknown', so the predicate is never true and you get zero rows. Use `NOT EXISTS` or a `LEFT JOIN ... IS NULL` instead; nlqdb compiles the NULL-safe form and shows it in the SQL.",
      },
      {
        q: "What's the difference between LEFT JOIN IS NULL and NOT EXISTS?",
        a: "For a plain anti-join they return the same rows. `NOT EXISTS` is a correlated subquery that stops at the first match and is NULL-safe by construction. `LEFT JOIN ... WHERE b.key IS NULL` keeps every left row that found no partner — but if the join key isn't unique it can multiply rows before the filter. nlqdb picks one from your phrasing and shows the clause in the SQL.",
      },
      {
        q: "Can I use EXCEPT instead of an anti-join to find rows with no match?",
        a: "Yes, for the 'which keys are missing' shape. `EXCEPT` is set difference — NULL-safe (unlike `NOT IN`) and terse. The catch: it returns only the columns you project and de-duplicates them, so you get the distinct missing keys, not the full unmatched rows with their other columns. When you want the whole row, the `LEFT JOIN ... IS NULL` / `NOT EXISTS` anti-join is the right shape. nlqdb picks between them from your phrasing and shows the SQL.",
      },
      {
        q: "Is NOT EXISTS or LEFT JOIN faster for an anti-join?",
        a: "In modern Postgres, neither — the planner turns both `NOT EXISTS` and `LEFT JOIN ... IS NULL` into the same anti-join, so they share a plan. The one to avoid is `NOT IN (subquery)`: on a nullable column it can't become an anti-join at all — the correctness trap and the slow path. An index on the inner table's join key is what actually moves the time. nlqdb compiles the anti-join shapes, never `NOT IN`, and shows the SQL.",
      },
      {
        q: "Can I run an anti-join on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask 'rows with no match' in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and nlqdb returns the unmatched rows read-only — it doesn't persist the result set for you.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/anti-join+sql",
        label:
          "Stack Overflow — the `anti-join` tag, the standing hub for 'rows with no match', `LEFT JOIN ... IS NULL` vs `NOT EXISTS`, and the recurring `NOT IN` NULL-trap questions across dialects.",
      },
      {
        url: "https://www.postgresql.org/docs/current/functions-subquery.html",
        label:
          "PostgreSQL docs — subquery expressions, the canonical reference for `EXISTS` / `NOT EXISTS` / `NOT IN` and the NULL semantics that make `NOT IN` collapse.",
      },
      {
        url: "https://modern-sql.com/concept/three-valued-logic",
        label:
          "Modern SQL — Markus Winand's evergreen write-up on three-valued logic, with the dedicated section on why `not in (null, …)` is never true and how `not exists` avoids it.",
      },
    ],
    related: [
      "count-rows-per-day-including-missing-dates",
      "find-duplicate-rows-in-my-data",
      "countif-sumif-conditional-aggregate-in-sql",
    ],
  },
  {
    slug: "count-rows-per-day-including-missing-dates",
    persona: "P3 analyst",
    metaTitle: "Count rows per day in SQL, including zero-row days",
    metaDescription:
      "Count rows per day in SQL and still show the days with none — nlqdb builds the date spine, LEFT JOINs your rows, and shows the SQL. Ask in plain English.",
    searchTitle: "How do I count rows per day in SQL, including days with zero rows?",
    oneLiner:
      "If your per-day counts skip the days with no rows — a signup chart with holes where the zeros should be — ask in plain English. nlqdb compiles the `generate_series` calendar spine, LEFT JOINs your rows onto it, runs it in Postgres, and shows the SQL, so quiet days come back as 0 instead of vanishing.",
    painContext:
      "Per-day counts are the first chart anyone builds — signups per day, orders per day, errors per day — and the obvious `GROUP BY created_at::date` gets it quietly wrong: days with no rows aren't in the table, so they aren't in the result, and the chart connects straight across the gap as if the quiet day never happened. The fix is a row-generating calendar spine — `generate_series(start, end, interval '1 day')` — with your table LEFT JOINed onto it. Then the second trap: after the outer join, `COUNT(*)` counts the spine row itself, so the 'zero' day reads 1 unless you count a column from your table instead.",
    demoGoal: "signups per day for the last 14 days, including days with zero",
    demoWhy:
      "The gap-fill query you'd otherwise hand-write — the spine, the outer join, and the `COUNT(*)` trap — is one English goal here, with the SQL shown so you can check all three.",
    howNlqdbAnswers: [
      "Ask 'signups per day for the last 14 days, including days with zero'; nlqdb compiles a `generate_series` date spine and runs it in Postgres.",
      "Your rows LEFT JOIN onto the spine, so a day with no matches comes back as 0 instead of vanishing from the result.",
      "The compiled SQL counts a table column — `COUNT(s.id)`, not `COUNT(*)` — so an empty day can't count its own spine row as 1.",
      "Every answer shows the SQL under a trace toggle — confirm the spine's range and the join key.",
    ],
    whatItDoesnt: [
      "The date range is one you name — 'last 14 days', a start and an end. nlqdb picks the spine's bounds from your English and shows them; it won't invent a reporting window.",
      "A one-off read-only answer, not a live chart that refreshes itself — your dashboard or embed re-asks on its own schedule.",
      "The public `<nlq-data>` embed is read-scoped — it reports the per-day counts, it doesn't write. Loading the rows goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I count rows per day in SQL, including days with zero?",
        a: "Ask in plain English — 'signups per day for the last 14 days, including days with zero.' nlqdb compiles a calendar spine with `generate_series`, LEFT JOINs your table onto it, and counts a table column so empty days return 0. It runs the query in Postgres and shows the SQL, so you can confirm the range and the join key.",
      },
      {
        q: "Why does GROUP BY date skip days with no rows?",
        a: "Because `GROUP BY` can only group rows that exist — a day with no rows contributes no group, so it silently disappears from the result rather than showing 0. The fix is to generate the full calendar first (`generate_series` in Postgres) and LEFT JOIN your data onto it, so every day is a row before the count happens.",
      },
      {
        q: "Why does my empty day show a count of 1 instead of 0?",
        a: "You counted `COUNT(*)` after the outer join. The LEFT JOIN keeps one spine row for an empty day, and `COUNT(*)` counts rows — including that one — so the day reads 1. `COUNT(t.id)` counts only non-NULL matches from your table and returns 0. nlqdb compiles the column-counting shape and shows it in the SQL.",
      },
      {
        q: "Can I fill missing dates on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for per-day counts in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and the answer is read-only — nlqdb doesn't materialise the filled series into a table for you.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/generate-series",
        label:
          "Stack Overflow — the `generate-series` tag, the standing hub for calendar-spine questions: filling missing dates, zero-count days, and joining data onto a generated range.",
      },
      {
        url: "https://www.postgresql.org/docs/current/functions-srf.html",
        label:
          "PostgreSQL docs — set-returning functions, the canonical reference for `generate_series` over timestamps and intervals.",
      },
      {
        url: "https://stackoverflow.com/questions/tagged/gaps-and-islands",
        label:
          "Stack Overflow — the `gaps-and-islands` tag, the broader standing hub for missing-ranges-in-sequences problems, of which the missing-dates count is the everyday case.",
      },
    ],
    related: [
      "running-total-cumulative-sum-in-sql",
      "count-consecutive-days-streak-in-sql",
      "month-over-month-growth-in-sql",
      "calculate-time-between-two-dates-in-sql",
      "find-rows-with-no-match-in-another-table",
    ],
  },
  {
    slug: "group-numbers-into-ranges-in-sql",
    persona: "P3 analyst",
    metaDescription:
      "Bucket numbers into ranges in SQL with CASE WHEN, GROUP BY the bucket, and sort by lower bound. Ask in plain English; nlqdb runs it and shows the SQL.",
    searchTitle: "How do I group numbers into ranges (buckets) in SQL?",
    oneLiner:
      "Label each row's range with CASE WHEN amount < 50 THEN ... END, GROUP BY that label, and sort by each range's lower bound — sorting the text label puts 10–20 before 5–10. Make the boundaries tile: < 50, then >= 50. nlqdb compiles it from a plain-English question and shows the SQL.",
    painContext:
      "Bucketing a continuous column into ranges — a revenue histogram, orders by price band, users by age group — is the analyst's everyday question that plain `GROUP BY amount` gets wrong: it returns one row per exact value, not per band. You reach for a `CASE WHEN amount < 50 THEN ... END` label (or `width_bucket` for even bins) and group by that. Then two traps bite: the boundaries have to tile without a gap or overlap (`< 50` then `>= 50`, never `<= 50` then `>= 50`), and the bucket labels are text, so `ORDER BY bucket` sorts them alphabetically — '10-20' lands before '5-10' unless you order by the numeric lower bound.",
    demoGoal: "count of orders bucketed by amount: under 50, 50 to 200, and over 200",
    demoWhy:
      "The histogram query you'd otherwise hand-write — the CASE bands, the group-by-the-band, and the sort-by-lower-bound — is one English goal here, with the SQL shown so you can check the boundaries tile cleanly.",
    howNlqdbAnswers: [
      "Ask 'count of orders bucketed by amount: under 50, 50 to 200, over 200'; nlqdb compiles the `CASE`-band bucket expression and runs it in Postgres.",
      "It groups by the bucket, not the raw value, so you get one row per range instead of one per exact amount.",
      "The compiled bands tile without a gap or overlap at the boundaries, so no row is dropped or double-counted between adjacent ranges.",
      "Ranges come back ordered by their lower bound, not alphabetically, and every answer shows the SQL under a trace toggle to confirm the boundaries.",
    ],
    whatItDoesnt: [
      "The bucket edges are ones you name — 'under 50, 50 to 200, over 200'. nlqdb compiles the bands from your English and shows them; it won't pick a 'good' bin width for you.",
      "A one-off read-only histogram, not a live chart that refreshes itself — your dashboard or embed re-asks on its own schedule.",
      "The public `<nlq-data>` embed is read-scoped — it reports the bucketed counts, it doesn't write. Loading the rows goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I group numbers into ranges (buckets) in SQL?",
        a: "Ask in plain English — 'count of orders bucketed by amount: under 50, 50 to 200, over 200.' nlqdb compiles a `CASE WHEN amount < 50 THEN ... END` bucket label, groups by that label instead of the raw amount, and orders the ranges by their lower bound. It runs the query in Postgres and shows the SQL, so you can confirm the bands tile without a gap.",
      },
      {
        q: "Why does GROUP BY give me one row per value instead of per range?",
        a: "Because `GROUP BY amount` groups by the exact value, so every distinct amount is its own group. To get bands you group by a derived bucket — a `CASE` expression that maps each amount to a range label (or `width_bucket` for even-width bins) — so all amounts in the same band collapse into one row.",
      },
      {
        q: "Why do my range buckets sort 10-20 before 5-10?",
        a: "Because the bucket labels are text, and `ORDER BY bucket` sorts text alphabetically — '1' sorts before '5', so '10-20' lands before '5-10'. Order by the numeric lower bound of each band (or by the `CASE`/`width_bucket` index) instead of the label. nlqdb compiles the numeric ordering and shows it in the SQL.",
      },
      {
        q: "Can I bucket numbers on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the histogram in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and the answer is read-only — nlqdb reports the buckets, it doesn't materialise them into a table.",
      },
    ],
    sources: [
      {
        url: "https://www.postgresql.org/docs/current/functions-math.html",
        label:
          "PostgreSQL docs — mathematical functions, the canonical reference for `width_bucket`, which assigns a value to one of N even-width buckets over a range.",
      },
      {
        url: "https://stackoverflow.com/questions/tagged/histogram+sql",
        label:
          "Stack Overflow — the `histogram` + `sql` tags, the standing hub for range-bucketing questions: CASE-band vs. width_bucket, boundary inclusivity, and ordering the bands numerically.",
      },
      {
        url: "https://www.postgresql.org/docs/current/functions-conditional.html",
        label:
          "PostgreSQL docs — conditional expressions, the canonical reference for the `CASE WHEN` form used to compile named, non-even range bands.",
      },
    ],
    related: [
      "calculate-median-or-percentile-in-sql",
      "countif-sumif-conditional-aggregate-in-sql",
      "pivot-rows-into-columns",
    ],
  },
  {
    slug: "count-consecutive-days-streak-in-sql",
    persona: "P3 analyst",
    // Hand-written SERP meta (GSC 28d: pos ~10.8, 36 impr, 0 clicks — the
    // best-positioned untouched page-1-adjacent page). The auto-title keeps
    // the "How do I…? — nlqdb" framing (59 ≤ 60, so the brand suffix is never
    // stripped), spending ~8 chars on brand instead of a keyword; the auto
    // description clamps mid-value-prop at "…nlqdb compiles the…". Both
    // front-load the intent + the "gaps and islands" pattern name — see
    // lib/meta.ts.
    metaTitle: "Count consecutive-day streaks in SQL — gaps and islands",
    metaDescription:
      "Subtract ROW_NUMBER() from each distinct date so every unbroken run of days becomes one group, then count per group: gaps and islands, SQL shown.",
    searchTitle: "How do I count a streak of consecutive days in SQL?",
    oneLiner:
      "Subtract a per-user ROW_NUMBER() ordered by day from each distinct active day: every unbroken run of days collapses to one constant. GROUP BY the user and that constant and count the days, and each user's longest run is their streak. That's the gaps-and-islands pattern — nlqdb compiles it from a plain-English question and shows the SQL.",
    painContext:
      "Streaks, retention runs, uptime windows, longest consecutive-login stretches — every product-metrics team eventually needs to count consecutive days, and it's the SQL question that a plain `GROUP BY user` can't touch. `COUNT(DISTINCT day)` gives total active days, not the length of the longest unbroken run; the answer is the classic 'gaps and islands' pattern, where you subtract a per-user `ROW_NUMBER()` from the date so every consecutive run collapses to a single constant, then group by that constant. It's a two-window-function move that LLMs and hand-writers routinely get wrong — off by the gap, or counting total days instead of the run.",
    demoGoal: "each user's longest streak of consecutive days with at least one order",
    demoWhy:
      "The streak query you'd otherwise hand-write — the date-minus-row-number island key, the group-by-the-island, the max run length per user — is one English goal here, with the SQL shown so you can check that a one-day gap actually breaks the run.",
    howNlqdbAnswers: [
      "Ask 'each user's longest streak of consecutive days with an order'; nlqdb compiles the gaps-and-islands query and runs it in Postgres.",
      "It subtracts a per-user `ROW_NUMBER()` from the date — an unbroken run maps to one constant, a gap starts a new one.",
      "It groups by that island key and returns the longest run per user — the streak length, not the total number of active days.",
      "Every answer shows the SQL under a trace toggle so you can confirm a single missing day breaks the streak the way you expect.",
    ],
    whatItDoesnt: [
      "'Consecutive' means the grain you name — consecutive calendar days by default. If your run should ignore weekends or count consecutive weeks, say so in the goal; nlqdb won't guess a business-calendar rule for you.",
      "A one-off read-only answer, not a live streak counter that ticks over at midnight — your dashboard or embed re-asks on its own schedule.",
      "The public `<nlq-data>` embed is read-scoped — it reports the streak, it doesn't write a `current_streak` column back. Persisting it goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I count a streak of consecutive days in SQL?",
        a: "Ask in plain English — 'each user's longest streak of consecutive days with an order.' nlqdb compiles the gaps-and-islands query: it subtracts a per-user `ROW_NUMBER()` ordered by day from the date, which turns every unbroken run into one constant, then groups by that constant and counts the days. It runs the query in Postgres and shows the SQL so you can confirm a gap breaks the run.",
      },
      {
        q: "Why doesn't COUNT(DISTINCT day) give me the streak?",
        a: "Because `COUNT(DISTINCT day)` counts total active days, not the length of the longest unbroken run. A user active on the 1st, 2nd, and 5th has three active days but a longest streak of two. The streak needs the gaps-and-islands trick — grouping consecutive days into runs — not a plain distinct count.",
      },
      {
        q: "What is the gaps-and-islands pattern?",
        a: "It's the standard SQL technique for finding runs of consecutive rows. You subtract a `ROW_NUMBER()` (ordered by the sequence column) from that column: within a consecutive run the difference is constant, and any gap shifts it, so each run — each 'island' — gets a unique key you can group by. It answers streaks, uptime windows, and consecutive-number ranges.",
      },
      {
        q: "Can I compute a streak on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the streak in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and the answer is read-only — nlqdb reports the streak, it doesn't materialise it into a column.",
      },
    ],
    sources: [
      {
        url: "https://stackoverflow.com/questions/tagged/gaps-and-islands",
        label:
          "Stack Overflow — the `gaps-and-islands` tag, the standing hub for consecutive-run questions: streak length, the row-number island trick, and where a gap should break a run.",
      },
      {
        url: "https://www.postgresql.org/docs/current/functions-window.html",
        label:
          "PostgreSQL docs — window functions, the canonical reference for `ROW_NUMBER() OVER (PARTITION BY … ORDER BY …)` that builds the per-run island key.",
      },
      {
        url: "https://hn.algolia.com/?q=gaps+and+islands",
        label:
          'Hacker News search: "gaps and islands" — recurring discussion of the consecutive-run pattern and why streak queries trip people up.',
      },
    ],
    related: [
      "count-rows-per-day-including-missing-dates",
      "running-total-cumulative-sum-in-sql",
      "month-over-month-growth-in-sql",
    ],
  },
  {
    slug: "combine-multiple-rows-into-one-value-in-sql",
    persona: "P3 analyst",
    metaTitle: "Combine multiple rows into one value in SQL (STRING_AGG)",
    metaDescription:
      "Combine rows into one comma-separated value with STRING_AGG (Postgres) or GROUP_CONCAT (MySQL), ordered inside the aggregate. Ask in English; see the SQL.",
    searchTitle: "How do I combine multiple rows into one comma-separated value in SQL?",
    oneLiner:
      "Use STRING_AGG(name, ', ' ORDER BY name) with a GROUP BY in Postgres (GROUP_CONCAT in MySQL; SQL Server's STRING_AGG and Oracle's LISTAGG order with WITHIN GROUP): one row per group, its values joined into one string. Order inside the aggregate, or the list shuffles between runs. nlqdb compiles it from a plain-English question and shows the SQL.",
    painContext:
      "Rolling many rows up into one value — every product a customer bought as a single 'apples, bananas, cherries' cell, all tags on a post in one line, every error code per host — is the report shape a plain `GROUP BY` can't give you: grouping collapses the rows but leaves you needing an aggregate that concatenates text, not one that sums numbers. Every engine spells it differently — `STRING_AGG` in Postgres and SQL Server, `GROUP_CONCAT` in MySQL, `LISTAGG` in Oracle — and two traps bite: without an explicit `ORDER BY` inside the aggregate the list order is undefined and shuffles between runs, and the delimiter is yours to choose, so a value that itself contains a comma can make the joined string ambiguous.",
    demoGoal: "each customer's product names combined into one comma-separated list, alphabetized",
    demoWhy:
      "The roll-up you'd otherwise hand-write — the string aggregate, the delimiter, and the ORDER BY inside it that keeps the list stable — is one English goal here, with the SQL shown so you can confirm the items come back in the order you asked for.",
    howNlqdbAnswers: [
      "Ask 'each customer's product names combined into one comma-separated list'; nlqdb compiles the `STRING_AGG` string aggregate and runs it in Postgres.",
      "It groups by the customer and rolls each group's rows into one delimited string — one row per customer, not per order line.",
      "It orders the items inside the aggregate, so the list is stable across runs instead of shuffling in whatever order rows happened to arrive.",
      "Every answer shows the compiled SQL under a trace toggle, so you can confirm the delimiter and the in-aggregate ordering are what you meant.",
    ],
    whatItDoesnt: [
      "The delimiter and the item order are ones you name — 'comma-separated, alphabetized'. nlqdb compiles and shows them; it won't guess a separator or a sort for you.",
      "This is the roll-up direction only — combining rows into one value. Splitting a delimited string back into rows (the inverse) is a different query, not this page.",
      "The public `<nlq-data>` embed is read-scoped — it returns the joined list, it doesn't write. Persisting the rolled-up value goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I combine multiple rows into one comma-separated value in SQL?",
        a: "Ask in plain English — 'each customer's product names combined into one comma-separated list.' nlqdb compiles a string aggregate — `STRING_AGG(product_name, ', ' ORDER BY product_name)` in Postgres — groups by the customer, and orders the items inside the aggregate so the list is stable. It runs the query in Postgres and shows the SQL, so you can confirm the delimiter and the ordering.",
      },
      {
        q: "What's the difference between STRING_AGG and GROUP_CONCAT?",
        a: "They're the same idea in different dialects: `STRING_AGG(expr, delimiter)` in Postgres and SQL Server, `GROUP_CONCAT(expr SEPARATOR ',')` in MySQL, `LISTAGG(expr, ',')` in Oracle. All roll grouped rows into one delimited string. nlqdb targets Postgres, so it compiles `STRING_AGG` and shows it — you don't have to remember which engine spells it which way.",
      },
      {
        q: "Why does my concatenated list come back in a random order?",
        a: "Because a string aggregate has no inherent order — without an explicit `ORDER BY` inside the aggregate, the database concatenates rows in whatever order it read them, which can change between runs. Put the sort inside the aggregate (`STRING_AGG(name, ', ' ORDER BY name)`), not in the outer query. nlqdb compiles the in-aggregate ordering and shows it in the SQL.",
      },
      {
        q: "Can I roll up rows on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the combined list in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and the answer is read-only — nlqdb returns the joined string, it doesn't write it back to a column.",
      },
    ],
    sources: [
      {
        url: "https://www.postgresql.org/docs/current/functions-aggregate.html",
        label:
          "PostgreSQL docs — aggregate functions, the canonical reference for `string_agg(expression, delimiter ORDER BY …)` and how it skips NULL inputs.",
      },
      {
        url: "https://stackoverflow.com/questions/tagged/string-aggregation",
        label:
          "Stack Overflow — the `string-aggregation` tag, the standing hub for roll-up-rows-into-one-value questions: STRING_AGG vs GROUP_CONCAT, ordering inside the aggregate, and choosing a safe delimiter.",
      },
      {
        url: "https://stackoverflow.com/questions/tagged/group-concat",
        label:
          "Stack Overflow — the `group-concat` tag, the MySQL side of the same roll-up question, useful when comparing `GROUP_CONCAT`'s `SEPARATOR` and length-limit behaviour with Postgres `STRING_AGG`.",
      },
    ],
    related: [
      "pivot-rows-into-columns",
      "find-duplicate-rows-in-my-data",
      "find-top-n-rows-per-group",
    ],
  },
  {
    slug: "calculate-time-between-two-dates-in-sql",
    persona: "P3 analyst",
    metaDescription:
      "In Postgres, end - start gives an interval; EXTRACT(EPOCH FROM (end - start)) / 86400 gives days. Ask in plain English; nlqdb runs it and shows the SQL.",
    searchTitle: "How do I calculate the time between two dates in SQL?",
    oneLiner:
      "If you need the time between two dates — days from signup to first order, hours to resolve a ticket — ask in plain English. nlqdb compiles the date arithmetic (`end - start` for an interval, `EXTRACT(EPOCH FROM (end - start))/86400` for whole days), runs it in Postgres, and shows the SQL so the unit is the one you meant.",
    painContext:
      "Measuring elapsed time — days from signup to first order, hours to resolve a support ticket, the lag between two events — is the everyday analytical question that's fiddly to get exactly right. Subtracting two `date` values gives an integer number of days, but subtracting two `timestamp` values gives an `interval`, and that's where people trip: reach for `age(end, start)` and Postgres normalizes the gap into months — a 40-day span comes back as '1 mon 9 days', so `EXTRACT(DAY FROM age(…))` reads 9, not 40. The reliable whole-day count is `EXTRACT(EPOCH FROM (end - start)) / 86400`, and averaging durations means averaging intervals, not the raw dates.",
    demoGoal: "days between each signup and that customer's first order",
    demoWhy:
      "The date subtraction you'd otherwise hand-write — picking the right two timestamps and getting the unit right — is one English goal here, with the SQL shown so you can confirm both.",
    howNlqdbAnswers: [
      "Ask 'days between each signup and that customer's first order'; nlqdb compiles the date subtraction and runs it in Postgres.",
      "For a plain day count it uses `EXTRACT(EPOCH FROM (end - start)) / 86400`, not `EXTRACT(DAY FROM age(…))`, whose month-normalized interval drops the day total.",
      "To average durations it runs `AVG(end - start)` over the interval — average time from signup to first order in one query.",
      "Every answer shows the compiled SQL under a trace toggle, so you can confirm the two timestamps and the unit.",
    ],
    whatItDoesnt: [
      "The two timestamps are ones you name — 'signup' and 'first order'. nlqdb computes the difference between the columns you point at; it won't infer which two events bound the duration.",
      "A duration is only as correct as the stored timestamps — nlqdb subtracts the values as stored; it doesn't reconcile columns saved in different time zones for you.",
      "The public `<nlq-data>` embed is read-scoped — it returns the computed durations, it doesn't write. Persisting a duration column goes through the SDK or `POST /v1/run`.",
    ],
    faqs: [
      {
        q: "How do I calculate the time between two dates in SQL?",
        a: "Ask in plain English — 'days between each signup and that customer's first order.' In Postgres, subtracting one timestamp from another gives an `interval`; for a whole-day count nlqdb compiles `EXTRACT(EPOCH FROM (end - start)) / 86400`. It runs the query in Postgres and shows the SQL, so you can confirm which two timestamps it used and the unit.",
      },
      {
        q: "Why does EXTRACT(DAY FROM age(...)) give the wrong number of days?",
        a: "Because `age(end, start)` returns a month-normalized interval: a 40-day gap comes back as '1 mon 9 days', and `EXTRACT(DAY FROM age(…))` returns only that day component, 9, not 40. Plain subtraction (`end - start`) stays in days, but the count that's robust across any gap is `EXTRACT(EPOCH FROM (end - start)) / 86400`. nlqdb compiles the epoch form and shows it.",
      },
      {
        q: "How do I get the average time between two events in SQL?",
        a: "Ask for the average directly — 'average time from signup to first order.' In Postgres you can average intervals: `AVG(first_order_at - signed_up_at)` returns an average interval, and dividing the epoch by 86400 gives it in days. nlqdb picks the form from your English and shows the SQL, so the averaged unit is the one you meant.",
      },
      {
        q: "Can I compute durations on a Postgres database I already run?",
        a: "Yes — connect it with the signed-in BYO connect verb (`nlq db connect`; see /solve/query-existing-postgres-in-natural-language) and ask for the time between your two columns in place, no ETL into a separate store. The honest limits: BYO connect is signed-in only (not the public embed), and the answer is read-only — nlqdb returns the durations, it doesn't write them back to a column.",
      },
    ],
    sources: [
      {
        url: "https://www.postgresql.org/docs/current/functions-datetime.html",
        label:
          "PostgreSQL docs — date/time functions and operators, the canonical reference for interval subtraction, `age()`, and `EXTRACT(EPOCH FROM …)`.",
      },
      {
        url: "https://stackoverflow.com/questions/tagged/datediff",
        label:
          "Stack Overflow — the `datediff` tag, the standing hub for 'difference between two dates/timestamps' questions across dialects, including the interval-vs-total-days trap.",
      },
      {
        url: "https://stackoverflow.com/questions/tagged/date-arithmetic",
        label:
          "Stack Overflow — the `date-arithmetic` tag, the broader hub for adding and subtracting dates and intervals in SQL.",
      },
    ],
    related: [
      "count-rows-per-day-including-missing-dates",
      "month-over-month-growth-in-sql",
      "count-consecutive-days-streak-in-sql",
    ],
  },
  {
    slug: "build-vs-buy-agent-memory",
    metaTitle: "Build vs buy agent memory on Postgres",
    metaDescription:
      "A memories table is easy to start and hard to scale. nlqdb is the buy answer: one MCP command gives your agent a real database, isolation in the engine.",
    persona: "P2 agent builder",
    searchTitle: "Should I build my own agent memory on Postgres or buy it?",
    oneLiner:
      "If you already run Postgres and are deciding whether to hand-roll agent memory, a `memories` table is easy to start and expensive to get right at scale. nlqdb is the buy answer: one MCP command gives your agent a real database it writes rows to and queries in English, with tenant isolation enforced in the engine.",
    painContext:
      "The agent-SaaS builder already runs Postgres or Supabase, so the real build-vs-buy question isn't 'which memory vendor' — it's 'why not just add a `memories` table?' That's the honest default, and for one project it's the right one. It stops being right the moment memory goes multi-tenant: a hand-rolled `WHERE agent_id = $1` leaks every account the one time it's forgotten, retention becomes a cron you maintain, and 'group memories by user this week' means owning a text-to-SQL layer too. The `CREATE TABLE` was the easy part.",
    demoGoal: "count of memories per user, highest first",
    demoWhy:
      "The rollup a DIY `memories` table gives you only after you also build the query layer — group, count, order — answered here from one English goal.",
    howNlqdbAnswers: [
      "Honest first: if you just need recall for one project, a `memories` table on the Postgres you already run is the right call.",
      "Where DIY bites: one command — `claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp` — gives your agent a real hosted Postgres instead.",
      "Tenant isolation is in the engine: a fail-closed `tenant_isolation` RLS policy keyed on `app.tenant_id`, not a `WHERE` filter you must remember to write.",
      "Analytics come free: ask 'memories per user this week' in English and nlqdb compiles the `GROUP BY`, runs it, and shows the SQL.",
    ],
    whatItDoesnt: [
      "The opinionated `agent_memory_v1` preset (facts/episodes/entities) is live but signed-in only — an anonymous agent still designs its own tables or provisions them from the first English goal.",
      "Per-agent and per-end-user row scoping *within one shared database* is enforced in the engine (restrictive RLS keyed on `app.agent_id`), but the narrowing fields are HTTP-only today — the SDK, CLI, and MCP tools don't send them yet.",
      "Writes go through the SDK or a signed-in `POST /v1/run`, not the public embed — the public `<nlq-data>` key is read-scoped, so a write credential must never sit in client HTML.",
    ],
    faqs: [
      {
        q: "Should I build my own agent memory or buy it?",
        a: "If you need recall for a single project, build it — a `memories` table on the Postgres you already run is the honest, zero-vendor answer. The build cost shows up later: multi-tenant isolation that fails closed, a retention story, and analytical queries over what you stored. nlqdb is the buy answer once those must be correct at scale — one MCP command, a real hosted Postgres, tenant-isolation RLS in the engine, and NL analytics with the SQL shown.",
      },
      {
        q: "What does a DIY `memories` table on Postgres cost me later?",
        a: "The `CREATE TABLE` is the easy 20%. The expensive 80% is isolation you can't forget (a hand-rolled `WHERE agent_id = $1` leaks every tenant the one time it's dropped; RLS doesn't), a TTL sweep instead of a forgotten cron, and a text-to-SQL trust boundary if you ever want to `GROUP BY` over memory in English. DIY wins on control; it loses once those must be correct.",
      },
      {
        q: "How do I switch from a DIY table to nlqdb?",
        a: "Run one command — `claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp` — and your coding agent (Claude Code, Cursor, Codex) gets a real database it queries in English with `nlqdb_query`. The agent writes memory rows through the SDK or a signed-in `POST /v1/run`, then reads and aggregates them back in English.",
      },
      {
        q: "Can I expire old agent memory automatically instead of writing a cron?",
        a: "The TTL story is a server-built, bound-cutoff `DELETE` swept per database rather than a cron you maintain — the core sweep logic ships; the scheduled Worker that runs it is landing. On a DIY table you own the whole retention job yourself. Until the scheduler is live, treat automatic expiry as in-progress, not a promise.",
      },
    ],
    sources: [
      {
        url: "https://hn.algolia.com/?q=agent%20memory",
        label:
          'Hacker News search: "agent memory" — recurring build-vs-buy threads on how to store what an agent remembers.',
      },
      {
        url: "https://www.reddit.com/r/LLMDevs/search/?q=agent%20memory",
        label:
          "r/LLMDevs — practitioner threads on rolling your own memory table vs. adopting a memory layer.",
      },
      {
        url: "https://www.postgresql.org/docs/current/ddl-rowsecurity.html",
        label:
          "Postgres Row Security Policies — the fail-closed isolation mechanism a hand-rolled `WHERE` filter has to replicate by hand.",
      },
    ],
    related: [
      "best-way-to-store-agent-memory",
      "expire-old-agent-memory",
      "isolate-ai-agent-memory-per-tenant",
    ],
  },
  {
    slug: "best-way-to-store-agent-memory",
    metaTitle: "The best way to store what your AI agent remembers",
    metaDescription:
      "Storage shape decides what you can ask later — a vector store recalls one fact but can't count them. Store agent memory as typed rows in a real database.",
    persona: "P2 agent builder",
    searchTitle: "What's the best way to store what my AI agent remembers?",
    oneLiner:
      "If you're choosing how to store what your AI agent remembers, the storage shape decides what you can ask later — a vector store recalls one fact but can't count them. Store memory as typed rows in a real database: one command (`claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp`) gives your agent one it writes to and queries in English.",
    painContext:
      "Agent builders reach for whatever storage is nearest — a JSON blob on the user row, the vector store already running for RAG, or a hand-rolled `memories` table. Each is fine until the question changes: a blob has no grain to group by, a vector store returns the top-k similar rows but has no query planner, so 'the 5 things this agent remembers most' becomes the LLM doing arithmetic over search hits. The storage shape you pick on day one decides which questions are a query and which are a hallucination.",
    demoGoal: "the 5 most common facts the agent has stored, with a count of each",
    demoWhy:
      "The question that tells you whether your storage shape was right — group the stored facts, count them, take the top 5 — is a GROUP BY a vector store or JSON blob can't run.",
    howNlqdbAnswers: [
      "One command — `claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp` — points Claude Code, Cursor, or Codex at a real hosted Postgres, no connection string.",
      "Memory is typed rows, so `GROUP BY`, top-N, and per-period rollups run as SQL — the questions a vector store or JSON blob can't answer.",
      "The proven shape is relational — facts, episodes, and entities — and `nlqdb_query` provisions a Postgres for them from your first English goal.",
      "Tenant isolation is a fail-closed `tenant_isolation` RLS policy in the engine, not a `WHERE` filter you must remember to write.",
    ],
    whatItDoesnt: [
      "The opinionated `agent_memory_v1` preset (facts/episodes/entities) is live but signed-in only — an anonymous agent still provisions its tables from the first English goal or designs them itself.",
      "No native vector search — nlqdb is Postgres-first; if the best way to store *your* memory is unstructured similarity recall over chat-text, that's Mem0 or pgvector's job, not this.",
      "Writes go through the SDK or a signed-in `POST /v1/run`, not the public `<nlq-data>` embed — the embed's key is read-scoped, so a write credential never sits in client HTML.",
    ],
    faqs: [
      {
        q: "What's the best way to store agent memory — a vector store, JSON, or a database?",
        a: "It depends on the question. If you only ever need 'recall the most similar note', a vector store is right. If you'll ever ask 'how many', 'top N', or 'per user this week', store it as typed rows in a database — a vector store has no query planner and a JSON blob can't be grouped, so those become the LLM doing arithmetic over a list. nlqdb is the database half; it composes with a vector store for recall.",
      },
      {
        q: "Can't I just store agent memory in a JSON column on the user row?",
        a: "For a handful of flags, yes. It breaks the moment you need to aggregate — 'the 5 most common facts', 'memories added per day' — because a JSON blob has no grain to GROUP BY without unnesting it by hand every query. Typed rows make that a one-line SQL query; nlqdb runs it and shows you the SQL.",
      },
      {
        q: "How do I give my agent a database to store its memory in?",
        a: "Run one command — `claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp` — and your coding agent (Claude Code, Cursor, Codex) gets a real hosted Postgres via the `nlqdb_query` tool. No connection string, no schema authored by hand: the first English goal provisions the database and infers the shape.",
      },
      {
        q: "Should I build the storage myself or use nlqdb?",
        a: "If you already run Postgres and need memory for one project, a `memories` table is the honest DIY answer — that build-vs-buy trade-off is its own page (see /solve/build-vs-buy-agent-memory). The short version: DIY wins on control and loses once isolation, retention, and analytics over memory all have to be correct at multi-tenant scale.",
      },
      {
        q: "Can I see the SQL behind the memory rollups?",
        a: "Always — every answer returns the result rows plus the compiled SQL under a trace toggle, so you can verify the grain before trusting a number. nlqdb never hides the SQL behind the answer.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/AI_Agents/search/?q=store+memory",
        label: 'r/AI_Agents — recurring "best way to store agent memory" threads.',
      },
      {
        url: "https://hn.algolia.com/?q=agent%20memory",
        label:
          'HN search: "agent memory" — recurring threads on how to store what an agent remembers.',
      },
      {
        url: "https://www.reddit.com/r/LocalLLaMA/search/?q=agent+memory",
        label: 'r/LocalLLaMA — "how should I store agent memory" recurring discussion hub.',
      },
    ],
    related: ["agent-memory-mcp-server", "build-vs-buy-agent-memory", "expire-old-agent-memory"],
  },
  {
    slug: "expire-old-agent-memory",
    metaTitle: "Expire old agent memory without writing a cron",
    metaDescription:
      "Give agent memory an expires_at on typed rows — then expiry is a one-line WHERE you query in English, not a cron. One MCP command sets up the database.",
    persona: "P2 agent builder",
    searchTitle: "How do I expire old agent memory automatically instead of writing a cron?",
    oneLiner:
      "If stale agent memory is piling up, give it an `expires_at` timestamp on typed rows in a real database — then expiry is a one-line `WHERE expires_at < now()` predicate you query in English, not a bespoke cron. One command (`claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp`) gives your agent that database.",
    painContext:
      "Every agent that remembers things eventually has to forget them — session facts that go stale, per-user notes that must not outlive a subscription, cheap chatter that shouldn't crowd out signal. On a hand-rolled `memories` table that means a retention cron you write, schedule, and monitor yourself, plus remembering to filter expired rows out of every read. Retention is where DIY memory quietly rots: the sweep job is easy to skip and expensive to get wrong.",
    demoGoal: "count of memory rows that are still active versus expired",
    demoWhy:
      "The question that tells you whether your retention is working — group rows by whether their expiry has passed and count each — is a GROUP BY over an `expires_at` column a JSON blob or vector store can't run.",
    howNlqdbAnswers: [
      "Store memory as typed rows with an `expires_at` timestamp, so expiry is a `WHERE expires_at < now()` predicate you query, not a service you build.",
      "One command (`claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp`) points Claude Code, Cursor, or Codex at a real hosted Postgres to store it in.",
      "Run the cutoff `DELETE` yourself through the SDK or a signed-in `POST /v1/run`, or ask 'memories expiring this week' in English with the SQL shown.",
      "A managed server-run TTL sweep is on the roadmap: a bound-cutoff `DELETE FROM facts` with per-database failure isolation; core shipped, scheduler landing.",
    ],
    whatItDoesnt: [
      "The automatic server-run TTL sweep is not live yet — the deterministic sweep core ships, but the scheduled Worker that runs it nightly is landing; until then expiry is a `DELETE` you run on your own schedule, not a promise.",
      "The opinionated `agent_memory_v1` preset whose `facts` table carries `expires_at` is live but signed-in only — an anonymous agent still provisions its tables from the first English goal or adds the column itself.",
      "Read-side invisibility of expired-but-not-yet-swept rows ships only on the preset path (an RLS clause on `facts`) — on tables the agent designed itself, filter `expires_at` in your read query.",
    ],
    faqs: [
      {
        q: "How do I expire old agent memory automatically instead of writing a cron?",
        a: "Store memory as typed rows with an `expires_at` timestamp in a real database, and expiry becomes a `WHERE expires_at < now()` predicate rather than a service you build. Today you run that cutoff `DELETE` on your own schedule through the SDK or a signed-in `POST /v1/run`; a managed server-run sweep is landing so you won't have to. On a hand-rolled table you own the whole retention job yourself.",
      },
      {
        q: "Does nlqdb delete expired memory for me yet?",
        a: "Not automatically yet — be honest about the state. The deterministic sweep core (a bound-cutoff `DELETE FROM facts`, per-database failure isolation) is written and tested, but the scheduled Worker that fires it nightly is still landing. Until then, expiry is a `DELETE` you trigger yourself on the schedule you choose; the storage shape makes it one line instead of a bespoke job.",
      },
      {
        q: "Can I query which agent memories are about to expire?",
        a: "Yes — because `expires_at` is a typed column, 'memories expiring in the next 7 days, soonest first' is a normal query. Ask it in English and nlqdb compiles the `WHERE` + `ORDER BY`, runs it, and shows the SQL. A JSON blob or vector store has no such grain to filter or sort on.",
      },
      {
        q: "What does a DIY retention cron cost me later?",
        a: "The `DELETE` statement is the easy part. The expensive part is scheduling it reliably, isolating one failed run so it doesn't wedge the rest, and remembering to filter expired-but-not-yet-deleted rows out of every read path. Miss the last one and your agent recalls memory you meant to forget. nlqdb is moving that into the engine so you don't hand-maintain it.",
      },
    ],
    sources: [
      {
        url: "https://www.reddit.com/r/AI_Agents/search/?q=memory+expire",
        label: 'r/AI_Agents — recurring "how do I expire / prune old agent memory" threads.',
      },
      {
        url: "https://hn.algolia.com/?q=agent%20memory",
        label:
          'HN search: "agent memory" — recurring threads on retention and forgetting in agent memory.',
      },
      {
        url: "https://www.postgresql.org/docs/current/functions-datetime.html",
        label:
          "Postgres date/time functions — the `now()` cutoff a `WHERE expires_at < now()` retention query is built on.",
      },
    ],
    related: [
      "best-way-to-store-agent-memory",
      "build-vs-buy-agent-memory",
      "agent-memory-mcp-server",
    ],
  },
  {
    slug: "agent-memory-mcp-server",
    metaTitle: "An MCP server that gives your AI agent memory",
    metaDescription:
      "Point your coding agent at nlqdb's hosted MCP server with one command. Unlike a blob store, it's a real Postgres your agent writes to and queries.",
    persona: "P2 agent builder",
    searchTitle: "Is there an MCP server that gives my AI agent memory?",
    oneLiner:
      "If you want an MCP server that gives your AI agent memory, point your coding agent at nlqdb's hosted one with one command — `claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp`. Unlike a blob-store memory server, it's a real Postgres your agent writes to and queries in English, so 'how many' and 'top N' are SQL, not guesses.",
    painContext:
      "Search 'agent memory MCP server' and you land on a pile of registry entries — most are a thin wrapper over a JSON file or a vector store, exposing `store_memory` / `get_memory` tools that write blobs and return the top-k similar ones. That covers recall. It falls apart the moment you want to count what the agent remembered, group it by user, or see what changed this week — a blob has no grain and a vector store has no query planner, so those answers become the LLM doing arithmetic over a list.",
    demoGoal: "count of remembered items grouped by kind, most first",
    demoWhy:
      "The question a blob-store memory server can't answer — group what the agent remembered by kind and count each — is one GROUP BY when memory is typed rows in a real database.",
    howNlqdbAnswers: [
      "One command — `claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp` — points Claude Code, Cursor, or Codex at nlqdb's hosted MCP server.",
      "The `nlqdb_query` tool provisions a real Postgres from the agent's first English goal — no connection string, no schema, no separate create call.",
      "Because memory is typed rows, `GROUP BY`, top-N, and per-period rollups run as SQL — the aggregates a blob or vector-store memory server can't.",
      "Every answer returns the rows plus the compiled SQL, and tenant isolation is a fail-closed RLS policy in the engine, not a `WHERE` you remember.",
    ],
    whatItDoesnt: [
      "`npx -y @nlqdb/mcp` runs beside your agent, but it still talks to nlqdb's hosted API — the database and the engine are ours, not yours. A self-hostable FSL-1.1 container is on the roadmap, not shippable today.",
      "The dedicated `nlqdb_remember` verb and the opinionated `agent_memory_v1` schema (facts/episodes/entities) are live but signed-in only — anonymous callers stay on `nlqdb_query` provisioning and querying a database, and memory writes reject anonymous and publishable-key credentials.",
      "No native vector search — nlqdb is Postgres-first; if what you need from a memory server is unstructured similarity recall over chat-text, that's Mem0 or pgvector's job, and nlqdb composes with it.",
    ],
    faqs: [
      {
        q: "Is there an MCP server that gives my AI agent memory?",
        a: "Yes — nlqdb's hosted MCP server. Run one command (`claude mcp add --transport http nlqdb https://mcp.nlqdb.com/mcp`) and your coding agent gets a real hosted Postgres via the `nlqdb_query` tool: it provisions the database from the first English goal, then reads and writes it in English with the SQL shown. It's memory you can aggregate over, not just a blob store.",
      },
      {
        q: "How is this different from a memory MCP server that stores and retrieves memories?",
        a: "Most 'memory' MCP servers wrap a JSON file or a vector store: `store_memory` writes a blob, `get_memory` returns the top-k similar ones. That's recall. nlqdb stores memory as typed rows in Postgres, so on top of recall you can `GROUP BY`, count, and roll up — 'the 5 things this agent remembers most' is a query, not the LLM adding up search hits.",
      },
      {
        q: "Which coding agents and MCP hosts can install the nlqdb memory server?",
        a: "Any host that speaks MCP. Cursor and VS Code install from a one-click link, Claude Code from one command, and Codex from a config-file line (all sourced from the host descriptors in `mcp-install.ts`); Claude Desktop, Windsurf, and Zed connect via their custom-connector settings. The hosted server at `mcp.nlqdb.com/mcp` needs one browser approval; where nobody can give it (CI, unattended agents), `npx -y @nlqdb/mcp` plus an `sk_mcp_` MCP key runs the same tools locally, no browser.",
      },
      {
        q: "Do I get dedicated remember and recall tools, or just query?",
        a: "Both. A dedicated `nlqdb_remember` verb and the opinionated `agent_memory_v1` schema (facts, episodes, entities with per-agent isolation and TTL) are live for signed-in accounts, and `nlqdb_query` both provisions a database and answers over it in English. Anonymous sessions stay on `nlqdb_query` — memory writes require a signed-in credential.",
      },
    ],
    sources: [
      {
        url: "https://github.com/modelcontextprotocol/servers",
        label:
          "Model Context Protocol server registry — the 'memory MCP server' listings a search for one lands on.",
      },
      {
        url: "https://www.reddit.com/r/mcp/search/?q=memory",
        label: 'r/mcp — recurring "memory MCP server" / "give my agent memory" threads.',
      },
      {
        url: "https://hn.algolia.com/?q=mcp%20memory",
        label: 'HN search: "mcp memory" — discussion on memory servers for AI agents.',
      },
    ],
    related: [
      "best-way-to-store-agent-memory",
      "build-vs-buy-agent-memory",
      "expire-old-agent-memory",
    ],
  },
  {
    slug: "postgres-find-missing-indexes",
    persona: "P4 backend engineer",
    metaDescription:
      "Rank pg_stat_statements by total time, EXPLAIN each for a selective Seq Scan, list unindexed foreign keys — or attach nlqdb to find, build and verify them.",
    searchTitle: "How do I find missing indexes in Postgres?",
    oneLiner:
      "Rank `pg_stat_statements` by total time and `EXPLAIN` the top queries: a `Seq Scan` whose `Filter` keeps few rows of a big table is a missing index. So is a foreign key no index leads with. Or run `nlq attach`: nlqdb makes both checks, proposes each `CREATE INDEX CONCURRENTLY`, and measures it after.",
    painContext:
      "Postgres never says an index is missing. `pg_stat_user_tables` counts sequential scans but not which query ran them, `pg_stat_statements` ranks queries but keeps no plans, and every 'missing index' script you find is a heuristic you rerun by hand. Then comes the part nobody automates: build the index without blocking writes, and check days later that the slow query actually got faster.",
    attachCommand:
      'curl -fsSL https://nlqdb.com/install | sh\nexport NLQDB_API_KEY=sk_live_... # from nlqdb.com/app/keys\necho "$DATABASE_URL" | nlq attach',
    demoWhy:
      "Attach reads the catalog, so unindexed foreign keys come back as proposals in seconds; the workload's missing indexes follow after one day of traffic.",
    howNlqdbAnswers: [
      "`nlq attach` reads the catalog and proposes an index for every foreign key no index leads with — seconds after attach, no extension needed.",
      "With `pg_stat_statements` on Postgres 16+, it diffs a 24-hour window and plans each hot query with `EXPLAIN (GENERIC_PLAN)`, never executing it.",
      "A selective sequential-scanned filter becomes one `CREATE INDEX CONCURRENTLY` proposal with its `DROP INDEX` inverse; `nlq apply <id>` builds it without blocking writes.",
      "72 hours later it re-reads that query's counters; a p95 estimate over 10 % worse, beyond its noise, runs the inverse; no action from you.",
    ],
    whatItDoesnt: [
      "No exact p95 — `pg_stat_statements` keeps no percentiles, so nlqdb estimates p95 as mean + 1.65 σ over the window and labels it an estimate everywhere.",
      "No index for a partitioned parent, a `LIKE` or full-text filter, or an expression — the proposals cover btree equality filters plus at most one range column today.",
      "No anonymous attach — your connection string is a credential, so attach needs a signed-in account; it is sealed server-side and never printed back.",
    ],
    faqs: [
      {
        q: "How do I find missing indexes in Postgres?",
        a: "Start from `pg_stat_statements`, ordered by `total_exec_time`. `EXPLAIN` each top query: a `Seq Scan` on a large table whose `Filter` removes most rows is the classic missing index. Then check every foreign key for an index whose leading columns match it — joins and cascading deletes on an unindexed key scan the whole referencing table.",
      },
      {
        q: "Is a high seq_scan count in pg_stat_user_tables a missing index?",
        a: "Not by itself. Small tables are cheaper to scan than to index, and an unselective filter scans either way. A missing index is a scan of many rows that a filter then throws away — which is why nlqdb judges each query by its rows per call, not the table's scan count.",
      },
      {
        q: "Does nlqdb run my queries or change my database to find indexes?",
        a: "No. It reads the catalog and `pg_stat_statements`, and plans queries with `EXPLAIN (GENERIC_PLAN)` without executing them. Nothing changes until you apply a proposal, and every proposal carries the `DROP INDEX` that undoes it.",
      },
      {
        q: "What does an applied index look like on a real database?",
        a: "On the first real app Postgres nlqdb attached, its one workload proposal indexed a range lookup that scanned its whole table to return 0.01 % of it per call. Before: mean 7.7 ms, p95 estimate 65.2 ms. After 72 hours: mean 0.3 ms, p95 estimate 1.7 ms — so verify kept it.",
      },
    ],
    sources: [
      {
        url: "https://www.postgresql.org/docs/current/pgstatstatements.html",
        label:
          "Postgres docs: `pg_stat_statements` — the per-query counters a missing-index hunt starts from.",
      },
      {
        url: "https://www.reddit.com/r/PostgreSQL/search/?q=missing+index",
        label: 'r/PostgreSQL — recurring "how do I find missing indexes" threads.',
      },
      {
        url: "https://dba.stackexchange.com/questions/tagged/index-tuning+postgresql",
        label:
          "DBA Stack Exchange: postgresql + index-tuning — the standing Q&A on which index a query needs.",
      },
    ],
    related: ["postgres-slow-query-which-index", "reduce-cloudflare-d1-rows-read"],
  },
  {
    slug: "reduce-cloudflare-d1-rows-read",
    persona: "P4 backend engineer",
    metaDescription:
      "Sort wrangler d1 insights by reads, EXPLAIN QUERY PLAN the top query, index the scanned filter — or attach nlqdb to propose, apply and verify each index.",
    searchTitle: "How do I reduce rows read in Cloudflare D1?",
    oneLiner:
      "Run `wrangler d1 insights <db> --sort-by=reads`, then `EXPLAIN QUERY PLAN` the top query: a `SCAN` of a table it filters is the rows you pay for. `CREATE INDEX` on the filter's columns, then `PRAGMA optimize`. Or run `nlq attach --database-id`: nlqdb finds those scans, proposes each index and measures rows read after.",
    painContext:
      "D1 bills every row a query reads, not the rows it returns, so one unindexed lookup on a 5,000-row table costs 5,000 reads a call. Query insights rank the heavy texts, but none says which index would fix them, and none tells you days later whether the index you added cut the reads or only added writes.",
    attachCommand:
      "curl -fsSL https://nlqdb.com/install | sh\nexport NLQDB_API_KEY=sk_live_... # from nlqdb.com/app/keys\nexport CLOUDFLARE_API_TOKEN=... # D1 Read + Account Analytics Read; D1 Edit to apply\nnlq attach --database-id <uuid> --account-id <id>",
    demoWhy:
      "Attach reads the catalog, so unindexed foreign keys come back as proposals in seconds; the heavy scans in your query insights follow within the hour.",
    howNlqdbAnswers: [
      "`nlq attach --database-id` reads the catalog and proposes an index for every foreign key no index leads with — seconds after attach.",
      "It runs `EXPLAIN QUERY PLAN` on each heavy text in 24 h of query insights that returns at most 5 % of its rows read.",
      "A `SCAN` filtered by equality becomes one `CREATE INDEX` proposal with its `DROP INDEX` inverse; `nlq apply <id>` builds it and runs `PRAGMA optimize`.",
      "72 hours later it compares rows read per run and mean time; either over 10 % worse runs the inverse, with no action from you.",
    ],
    whatItDoesnt: [
      "No p95 — D1's analytics keep no percentiles, so nlqdb judges an index on rows read per run and mean time, never a latency percentile.",
      "No fix for an aggregate or a `COUNT(*)` over a whole table — an index can't make those read fewer rows, so nlqdb proposes nothing for them.",
      "No anonymous attach — the Cloudflare token is a credential, so attach needs a signed-in account; it is sealed server-side and never printed back.",
    ],
    faqs: [
      {
        q: "How do I reduce rows read in Cloudflare D1?",
        a: "Find the heavy queries with `wrangler d1 insights <db> --sort-by=reads` or each result's `meta.rows_read`. `EXPLAIN QUERY PLAN` the worst: `SCAN` reads the whole table, `SEARCH ... USING INDEX` reads only matching rows. Index the columns the scanned query filters on, run `PRAGMA optimize`, and re-read its rows read per call.",
      },
      {
        q: "Does adding an index in D1 cost rows written?",
        a: "Yes. Every insert, and every update that touches an indexed column, also writes the index, so an index trades rows written for rows read. It pays on a table read far more than written — which is why nlqdb's verify also compares rows read per run after the apply and reverts an index that made things worse.",
      },
      {
        q: "Does nlqdb run my queries or change my D1 database to find indexes?",
        a: "No. It reads the catalog and D1's query insights, and plans texts with `EXPLAIN QUERY PLAN` without executing them. Nothing changes until you apply a proposal, and every proposal carries the `DROP INDEX` that undoes it.",
      },
      {
        q: "What does an applied D1 index look like?",
        a: "On a test D1, a lookup by `user_id` with no index read 5,000 rows a call; after nlqdb applied its proposed index it read 51. On a second, a lookup by `title` went from 4,999 rows read per run to 1, and the verify job kept the index with no caller.",
      },
    ],
    sources: [
      {
        url: "https://developers.cloudflare.com/d1/best-practices/use-indexes/",
        label:
          "Cloudflare docs: D1 bills rows read, not rows returned — use indexes, `EXPLAIN QUERY PLAN`, then `PRAGMA optimize`.",
      },
      {
        url: "https://developers.cloudflare.com/d1/observability/metrics-analytics/",
        label:
          "Cloudflare docs: D1 query insights — `wrangler d1 insights --sort-by=reads` and `queryEfficiency`.",
      },
      {
        url: "https://community.cloudflare.com/search?q=d1%20rows%20read",
        label: 'Cloudflare Community — recurring "D1 rows read too high" threads.',
      },
    ],
    related: ["postgres-find-missing-indexes", "postgres-slow-query-which-index"],
  },
  {
    slug: "postgres-slow-query-which-index",
    persona: "P4 backend engineer",
    metaDescription:
      "EXPLAIN (ANALYZE, BUFFERS) the slow query, index a Seq Scan's filter — equality columns first, range last — or attach nlqdb to propose and verify it.",
    searchTitle: "Which index does my slow Postgres query need?",
    oneLiner:
      "Run `EXPLAIN (ANALYZE, BUFFERS)` on it. A `Seq Scan` whose `Rows Removed by Filter` dwarfs the rows it keeps needs a btree on the filter's columns: the `=` columns first, one range column last. Build it with `CREATE INDEX CONCURRENTLY`. Or run `nlq attach`: nlqdb plans your hot queries, proposes that index and measures each after.",
    painContext:
      "`EXPLAIN` shows the `Seq Scan` but not the index that would end it. A composite index in the wrong column order is one the planner skips, an index on every column slows every write, and an unselective filter is faster scanned anyway. Then the index still has to be built without locking the table, and checked days later against the query it was for.",
    attachCommand:
      'curl -fsSL https://nlqdb.com/install | sh\nexport NLQDB_API_KEY=sk_live_... # from nlqdb.com/app/keys\necho "$DATABASE_URL" | nlq attach',
    demoWhy:
      "Attach plans your hot queries the way you would by hand, with `EXPLAIN` and without running them, and turns each selective scan into one index proposal after a day of traffic.",
    howNlqdbAnswers: [
      "With `pg_stat_statements` on Postgres 16+, it diffs a 24-hour window and plans each hot query with `EXPLAIN (GENERIC_PLAN)`, never executing it.",
      "A sequential scan whose filter keeps at most 5 % of the table's rows becomes a candidate; an unselective filter is left to its scan.",
      "It orders the key for you: `=` and `= ANY` columns first, one range column last; a filter an index already leads with is skipped.",
      "`nlq apply <id>` runs `CREATE INDEX CONCURRENTLY`; 72 hours later a p95 estimate over 10 % worse, beyond its noise, runs its `DROP INDEX` inverse.",
    ],
    whatItDoesnt: [
      "No `EXPLAIN ANALYZE` — nlqdb never runs your query, so it judges selectivity from the generic plan and, for a range bound by a parameter, the rows each call returned.",
      "No index for an `OR`, a `LIKE` or full-text filter, an expression, two range columns or a partitioned parent — btree equality filters plus one range column only.",
      "No covering (`INCLUDE`), partial or sort-order index — a proposal keys on the filter's columns, never on `ORDER BY` or the selected ones.",
    ],
    faqs: [
      {
        q: "Which index does my slow Postgres query need?",
        a: "Run `EXPLAIN (ANALYZE, BUFFERS)`. A `Seq Scan` whose `Rows Removed by Filter` is most of the table wants a btree on the filter's columns. Put the columns compared with `=` first and at most one range column (`<`, `>`, `BETWEEN`) last: equality on the leading keys plus a range on the next one is a single contiguous slice of the index.",
      },
      {
        q: "Does column order matter in a Postgres composite index?",
        a: "Yes. A btree on `(account_id, created_at)` serves `WHERE account_id = $1 AND created_at > $2` as one index range, but a query that filters only `created_at` can't use its leading key and reads far more of it. Lead with the columns your queries filter by equality; end with the one they filter by range.",
      },
      {
        q: "Why is Postgres not using my index?",
        a: "Most often the filter isn't selective: when a query returns a large share of the table, a sequential scan is cheaper and the planner is right to choose it. Otherwise look for a function or cast on the column (`lower(email)` needs an expression index), a leading index column the query never filters, or stale statistics — run `ANALYZE`.",
      },
      {
        q: "What does an applied index look like on a real database?",
        a: "On the first real app Postgres nlqdb attached, a range lookup scanned a ~10,200-row table to return 0.01 % of it per call. nlqdb proposed an index on the range column; after 72 hours the query's mean fell from 7.7 ms to 0.3 ms and its p95 estimate from 65.2 ms to 1.7 ms, so verify kept it.",
      },
    ],
    sources: [
      {
        url: "https://www.postgresql.org/docs/current/indexes-multicolumn.html",
        label:
          "Postgres docs: multicolumn indexes — equality on the leading columns plus one inequality on the next bound the part of the index scanned.",
      },
      {
        url: "https://www.postgresql.org/docs/current/using-explain.html",
        label:
          "Postgres docs: Using `EXPLAIN` — reading `Seq Scan`, `Rows Removed by Filter` and `BUFFERS`.",
      },
      {
        url: "https://dba.stackexchange.com/questions/tagged/postgresql+index",
        label:
          "DBA Stack Exchange: postgresql + index — the standing Q&A on why a query ignores or needs an index.",
      },
    ],
    related: ["postgres-find-missing-indexes", "reduce-cloudflare-d1-rows-read"],
  },
];

export function solveBySlug(slug: string): SolveEntry | undefined {
  return SOLVE_ENTRIES.find((s) => s.slug === slug);
}

// Resolve an entry's hand-curated `related` slugs to their entries, dropping
// any that don't resolve (solve.test.ts fails the build if one doesn't, so this
// is defensive). Entries with no curated list fall back to a ring over their
// persona cluster, so no solve page is left with the `/solve/` index as its
// only inbound link.
export function relatedSolveEntries(entry: SolveEntry): SolveEntry[] {
  if (!entry.related) {
    // Ring over the entries that also rely on the fallback, so each of them
    // receives exactly three inbound links (curated entries emit none here).
    const uncurated = SOLVE_ENTRIES.filter((s) => !s.related);
    const { persona } = entry;
    const cluster = uncurated.filter((s) => s.persona === persona);
    return ringNeighbours(cluster, uncurated, entry, 3);
  }
  return entry.related
    .map((slug) => solveBySlug(slug))
    .filter((s): s is SolveEntry => s !== undefined);
}
