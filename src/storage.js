import { AwsClient } from "aws4fetch";

const LIST_PAGE_LIMIT = 1000;
const MAX_LIST_PAGES = 100;

export function readStorageConfig(env) {
  var endpoint = (env.R2_ENDPOINT || "").replace(/\/+$/, "");
  if (!endpoint && env.R2_ACCOUNT_ID) {
    endpoint = "https://" + env.R2_ACCOUNT_ID + ".r2.cloudflarestorage.com";
  }
  if (!endpoint || !env.R2_BUCKET_NAME || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) {
    return null;
  }
  return {
    endpoint: endpoint,
    bucket: env.R2_BUCKET_NAME,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY
  };
}

function makeClient(config) {
  return new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: "auto",
    retries: 1
  });
}

function bucketUrl(config) {
  return config.endpoint + "/" + encodeURIComponent(config.bucket);
}

function objectUrl(config, key) {
  return bucketUrl(config) + "/" + encodeURIComponent(key);
}

export async function presignPut(config, key, contentType, expiresSeconds) {
  const url = new URL(objectUrl(config, key));
  url.searchParams.set("X-Amz-Expires", String(expiresSeconds));
  // Signing Content-Type ties the PUT to the declared MIME type.
  const signed = await makeClient(config).sign(
    new Request(url.toString(), {
      method: "PUT",
      headers: { "Content-Type": contentType }
    }),
    { aws: { signQuery: true, allHeaders: true } }
  );
  return signed.url.toString();
}

export async function presignGet(config, key, filename, expiresSeconds, inline) {
  const url = new URL(objectUrl(config, key));
  url.searchParams.set("X-Amz-Expires", String(expiresSeconds));
  url.searchParams.set(
    "response-content-disposition",
    (inline ? "inline" : "attachment") + '; filename="' + filename + '"'
  );
  const signed = await makeClient(config).sign(new Request(url.toString()), {
    aws: { signQuery: true }
  });
  return signed.url.toString();
}

export async function listObjects(config) {
  const client = makeClient(config);
  const objects = [];
  let token = null;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const url = new URL(bucketUrl(config));
    url.searchParams.set("list-type", "2");
    url.searchParams.set("max-keys", String(LIST_PAGE_LIMIT));
    if (token) {
      url.searchParams.set("continuation-token", token);
    }
    const response = await client.fetch(url.toString(), { method: "GET" });
    if (!response.ok) {
      const detail = (await response.text()).replace(/\s+/g, " ").slice(0, 300);
      throw new Error("ListObjectsV2 failed with HTTP " + response.status + ": " + detail);
    }
    const result = parseListXml(await response.text());
    for (let i = 0; i < result.objects.length; i++) {
      objects.push(result.objects[i]);
    }
    if (!result.truncated) {
      return objects;
    }
    if (!result.nextToken) {
      throw new Error("List response was truncated without a continuation token.");
    }
    token = result.nextToken;
  }
  throw new Error("Too many list pages.");
}

export async function getObject(config, key) {
  return makeClient(config).fetch(objectUrl(config, key), { method: "GET" });
}

export async function deleteObject(config, key) {
  const response = await makeClient(config).fetch(objectUrl(config, key), { method: "DELETE" });
  if (!response.ok && response.status !== 204) {
    throw new Error("DeleteObject failed with HTTP " + response.status);
  }
}

export async function objectExists(config, key) {
  const response = await makeClient(config).fetch(objectUrl(config, key), { method: "HEAD" });
  if (response.status === 404) {
    return false;
  }
  if (!response.ok) {
    throw new Error("HeadObject failed with HTTP " + response.status);
  }
  return true;
}

function decodeXml(value) {
  return value
    .replace(/&(amp|lt|gt|quot|apos);/g, function (match, entity) {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      return "'";
    })
    .replace(/&#(\d+);/g, function (match, code) {
      return String.fromCharCode(parseInt(code, 10));
    })
    .replace(/&#x([0-9a-f]+);/gi, function (match, code) {
      return String.fromCharCode(parseInt(code, 16));
    });
}

function readTag(xml, tagName) {
  const match = new RegExp("<" + tagName + ">([\\s\\S]*?)</" + tagName + ">").exec(xml);
  return match ? decodeXml(match[1]) : null;
}

export function parseListXml(xml) {
  const objects = [];
  const blocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
  for (let i = 0; i < blocks.length; i++) {
    const key = readTag(blocks[i], "Key");
    if (key === null) continue;
    const size = Number(readTag(blocks[i], "Size"));
    objects.push({
      key: key,
      size: Number.isFinite(size) && size >= 0 ? size : 0,
      uploadedAt: readTag(blocks[i], "LastModified") || ""
    });
  }
  return {
    objects: objects,
    truncated: /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml),
    nextToken: readTag(xml, "NextContinuationToken")
  };
}
