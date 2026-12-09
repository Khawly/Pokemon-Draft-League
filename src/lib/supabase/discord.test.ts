/*
 * Unit tests for the pure Discord helpers.
 *
 * The Supabase provider payload has changed field names over time, so the id
 * and username extraction is covered against the shapes seen in auth.users and
 * against a profile row before and after linking.
 */
import type { UserIdentity } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import {
  connectionFromProfile,
  discordIdentityFromUser,
  discordUsername,
} from "@/lib/supabase/discord";

/** Builds a linked identity with a Discord provider payload. */
function identity(
  identityData: Record<string, unknown>,
  identityId = "123456789",
): UserIdentity {
  return {
    id: "auth-identity",
    user_id: "user-1",
    identity_id: identityId,
    provider: "discord",
    identity_data: identityData,
  };
}

describe("discordIdentityFromUser", () => {
  it("returns null when the user has no Discord identity", () => {
    expect(discordIdentityFromUser(null)).toBeNull();
    expect(discordIdentityFromUser({ identities: [] })).toBeNull();
    expect(
      discordIdentityFromUser({
        identities: [{ ...identity({}), provider: "github" }],
      }),
    ).toBeNull();
  });

  it("reads the id and username from a linked Discord identity", () => {
    expect(
      discordIdentityFromUser({
        identities: [identity({ username: "khawly" }, "987654321")],
      }),
    ).toEqual({ id: "987654321", username: "khawly" });
  });

  it("falls back to provider_id and user_name on older payloads", () => {
    expect(
      discordIdentityFromUser({
        identities: [
          identity({ provider_id: "111", user_name: "old-name" }, ""),
        ],
      }),
    ).toEqual({ id: "111", username: "old-name" });
  });

  it("falls back to sub when identity_id and provider_id are absent", () => {
    expect(
      discordIdentityFromUser({
        identities: [identity({ sub: "222" }, "")],
      }),
    ).toEqual({ id: "222", username: null });
  });

  it("ignores an internal identity UUID instead of storing it as the Discord id", () => {
    expect(
      discordIdentityFromUser({
        identities: [
          identity({}, "a1b2c3d4-e5f6-7890-abcd-ef1234567890"),
        ],
      }),
    ).toBeNull();
  });
});

describe("discordUsername", () => {
  it("prefers the current username field", () => {
    expect(
      discordUsername(
        identity({
          username: "current",
          user_name: "legacy",
          global_name: "Display",
        }),
      ),
    ).toBe("current");
  });

  it("prefers the modern handle over the legacy discriminated name", () => {
    expect(
      discordUsername(
        identity({
          full_name: "khawly",
          name: "khawly#0",
          custom_claims: { global_name: "Display Name" },
        }),
      ),
    ).toBe("khawly");
  });

  it("strips a legacy discriminator when only the name field is present", () => {
    expect(discordUsername(identity({ name: "khawly#0" }))).toBe("khawly");
    expect(discordUsername(identity({ name: "khawly#1234" }))).toBe("khawly");
  });

  it("falls back to the custom global name", () => {
    expect(
      discordUsername(
        identity({ custom_claims: { global_name: "Display Name" } }),
      ),
    ).toBe("Display Name");
  });

  it("ignores blank values", () => {
    expect(
      discordUsername(identity({ username: "  ", name: "Display Name" })),
    ).toBe("Display Name");
  });

  it("returns null when no name is present", () => {
    expect(discordUsername(identity({}))).toBeNull();
  });
});

describe("connectionFromProfile", () => {
  it("reports a linked, enabled account", () => {
    expect(
      connectionFromProfile({
        discord_user_id: "123",
        discord_username: " khawly ",
        discord_dm_enabled: true,
        discord_dm_error: null,
      }),
    ).toEqual({
      connected: true,
      username: "khawly",
      dmEnabled: true,
      dmError: null,
    });
  });

  it("defaults DMs on when the column is null", () => {
    expect(
      connectionFromProfile({
        discord_user_id: "123",
        discord_username: null,
        discord_dm_enabled: null,
        discord_dm_error: null,
      }).dmEnabled,
    ).toBe(true);
  });

  it("hides a stale error once the account is unlinked", () => {
    expect(
      connectionFromProfile({
        discord_user_id: null,
        discord_username: "khawly",
        discord_dm_enabled: false,
        discord_dm_error: "Join the server.",
      }),
    ).toEqual({
      connected: false,
      username: null,
      dmEnabled: false,
      dmError: null,
    });
  });

  it("treats a blank id as not connected", () => {
    expect(
      connectionFromProfile({
        discord_user_id: " ",
        discord_username: "khawly",
        discord_dm_enabled: true,
        discord_dm_error: null,
      }).connected,
    ).toBe(false);
  });
});
