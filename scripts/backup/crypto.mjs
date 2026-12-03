/*
 * Authenticated encryption for the off-site backup payload.
 *
 * Every file is gzipped and sealed with AES-256-GCM before it leaves the
 * machine, so the R2 bucket only ever holds ciphertext. The passphrase is never
 * uploaded: a wrong passphrase fails the GCM tag instead of silently producing
 * a corrupt restore.
 *
 * On-disk layout: magic(8) | salt(16) | iv(12) | tag(16) | ciphertext.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

const MAGIC = "PDLBK001";
const MAGIC_BYTES = Buffer.byteLength(MAGIC, "ascii");
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/*
 * 2^15 is the scrypt cost the backup pipeline can afford per file without
 * slowing a nightly run down; 128 * N * r keeps the working set near 32 MiB.
 */
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** Cipher and KDF parameters recorded in every manifest. */
export const ENCRYPTION_INFO = {
  cipher: "aes-256-gcm",
  kdf: "scrypt",
  scrypt: { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p },
  compression: "gzip",
};

/** Shortest passphrase the backup scripts accept. */
export const MIN_PASSPHRASE_LENGTH = 16;

/**
 * Hashes a buffer with SHA-256 and returns lowercase hex.
 *
 * @param {Buffer} value Bytes to hash.
 * @returns {string} Hex digest used for integrity checks in the manifest.
 */
export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Gzips and encrypts one file for storage in R2.
 *
 * @param {Buffer} plain Unencrypted file contents.
 * @param {string} passphrase Shared backup passphrase.
 * @returns {Buffer} Self-describing encrypted payload.
 */
export function sealFile(plain, passphrase) {
  const compressed = gzipSync(plain, { level: 9 });
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = scryptSync(passphrase, salt, KEY_BYTES, SCRYPT);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);

  return Buffer.concat([
    Buffer.from(MAGIC, "ascii"),
    salt,
    iv,
    cipher.getAuthTag(),
    ciphertext,
  ]);
}

/**
 * Decrypts a payload produced by {@link sealFile}.
 *
 * @param {Buffer} payload Encrypted file contents.
 * @param {string} passphrase Shared backup passphrase.
 * @returns {Buffer} Original unencrypted contents.
 * @throws When the header is malformed, the passphrase is wrong, or the
 *   ciphertext was modified in transit.
 */
export function openFile(payload, passphrase) {
  const headerBytes = MAGIC_BYTES + SALT_BYTES + IV_BYTES + TAG_BYTES;

  if (payload.length < headerBytes) {
    throw new Error("backup file is truncated");
  }

  if (payload.subarray(0, MAGIC_BYTES).toString("ascii") !== MAGIC) {
    throw new Error("file is not a Pokemon Draft League backup");
  }

  let offset = MAGIC_BYTES;
  const salt = payload.subarray(offset, (offset += SALT_BYTES));
  const iv = payload.subarray(offset, (offset += IV_BYTES));
  const tag = payload.subarray(offset, (offset += TAG_BYTES));
  const ciphertext = payload.subarray(offset);

  const key = scryptSync(passphrase, salt, KEY_BYTES, SCRYPT);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);

  let compressed;
  try {
    compressed = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
  } catch {
    throw new Error(
      "backup file could not be decrypted: wrong passphrase or corrupted data",
    );
  }

  return gunzipSync(compressed);
}
