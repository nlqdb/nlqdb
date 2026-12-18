import { setDefaultTimeout } from "bun:test";

// Every SQLite read spawns a child `bun` (score.ts::runSqlBounded, SK-QUAL-021);
// a cold CI runner took 3.5–6 s per spawn and broke Bun's 5 s default (run 351).
setDefaultTimeout(20_000);
