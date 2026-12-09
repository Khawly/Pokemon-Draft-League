/*
 * Tests for crown matching: which members are crowned, and the honor label a member gets.
 */
import { describe, expect, it } from "vitest";

import { crownKeys, isCrownedMember, memberHonor, NO_CROWN } from "./champion-crown";

describe("isCrownedMember", () => {
  const crown = crownKeys({
    crownedUserIds: ["winner-id"],
    crownedNames: ["Test Bot 5"],
  });

  it("crowns the champion by id", () => {
    expect(isCrownedMember(crown, "winner-id", "Anything")).toBe(true);
  });

  it("crowns a surface that only has the champion's name", () => {
    // Most places a name is rendered have no member id, and this is what reaches them.
    expect(isCrownedMember(crown, null, "Test Bot 5")).toBe(true);
    expect(isCrownedMember(crown, undefined, "  test bot 5  ")).toBe(true);
  });

  it("does not crown somebody else", () => {
    expect(isCrownedMember(crown, "other-id", "Test Bot 6")).toBe(false);
    expect(isCrownedMember(crown, null, "Test Bot 6")).toBe(false);
  });

  it("trusts the id over the name", () => {
    // A namesake must not inherit the title. With an id in hand the name is not consulted,
    // so a non-champion who shares the champion's display name stays uncrowned.
    expect(isCrownedMember(crown, "other-id", "Test Bot 5")).toBe(false);
  });

  it("crowns nobody when nothing is crowned", () => {
    expect(isCrownedMember(NO_CROWN, "winner-id", "Test Bot 5")).toBe(false);
    expect(isCrownedMember(NO_CROWN, null, "Test Bot 5")).toBe(false);
  });

  it("ignores an empty name", () => {
    expect(isCrownedMember(crown, null, "")).toBe(false);
    expect(isCrownedMember(crown, null, "   ")).toBe(false);
    expect(isCrownedMember(crown, null, null)).toBe(false);
  });

  it("drops blank names when building the keys", () => {
    // A crowned member with no display name simply cannot be matched by name, which is the
    // right failure: better no crown than the wrong one.
    const keys = crownKeys({ crownedUserIds: ["id"], crownedNames: ["", "  "] });
    expect(keys.names.size).toBe(0);
    expect(isCrownedMember(keys, "id", null)).toBe(true);
  });
});

describe("memberHonor", () => {
  const honors = crownKeys({
    crownedUserIds: ["champion-id"],
    crownedNames: ["Champion"],
    eliteUserIds: ["elite-id"],
    eliteNames: ["Elite One"],
  });

  it("recognises the champion and an elite finisher by id", () => {
    expect(memberHonor(honors, "champion-id", "Anything")).toBe("champion");
    expect(memberHonor(honors, "elite-id", "Anything")).toBe("elite");
    expect(memberHonor(honors, "other-id", "Anything")).toBeNull();
  });

  it("recognises both by name when no id is available", () => {
    expect(memberHonor(honors, null, "Champion")).toBe("champion");
    expect(memberHonor(honors, null, "  elite one ")).toBe("elite");
  });

  it("gives the champion precedence over an overlapping elite key", () => {
    const overlapping = crownKeys({
      crownedUserIds: ["same-id"],
      crownedNames: ["Same Name"],
      eliteUserIds: ["same-id"],
      eliteNames: ["Same Name"],
    });
    expect(memberHonor(overlapping, "same-id", "Same Name")).toBe("champion");
    expect(memberHonor(overlapping, null, "Same Name")).toBe("champion");
  });

  it("trusts an id over a matching elite name", () => {
    // A namesake must not inherit the E4 badge either.
    expect(memberHonor(honors, "other-id", "Elite One")).toBeNull();
  });

  it("lets the owner replace an earned honor with another preset", () => {
    const titled = crownKeys({
      crownedUserIds: ["champion-id"],
      crownedNames: ["Champion"],
      eliteUserIds: ["elite-id"],
      eliteNames: ["Elite One"],
      titles: [
        { userId: "champion-id", name: "Champion", title: "toilet" },
        { userId: "elite-id", name: "Elite One", title: "champion" },
      ],
    });

    // A stored preset is the owner's correction, so it wins over the automatic one.
    expect(memberHonor(titled, "champion-id", "Champion")).toBe("toilet");
    expect(memberHonor(titled, "elite-id", "Elite One")).toBe("champion");
    expect(memberHonor(titled, null, "Champion")).toBe("toilet");
  });

  it("does not let none suppress an earned honor", () => {
    const cleared = crownKeys({
      crownedUserIds: ["champion-id"],
      crownedNames: ["Champion"],
      eliteUserIds: ["elite-id"],
      eliteNames: ["Elite One"],
      titles: [
        { userId: "champion-id", name: "Champion", title: "none" },
        { userId: "elite-id", name: "Elite One", title: "none" },
      ],
    });

    expect(memberHonor(cleared, "champion-id", "Champion")).toBe("champion");
    expect(memberHonor(cleared, "elite-id", "Elite One")).toBe("elite");
    // The stored value is also keyed by display name, so name-only surfaces agree.
    expect(memberHonor(cleared, null, "Champion")).toBe("champion");
    expect(memberHonor(cleared, null, "Elite One")).toBe("elite");
  });

  it("uses none to clear a manual title when nothing was earned", () => {
    const cleared = crownKeys({
      titles: [{ userId: "member-id", name: "Member", title: "none" }],
    });

    expect(memberHonor(cleared, "member-id", "Member")).toBeNull();
    expect(memberHonor(cleared, null, "Member")).toBeNull();
  });

  it("falls back to a manual title when nothing was earned", () => {
    const titled = crownKeys({
      titles: [{ userId: "member-id", name: "Member", title: "elite" }],
    });

    expect(memberHonor(titled, "member-id", "Member")).toBe("elite");
    expect(memberHonor(titled, null, "Member")).toBe("elite");
  });

  it("matches a manual title by name only when there is no id", () => {
    const titled = crownKeys({
      titles: [{ userId: "winner-id", name: "Winner", title: "champion" }],
    });

    expect(memberHonor(titled, "winner-id", "Someone Else")).toBe("champion");
    expect(memberHonor(titled, null, "  winner ")).toBe("champion");
    // The id is exact: a namesake with another id must not inherit it.
    expect(memberHonor(titled, "other-id", "Winner")).toBeNull();
  });

  it("recognises the previous season's Toilet Bowl winner by id and name", () => {
    const withToilet = crownKeys({
      crownedUserIds: ["champion-id"],
      crownedNames: ["Champion"],
      eliteUserIds: ["elite-id"],
      eliteNames: ["Elite One"],
      toiletUserIds: ["toilet-id"],
      toiletNames: ["Toilet Winner"],
    });

    expect(memberHonor(withToilet, "toilet-id", "Anything")).toBe("toilet");
    expect(memberHonor(withToilet, null, "  toilet winner ")).toBe("toilet");
    // An id is exact, so a namesake with another id does not inherit it.
    expect(memberHonor(withToilet, "other-id", "Toilet Winner")).toBeNull();
  });

  it("gives the Toilet Bowl winner's title precedence over a stored N/A", () => {
    const withToilet = crownKeys({
      toiletUserIds: ["toilet-id"],
      toiletNames: ["Toilet Winner"],
      titles: [{ userId: "toilet-id", name: "Toilet Winner", title: "none" }],
    });

    expect(memberHonor(withToilet, "toilet-id", "Toilet Winner")).toBe("toilet");
    expect(memberHonor(withToilet, null, "Toilet Winner")).toBe("toilet");
  });

  it("gives the champion and E4 precedence over a Toilet Bowl key", () => {
    const overlapping = crownKeys({
      crownedUserIds: ["champion-id"],
      eliteUserIds: ["elite-id"],
      toiletUserIds: ["champion-id", "elite-id"],
    });

    expect(memberHonor(overlapping, "champion-id", null)).toBe("champion");
    expect(memberHonor(overlapping, "elite-id", null)).toBe("elite");
  });


});
