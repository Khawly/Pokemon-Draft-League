/*
 * Minimal Cloudflare R2 client for the backup scripts.
 *
 * R2 speaks the S3 API, so `aws4fetch` handles SigV4 signing and this module
 * only wraps the four calls the pipeline needs: list, put, get, and batched
 * delete. It also exports the free-plan allowances the backup script budgets
 * against.
 */
import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";

/** Cloudflare R2 free plan allowances, per calendar month. */
export const R2_FREE_TIER = {
  storageBytes: 10 * 1024 ** 3,
  classAOperations: 1_000_000,
  classBOperations: 10_000_000,
};

const LIST_PAGE_SIZE = 1000;
const DELETE_BATCH_SIZE = 1000;

/**
 * Creates a client bound to one bucket in an R2 account.
 *
 * @param {object} config Connection details.
 * @param {string} config.accountId Cloudflare account id that owns the bucket.
 * @param {string} config.accessKeyId R2 API token access key id.
 * @param {string} config.secretAccessKey R2 API token secret.
 * @param {string} config.bucket Bucket name.
 * @returns {object} List, put, get, and delete helpers.
 */
export function createR2Client({
  accountId,
  accessKeyId,
  secretAccessKey,
  bucket,
}) {
  const client = new AwsClient({
    accessKeyId,
    secretAccessKey,
    service: "s3",
    region: "auto",
  });
  const endpoint = `https://${accountId}.r2.cloudflarestorage.com/${encodeURIComponent(bucket)}`;

  /** Sends a signed request and turns a non-2xx response into a readable error. */
  async function request(suffix, init = {}) {
    const response = await client.fetch(`${endpoint}${suffix}`, init);

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(
        `R2 ${init.method ?? "GET"} ${suffix} failed (${response.status}): ${detail}`,
      );
    }

    return response;
  }

  /**
   * Lists every object under a prefix, following continuation tokens.
   *
   * @param {string} prefix Key prefix, usually `backups/`.
   * @returns {Promise<Array<{ key: string, size: number, lastModified: string | null }>>}
   */
  async function list(prefix) {
    const objects = [];
    let token;

    do {
      const params = new URLSearchParams({
        "list-type": "2",
        prefix,
        "max-keys": String(LIST_PAGE_SIZE),
      });
      if (token) {
        params.set("continuation-token", token);
      }

      const body = await (await request(`?${params}`)).text();

      for (const block of body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        objects.push({
          key: readTag(block[1], "Key") ?? "",
          size: Number(readTag(block[1], "Size") ?? 0),
          lastModified: readTag(block[1], "LastModified"),
        });
      }

      token = /<IsTruncated>true<\/IsTruncated>/i.test(body)
        ? (readTag(body, "NextContinuationToken") ?? undefined)
        : undefined;
    } while (token);

    return objects;
  }

  /**
   * Uploads one object.
   *
   * @param {string} key Destination key.
   * @param {Buffer} body Ciphertext or manifest bytes.
   * @param {string} [contentType] MIME type stored alongside the object.
   */
  async function put(key, body, contentType = "application/octet-stream") {
    await request(`/${encodeKey(key)}`, {
      method: "PUT",
      body,
      headers: {
        "content-type": contentType,
        "cache-control": "no-store",
      },
    });
  }

  /**
   * Downloads one object.
   *
   * @param {string} key Object key.
   * @returns {Promise<Buffer>} Raw bytes.
   */
  async function get(key) {
    const response = await request(`/${encodeKey(key)}`);
    return Buffer.from(await response.arrayBuffer());
  }

  /**
   * Deletes objects in S3 batches of 1000, which is one Class A operation each.
   *
   * @param {string[]} keys Object keys to remove.
   * @returns {Promise<{ deleted: number, errors: Array<{ key: string, code: string | null, message: string | null }> }>}
   */
  async function deleteMany(keys) {
    let deleted = 0;
    const errors = [];

    for (let index = 0; index < keys.length; index += DELETE_BATCH_SIZE) {
      const batch = keys.slice(index, index + DELETE_BATCH_SIZE);
      const xml = [
        "<Delete>",
        "<Quiet>false</Quiet>",
        ...batch.map((key) => `<Object><Key>${escapeXml(key)}</Key></Object>`),
        "</Delete>",
      ].join("");

      // S3 and R2 require Content-MD5 on DeleteObjects to reject corrupted bodies.
      const md5 = createHash("md5").update(xml).digest("base64");
      const body = await (
        await request("?delete", {
          method: "POST",
          body: xml,
          headers: {
            "content-type": "application/xml",
            "content-md5": md5,
          },
        })
      ).text();

      deleted += [...body.matchAll(/<Deleted>/g)].length;

      for (const block of body.matchAll(/<Error>([\s\S]*?)<\/Error>/g)) {
        errors.push({
          key: readTag(block[1], "Key") ?? "",
          code: readTag(block[1], "Code"),
          message: readTag(block[1], "Message"),
        });
      }
    }

    return { deleted, errors };
  }

  /**
   * Reports whether credentials can reach the bucket.
   *
   * @returns {Promise<void>} Resolves when R2 answers the list call.
   */
  async function checkAccess() {
    await list("__access_check__/");
  }

  return { list, put, get, deleteMany, checkAccess };
}

/**
 * Percent-encodes each path segment, leaving the separators intact.
 *
 * Backup keys are already restricted to `[A-Za-z0-9._-]`, so this is mostly a
 * guard against future callers.
 *
 * @param {string} key Object key.
 * @returns {string} Encoded key safe to append to the endpoint URL.
 */
function encodeKey(key) {
  return key.split("/").map(encodeURIComponent).join("/");
}

/** Reads the text of the first matching XML element, decoding entities. */
function readTag(xml, name) {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? decodeXml(match[1]) : null;
}

/** Turns the five XML entities S3 emits back into characters. */
function decodeXml(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&amp;/g, "&");
}

/** Escapes a key for the DeleteObjects request body. */
function escapeXml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
