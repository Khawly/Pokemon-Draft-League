/*
 * Tests for the backup command helpers.
 *
 * `supabase db query --output json` writes status lines to stdout when it has
 * no terminal, which is exactly the situation inside GitHub Actions, and error
 * messages must never echo the pooler URL's password.
 */
import { describe, expect, it } from "vitest";
import { parseSupabaseJson, redactSecrets } from "./config.mjs";

describe("redactSecrets", () => {
  it("hides the credentials in a pooler URL", () => {
    expect(
      redactSecrets(
        "--remote=postgresql://postgres.abc:super-secret@aws-0-us-east-2.pooler.supabase.com:5432/postgres",
      ),
    ).toBe(
      "--remote=postgresql://***@aws-0-us-east-2.pooler.supabase.com:5432/postgres",
    );
  });

  it("leaves text without a connection URL alone", () => {
    expect(redactSecrets("supabase db dump failed")).toBe(
      "supabase db dump failed",
    );
  });
});

describe("parseSupabaseJson", () => {
  it("parses a clean document", () => {
    expect(parseSupabaseJson('{"rows":[{"ok":1}]}')).toEqual({
      rows: [{ ok: 1 }],
    });
  });

  it("ignores a leading status line", () => {
    const stdout = 'Initialising login role...\n{"rows":[{"ok":1}]}';
    expect(parseSupabaseJson(stdout)).toEqual({ rows: [{ ok: 1 }] });
  });

  it("skips a leading agent event and returns the query result", () => {
    const stdout =
      '{"target":{"kind":"linked","project_ref":"abc"}}\n{"rows":[{"ok":1}]}';
    expect(parseSupabaseJson(stdout)).toEqual({ rows: [{ ok: 1 }] });
  });

  it("returns a bare array of rows", () => {
    const stdout = '[{"result":{"rowCounts":{}}}]';
    expect(parseSupabaseJson(stdout)).toEqual([{ result: { rowCounts: {} } }]);
  });

  it("returns a bare array that is followed by status output", () => {
    const stdout =
      '[{"result":{"rowCounts":{}}}]\nA new version of Supabase CLI is available';
    expect(parseSupabaseJson(stdout)).toEqual([{ result: { rowCounts: {} } }]);
  });

  it("prefers the envelope over an earlier event", () => {
    const stdout =
      '[{"event":"start"}]\n{"rows":[{"ok":1}]}\n{"event":"done"}';
    expect(parseSupabaseJson(stdout)).toEqual({ rows: [{ ok: 1 }] });
  });

  it("ignores trailing status output", () => {
    const stdout =
      '{"rows":[{"ok":1}]}\nA new version of Supabase CLI is available: v3.5.0';
    expect(parseSupabaseJson(stdout)).toEqual({ rows: [{ ok: 1 }] });
  });

  it("still finds the result when an event follows it", () => {
    const stdout = '{"rows":[{"ok":1}]}\n{"done":true}';
    expect(parseSupabaseJson(stdout)).toEqual({ rows: [{ ok: 1 }] });
  });

  it("keeps braces that appear inside strings", () => {
    const stdout =
      'log line\n{"rows":[{"name":"a } b { c","nested":{"x":1}}]}\ntrailing';
    expect(parseSupabaseJson(stdout)).toEqual({
      rows: [{ name: "a } b { c", nested: { x: 1 } }],
    });
  });

  it("rejects output without JSON", () => {
    expect(() => parseSupabaseJson("nothing here")).toThrow(/did not return JSON/);
  });

  it("rejects a truncated document", () => {
    expect(() => parseSupabaseJson('{"rows":[{"ok":1}')).toThrow(
      /incomplete JSON/,
    );
  });
});
