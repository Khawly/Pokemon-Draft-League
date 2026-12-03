/*
 * Tests for the backup envelope.
 *
 * The envelope is the only thing standing between a dump of user data and a
 * public bucket, so the cases covered here are the failures that must not be
 * silent: a wrong passphrase, a truncated file, and a flipped byte.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openFile, sealFile, sha256Hex } from "./crypto.mjs";

const PASSPHRASE = "correct horse battery staple";

describe("sealFile", () => {
  it("round trips arbitrary bytes", () => {
    const plain = randomBytes(4096);
    expect(openFile(sealFile(plain, PASSPHRASE), PASSPHRASE)).toEqual(plain);
  });

  it("round trips text", () => {
    const plain = Buffer.from("INSERT INTO public.leagues VALUES (1, 'Kanto');\n");
    expect(openFile(sealFile(plain, PASSPHRASE), PASSPHRASE).toString()).toBe(
      plain.toString(),
    );
  });

  it("produces a different ciphertext each time", () => {
    const plain = Buffer.from("same input");
    expect(sealFile(plain, PASSPHRASE).equals(sealFile(plain, PASSPHRASE))).toBe(
      false,
    );
  });

  it("rejects a wrong passphrase", () => {
    const sealed = sealFile(Buffer.from("secret"), PASSPHRASE);
    expect(() => openFile(sealed, `${PASSPHRASE}!`)).toThrow(/decrypted/);
  });

  it("rejects a flipped ciphertext byte", () => {
    const sealed = sealFile(randomBytes(256), PASSPHRASE);
    sealed[sealed.length - 1] ^= 0xff;
    expect(() => openFile(sealed, PASSPHRASE)).toThrow(/decrypted/);
  });

  it("rejects a file that is not a backup", () => {
    expect(() => openFile(Buffer.from("definitely not encrypted"), PASSPHRASE)).toThrow(
      /truncated|not a Pokemon Draft League backup/,
    );
  });
});

describe("sha256Hex", () => {
  it("matches the known digest of an empty buffer", () => {
    expect(sha256Hex(Buffer.alloc(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });
});
