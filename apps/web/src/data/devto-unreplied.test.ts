import { describe, expect, test } from "bun:test";
import { unreplied } from "../../../../scripts/syndicate-devto.ts";

type C = Parameters<typeof unreplied>[0][number];
const c = (id: string, username: string | undefined, children: C[] = []): C => ({
  id_code: id,
  created_at: "2026-01-01T00:00:00Z",
  body_html: "",
  user: username === undefined ? {} : { username },
  children,
});

describe("unreplied", () => {
  test("lists others' comments with no reply from us beneath them, skipping deleted ones", () => {
    const threads = [
      c("a", "x"),
      c("b", "x", [c("bb", "me")]),
      c("c", "x", [c("cc", "y", [c("ccc", "me")])]),
      c("d", "me", [c("dd", "z")]),
      c("e", undefined, [c("ee", "w")]),
    ];
    expect(unreplied(threads, "me").map((k) => k.id_code)).toEqual(["a", "dd", "ee"]);
  });
});
