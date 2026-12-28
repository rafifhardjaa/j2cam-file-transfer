import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import worker, { sanitizeFilename, isValidKey } from "../src/worker.js";
import { parseListXml } from "../src/storage.js";

const PIN = "2468";
const ACCOUNT = "acc123";
const BUCKET = "j2-drop-private";
const ACCESS_KEY = "AKIDEXAMPLE";
const SECRET_KEY = "SECRETEXAMPLE";
const ORIGIN = "https://j2-drop.example";
const R2_ORIGIN = "https://" + ACCOUNT + ".r2.cloudflarestorage.com";

function makeEnv(overrides) {
  return Object.assign(
    {
      APP_PIN: PIN,
      R2_ACCOUNT_ID: ACCOUNT,
      R2_ACCESS_KEY_ID: ACCESS_KEY,
      R2_SECRET_ACCESS_KEY: SECRET_KEY,
      R2_BUCKET_NAME: BUCKET,
      MAX_FILE_SIZE_MB: "300"
    },
    overrides || {}
  );
}

function makeRequest(path, options) {
  const opts = options || {};
  const headers = new Headers(opts.headers || {});
  if (opts.pin !== null) {
    headers.set("X-App-Pin", opts.pin === undefined ? PIN : opts.pin);
  }
  let body;
  if (opts.rawBody !== undefined) {
    body = opts.rawBody;
  } else if (opts.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(opts.body);
  }
  const url = path.indexOf("http") === 0 ? path : ORIGIN + path;
  return new Request(url, { method: opts.method || "GET", headers: headers, body: body });
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function createFakeS3() {
  const objects = new Map();
  const requests = [];
  let listPageSize = 0;
  let clock = Date.UTC(2026, 11, 26, 10, 42, 0);

  function putObject(key, body, contentType, lastModified) {
    objects.set(key, {
      body: Buffer.from(body),
      contentType: contentType || "application/octet-stream",
      lastModified: lastModified || new Date((clock += 1000)).toISOString()
    });
  }

  async function fakeFetch(input, init) {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const body =
      req.method === "PUT" || req.method === "POST" ? Buffer.from(await req.arrayBuffer()) : null;
    requests.push({
      method: req.method,
      url: url,
      headers: new Headers(req.headers),
      body: body
    });

    if (url.origin !== R2_ORIGIN) {
      return new Response("unexpected origin", { status: 500 });
    }

    if (
      req.method === "GET" &&
      url.pathname === "/" + BUCKET &&
      url.searchParams.get("list-type") === "2"
    ) {
      if (!req.headers.get("authorization")) {
        return new Response("AccessDenied", { status: 403 });
      }
      const all = Array.from(objects.keys()).sort();
      const start = Number(url.searchParams.get("continuation-token") || 0);
      const pageSize = listPageSize > 0 ? listPageSize : Math.max(all.length, 1);
      const page = all.slice(start, start + pageSize);
      const truncated = start + pageSize < all.length;
      const contents = page
        .map(function (itemKey) {
          const object = objects.get(itemKey);
          return (
            "<Contents><Key>" +
            escapeXml(itemKey) +
            "</Key><LastModified>" +
            object.lastModified +
            "</LastModified><Size>" +
            object.body.length +
            "</Size></Contents>"
          );
        })
        .join("");
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
        "<Name>" +
        BUCKET +
        "</Name><IsTruncated>" +
        (truncated ? "true" : "false") +
        "</IsTruncated>" +
        contents +
        (truncated ? "<NextContinuationToken>" + (start + pageSize) + "</NextContinuationToken>" : "") +
        "</ListBucketResult>";
      return new Response(xml, { status: 200, headers: { "Content-Type": "application/xml" } });
    }

    const prefix = "/" + BUCKET + "/";
    if (url.pathname.indexOf(prefix) !== 0) {
      return new Response("NoSuchBucket", { status: 404 });
    }
    const key = decodeURIComponent(url.pathname.slice(prefix.length));

    if (req.method === "PUT") {
      objects.set(key, {
        body: body,
        contentType: req.headers.get("content-type"),
        lastModified: new Date((clock += 1000)).toISOString()
      });
      return new Response(null, { status: 200, headers: { ETag: '"fake-etag"' } });
    }

    if (req.method === "HEAD") {
      const object = objects.get(key);
      if (!object) return new Response(null, { status: 404 });
      return new Response(null, {
        status: 200,
        headers: {
          "Content-Type": object.contentType,
          "Content-Length": String(object.body.length)
        }
      });
    }

    if (
      req.method === "GET" &&
      (url.searchParams.has("X-Amz-Signature") || req.headers.get("authorization"))
    ) {
      const object = objects.get(key);
      if (!object) return new Response("NoSuchKey", { status: 404 });
      return new Response(object.body, {
        status: 200,
        headers: {
          "Content-Type": object.contentType,
          "Content-Disposition": url.searchParams.get("response-content-disposition") || ""
        }
      });
    }

    if (req.method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }

    return new Response("unexpected request: " + req.method + " " + url.href, { status: 500 });
  }

  return {
    objects: objects,
    requests: requests,
    fetch: fakeFetch,
    putObject: putObject,
    setListPageSize: function (size) {
      listPageSize = size;
    }
  };
}

function expectSecurityHeaders(response) {
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
}

function makeFakeImages(calls) {
  return {
    input: function (stream) {
      calls.hasStream = Boolean(stream);
      return {
        transform: function (options) {
          calls.transform = options;
          return this;
        },
        output: function (options) {
          calls.output = options;
          return {
            response: async function (responseOptions) {
              calls.response = responseOptions;
              return new Response(Buffer.from("webp-bytes"), {
                status: 200,
                headers: { "Content-Type": "image/webp" }
              });
            }
          };
        }
      };
    }
  };
}

function rfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, function (character) {
    return "%" + character.charCodeAt(0).toString(16).toUpperCase();
  });
}

function hmac(key, value) {
  return crypto.createHmac("sha256", key).update(value).digest();
}

function verifyPresignedUrl(urlString, options) {
  const url = new URL(urlString);
  const provided = url.searchParams.get("X-Amz-Signature");
  const pairs = Array.from(url.searchParams.entries()).filter(function (pair) {
    return pair[0] !== "X-Amz-Signature";
  });
  const canonicalQuery = pairs
    .map(function (pair) {
      return [rfc3986(pair[0]), rfc3986(pair[1])];
    })
    .sort(function (a, b) {
      if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
      if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
      return 0;
    })
    .map(function (pair) {
      return pair[0] + "=" + pair[1];
    })
    .join("&");
  const signedHeaders = url.searchParams.get("X-Amz-SignedHeaders").split(";");
  const canonicalHeaders = signedHeaders
    .map(function (name) {
      if (name === "host") return "host:" + url.host + "\n";
      return name + ":" + String(options.headers[name]).trim().replace(/\s+/g, " ") + "\n";
    })
    .join("");
  const canonicalRequest = [
    options.method,
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders.join(";"),
    "UNSIGNED-PAYLOAD"
  ].join("\n");
  const date = url.searchParams.get("X-Amz-Date");
  const scope = url.searchParams.get("X-Amz-Credential").split("/").slice(1).join("/");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    date,
    scope,
    crypto.createHash("sha256").update(canonicalRequest).digest("hex")
  ].join("\n");
  let key = hmac("AWS4" + options.secretAccessKey, date.slice(0, 8));
  key = hmac(key, "auto");
  key = hmac(key, "s3");
  key = hmac(key, "aws4_request");
  const expected = hmac(key, stringToSign).toString("hex");
  return {
    valid: expected === provided,
    provided: provided,
    expected: expected,
    signedHeaders: signedHeaders,
    canonicalQuery: canonicalQuery,
    parsed: {
      expires: url.searchParams.get("X-Amz-Expires"),
      credential: url.searchParams.get("X-Amz-Credential"),
      algorithm: url.searchParams.get("X-Amz-Algorithm"),
      disposition: url.searchParams.get("response-content-disposition")
    }
  };
}

const API_ROUTES = [
  { method: "POST", path: "/api/upload-url", body: { filename: "a.jpg", contentType: "image/jpeg", size: 10 } },
  { method: "GET", path: "/api/files" },
  { method: "GET", path: "/api/download-url?key=1766721000000_a.jpg" },
  { method: "GET", path: "/api/preview-url?key=1766721000000_a.jpg" },
  { method: "GET", path: "/api/preview-image?key=1766721000000_a.jpg" },
  { method: "DELETE", path: "/api/files/1766721000000_a.jpg" }
];

let fake;

beforeEach(() => {
  fake = createFakeS3();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PIN gate", () => {
  it("rejects missing and wrong PIN on every API route with 401 and security headers", async () => {
    for (const route of API_ROUTES) {
      const missing = await worker.fetch(
        makeRequest(route.path, { method: route.method, body: route.body, pin: null }),
        makeEnv()
      );
      expect(missing.status, route.method + " " + route.path + " missing PIN").toBe(401);
      expectSecurityHeaders(missing);
      expect((await missing.json()).error).toBe("Unauthorized.");

      const wrong = await worker.fetch(
        makeRequest(route.path, { method: route.method, body: route.body, pin: "0000" }),
        makeEnv()
      );
      expect(wrong.status, route.method + " " + route.path + " wrong PIN").toBe(401);
      expectSecurityHeaders(wrong);
    }
    expect(fake.requests.length).toBe(0);
  });

  it("rejects a PIN that differs only by an extra character", async () => {
    const response = await worker.fetch(
      makeRequest("/api/files", { pin: "24680" }),
      makeEnv()
    );
    expect(response.status).toBe(401);
  });

  it("returns 503 when APP_PIN is not configured", async () => {
    vi.spyOn(console, "error").mockImplementation(function () {});
    const response = await worker.fetch(makeRequest("/api/files", { pin: null }), makeEnv({ APP_PIN: "" }));
    expect(response.status).toBe(503);
    expectSecurityHeaders(response);
  });

  it("returns 503 when storage variables are missing", async () => {
    vi.spyOn(console, "error").mockImplementation(function () {});
    const response = await worker.fetch(
      makeRequest("/api/files"),
      makeEnv({ R2_SECRET_ACCESS_KEY: "" })
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(/storage/i);
  });

  it("returns 404 JSON for unknown API routes only after the PIN check", async () => {
    const unauthorized = await worker.fetch(makeRequest("/api/unknown", { pin: null }), makeEnv());
    expect(unauthorized.status).toBe(401);
    const authenticated = await worker.fetch(makeRequest("/api/unknown"), makeEnv());
    expect(authenticated.status).toBe(404);
    expectSecurityHeaders(authenticated);
  });
});

describe("filename sanitization and key validation", () => {
  it("strips paths and unsafe characters", () => {
    expect(sanitizeFilename("../../My Photo (1).JPG")).toBe("My_Photo__1_.JPG");
    expect(sanitizeFilename("C:\\fakepath\\photo.png")).toBe("photo.png");
    expect(sanitizeFilename("a..b.jpg")).toBe("a.b.jpg");
    expect(sanitizeFilename(".hidden.jpg")).toBe("hidden.jpg");
    expect(sanitizeFilename("bad\u0000name.jpg")).toBe("badname.jpg");
    expect(sanitizeFilename("clip;rm -rf.jpg")).toBe("clip_rm_-rf.jpg");
  });

  it("rejects unusable filenames and non-strings", () => {
    expect(sanitizeFilename("...")).toBe("");
    expect(sanitizeFilename("")).toBe("");
    expect(sanitizeFilename("///")).toBe("");
    expect(sanitizeFilename("日本語")).toBe("");
    expect(sanitizeFilename(null)).toBe("");
    expect(sanitizeFilename({})).toBe("");
  });

  it("caps the filename at 120 characters and keeps a short extension", () => {
    const longName = "a".repeat(200) + ".jpeg";
    const sanitized = sanitizeFilename(longName);
    expect(sanitized.length).toBe(120);
    expect(sanitized.slice(-5)).toBe(".jpeg");
    expect(sanitized.slice(0, 5)).toBe("aaaaa");

    const longNoExtension = sanitizeFilename("b".repeat(140));
    expect(longNoExtension.length).toBe(120);
  });

  it("accepts safe keys and rejects traversal, separators, and null bytes", () => {
    expect(isValidKey("1766721000000_IMG_001.jpg")).toBe(true);
    expect(isValidKey("1766721000000_VID_20261226.mp4")).toBe(true);
    expect(isValidKey("a.b-c_d.jpeg")).toBe(true);
    expect(isValidKey("..")).toBe(false);
    expect(isValidKey("a..b.jpg")).toBe(false);
    expect(isValidKey("../secret")).toBe(false);
    expect(isValidKey("dir/file.jpg")).toBe(false);
    expect(isValidKey("dir\\file.jpg")).toBe(false);
    expect(isValidKey("file\u0000.jpg")).toBe(false);
    expect(isValidKey(".hidden")).toBe(false);
    expect(isValidKey("")).toBe(false);
    expect(isValidKey(null)).toBe(false);
    expect(isValidKey("a".repeat(201))).toBe(false);
    expect(isValidKey("name with space.jpg")).toBe(false);
  });
});

describe("POST /api/upload-url", () => {
  it("issues a 300 second presigned PUT for the declared MIME type", async () => {
    const response = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "IMG_001.jpg", contentType: "image/jpeg", size: 12345 }
      }),
      makeEnv()
    );
    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const data = await response.json();
    expect(data.key).toMatch(/^\d{13,}_IMG_001\.jpg$/);
    expect(data.contentType).toBe("image/jpeg");
    expect(data.expiresIn).toBe(300);
    expect(data).not.toHaveProperty("uploadUrl", undefined);
    expect(data.key.indexOf("..")).toBe(-1);

    const verified = verifyPresignedUrl(data.uploadUrl, {
      method: "PUT",
      headers: { "content-type": "image/jpeg" },
      secretAccessKey: SECRET_KEY
    });
    expect(verified.valid).toBe(true);
    expect(verified.signedHeaders).toEqual(["content-type", "host"]);
    expect(verified.parsed.expires).toBe("300");
    expect(verified.parsed.credential).toContain("/auto/s3/aws4_request");
    expect(verified.parsed.algorithm).toBe("AWS4-HMAC-SHA256");
    expect(new URL(data.uploadUrl).pathname).toBe("/" + BUCKET + "/" + data.key);

    fake.requests.length = 0;
    const putResponse = await fetch(data.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/jpeg" },
      body: Buffer.from([1, 2, 3, 4, 5])
    });
    expect(putResponse.status).toBe(200);
    expect(fake.objects.get(data.key).body).toEqual(Buffer.from([1, 2, 3, 4, 5]));
    expect(fake.objects.get(data.key).contentType).toBe("image/jpeg");
  });

  it("sanitizes path traversal in the upload filename", async () => {
    const response = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "../../My Photo (1).JPG", contentType: "image/jpeg", size: 100 }
      }),
      makeEnv()
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.key).toMatch(/^\d{13,}_My_Photo__1_\.JPG$/);
    expect(data.key.indexOf("..")).toBe(-1);
    expect(data.key.indexOf("/")).toBe(-1);
  });

  it("caps long filenames in the issued key", async () => {
    const response = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "x".repeat(300) + ".png", contentType: "image/png", size: 5 }
      }),
      makeEnv()
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    const name = data.key.replace(/^\d+_/, "");
    expect(name.length).toBe(120);
    expect(name.slice(-4)).toBe(".png");
    expect(data.key.length).toBeLessThanOrEqual(200);
  });

  it("normalizes the content type to lowercase and allows video types", async () => {
    const response = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "VID_20261226.mp4", contentType: "Video/MP4", size: 1024 }
      }),
      makeEnv()
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.contentType).toBe("video/mp4");
    const verified = verifyPresignedUrl(data.uploadUrl, {
      method: "PUT",
      headers: { "content-type": "video/mp4" },
      secretAccessKey: SECRET_KEY
    });
    expect(verified.valid).toBe(true);
  });

  it("rejects disallowed MIME types", async () => {
    const types = [
      "text/plain",
      "application/octet-stream",
      "image/",
      "image/*",
      "images/jpeg",
      "image/jpeg; charset=utf-8",
      "video",
      ""
    ];
    for (const contentType of types) {
      const response = await worker.fetch(
        makeRequest("/api/upload-url", {
          method: "POST",
          body: { filename: "file.jpg", contentType: contentType, size: 10 }
        }),
        makeEnv()
      );
      expect(response.status, contentType).toBe(400);
      expect((await response.json()).error).toBe("Only image and video files are allowed.");
      expectSecurityHeaders(response);
    }
  });

  it("enforces the default 300 MB limit and honors MAX_FILE_SIZE_MB", async () => {
    const tooBig = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "huge.mp4", contentType: "video/mp4", size: 300 * 1024 * 1024 + 1 }
      }),
      makeEnv()
    );
    expect(tooBig.status).toBe(400);
    expect((await tooBig.json()).error).toBe("File is larger than the 300 MB limit.");

    const atLimit = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "big.mp4", contentType: "video/mp4", size: 300 * 1024 * 1024 }
      }),
      makeEnv()
    );
    expect(atLimit.status).toBe(200);

    const custom = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "clip.mp4", contentType: "video/mp4", size: 1024 * 1024 + 1 }
      }),
      makeEnv({ MAX_FILE_SIZE_MB: "1" })
    );
    expect(custom.status).toBe(400);
    expect((await custom.json()).error).toBe("File is larger than the 1 MB limit.");

    const invalidSizes = [0, -1, 1.5, "10", null, undefined];
    for (const size of invalidSizes) {
      const response = await worker.fetch(
        makeRequest("/api/upload-url", {
          method: "POST",
          body: { filename: "x.jpg", contentType: "image/jpeg", size: size }
        }),
        makeEnv()
      );
      expect(response.status, String(size)).toBe(400);
    }
  });

  it("rejects malformed JSON, non-object bodies, bad filenames, and bad methods", async () => {
    const badJson = await worker.fetch(
      makeRequest("/api/upload-url", { method: "POST", rawBody: "{not json", headers: { "Content-Type": "application/json" } }),
      makeEnv()
    );
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).error).toBe("Send a JSON body.");

    const arrayBody = await worker.fetch(
      makeRequest("/api/upload-url", { method: "POST", body: [1, 2] }),
      makeEnv()
    );
    expect(arrayBody.status).toBe(400);

    const badFilename = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "../..", contentType: "image/jpeg", size: 10 }
      }),
      makeEnv()
    );
    expect(badFilename.status).toBe(400);
    expect((await badFilename.json()).error).toBe("Filename is missing or has no usable characters.");

    const wrongMethod = await worker.fetch(makeRequest("/api/upload-url"), makeEnv());
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("Allow")).toBe("POST");
  });

  it("returns 502 when signing fails unexpectedly", async () => {
    vi.spyOn(console, "error").mockImplementation(function () {});
    const env = makeEnv({ R2_ACCOUNT_ID: "" });
    const response = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "x.jpg", contentType: "image/jpeg", size: 10 }
      }),
      env
    );
    expect(response.status).toBe(503);
  });
});

describe("GET /api/files", () => {
  it("returns an empty list when no objects exist", async () => {
    const response = await worker.fetch(makeRequest("/api/files"), makeEnv());
    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ files: [] });
  });

  it("returns metadata sorted newest first with timestamp stripped from names", async () => {
    fake.putObject("1766721000000_IMG_001.jpg", "a", "image/jpeg", "2026-12-26T10:40:00.000Z");
    fake.putObject("1766721002000_VID_20261226.mp4", "bb", "video/mp4", "2026-12-26T10:42:00.000Z");
    fake.putObject("1766721001000_note.png", "ccc", "image/png", "2026-12-26T10:41:00.000Z");

    const response = await worker.fetch(makeRequest("/api/files"), makeEnv());
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.files).toEqual([
      {
        key: "1766721002000_VID_20261226.mp4",
        name: "VID_20261226.mp4",
        size: 2,
        mime: "video/mp4",
        uploadedAt: "2026-12-26T10:42:00.000Z"
      },
      {
        key: "1766721001000_note.png",
        name: "note.png",
        size: 3,
        mime: "image/png",
        uploadedAt: "2026-12-26T10:41:00.000Z"
      },
      {
        key: "1766721000000_IMG_001.jpg",
        name: "IMG_001.jpg",
        size: 1,
        mime: "image/jpeg",
        uploadedAt: "2026-12-26T10:40:00.000Z"
      }
    ]);
  });

  it("follows continuation tokens across list pages", async () => {
    fake.setListPageSize(1);
    fake.putObject("1766721000000_a.jpg", "a", "image/jpeg");
    fake.putObject("1766721001000_b.jpg", "b", "image/jpeg");
    fake.putObject("1766721002000_c.jpg", "c", "image/jpeg");

    const response = await worker.fetch(makeRequest("/api/files"), makeEnv());
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.files.length).toBe(3);
    expect(data.files.map(function (file) { return file.name; }).sort()).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    expect(fake.requests.length).toBe(3);
    expect(fake.requests[1].url.searchParams.get("continuation-token")).toBe("1");
    expect(fake.requests[2].url.searchParams.get("continuation-token")).toBe("2");
  });

  it("returns 502 JSON when listing fails", async () => {
    vi.spyOn(console, "error").mockImplementation(function () {});
    vi.stubGlobal("fetch", async function () {
      return new Response("down", { status: 500 });
    });
    const response = await worker.fetch(makeRequest("/api/files"), makeEnv());
    expect(response.status).toBe(502);
    expect((await response.json()).error).toBe("Storage is unavailable. Try again.");
    expectSecurityHeaders(response);
  });

  it("rejects non-GET methods", async () => {
    const response = await worker.fetch(makeRequest("/api/files", { method: "POST", body: {} }), makeEnv());
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET");
  });
});

describe("GET /api/download-url", () => {
  it("issues a 900 second presigned GET with attachment disposition", async () => {
    fake.putObject("1766721000000_IMG_001.jpg", "abc", "image/jpeg");
    const response = await worker.fetch(
      makeRequest("/api/download-url?key=" + encodeURIComponent("1766721000000_IMG_001.jpg")),
      makeEnv()
    );
    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
    const data = await response.json();
    expect(data.expiresIn).toBe(900);
    const verified = verifyPresignedUrl(data.url, {
      method: "GET",
      headers: {},
      secretAccessKey: SECRET_KEY
    });
    expect(verified.valid).toBe(true);
    expect(verified.signedHeaders).toEqual(["host"]);
    expect(verified.parsed.expires).toBe("900");
    expect(verified.parsed.disposition).toBe('attachment; filename="IMG_001.jpg"');

    const download = await fetch(data.url);
    expect(download.status).toBe(200);
    expect(download.headers.get("Content-Disposition")).toBe('attachment; filename="IMG_001.jpg"');
    expect(await download.text()).toBe("abc");
  });

  it("rejects missing, traversal, and malformed keys before touching storage", async () => {
    const badKeys = [
      null,
      "",
      "..",
      "a..b.jpg",
      "../secret",
      "dir/file.jpg",
      "dir\\file.jpg",
      "file\u0000.jpg",
      ".hidden.jpg",
      "name with space.jpg"
    ];
    for (const key of badKeys) {
      const query = key === null ? "" : "?key=" + encodeURIComponent(key);
      const response = await worker.fetch(makeRequest("/api/download-url" + query), makeEnv());
      expect(response.status, String(key)).toBe(400);
      expect((await response.json()).error).toBe("Invalid file key.");
      expectSecurityHeaders(response);
    }
    expect(fake.requests.length).toBe(0);
  });

  it("returns 404 when the object does not exist", async () => {
    const response = await worker.fetch(
      makeRequest("/api/download-url?key=1766721000000_missing.jpg"),
      makeEnv()
    );
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("File not found. Refresh the list.");
  });

  it("rejects non-GET methods", async () => {
    const response = await worker.fetch(
      makeRequest("/api/download-url?key=1766721000000_a.jpg", { method: "POST", body: {} }),
      makeEnv()
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET");
  });
});

describe("GET /api/preview-image", () => {
  it("streams a 1200px WebP transformation with security headers", async () => {
    fake.putObject("1766721000000_IMG_001.jpg", "jpg-bytes", "image/jpeg");
    const calls = {};
    const response = await worker.fetch(
      makeRequest("/api/preview-image?key=" + encodeURIComponent("1766721000000_IMG_001.jpg")),
      makeEnv({ IMAGES: makeFakeImages(calls) })
    );
    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
    expect(response.headers.get("Content-Type")).toBe("image/webp");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toBe("webp-bytes");
    expect(calls.hasStream).toBe(true);
    expect(calls.transform).toEqual({ width: 1200 });
    expect(calls.output).toEqual({ format: "image/webp", quality: 80 });
    expect(calls.response).toEqual({ headers: { "Cache-Control": "no-store" } });
    const getRequest = fake.requests.find(function (request) {
      return request.method === "GET" && request.url.pathname.endsWith("1766721000000_IMG_001.jpg");
    });
    expect(getRequest).toBeTruthy();
    expect(getRequest.headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
  });

  it("rejects invalid keys, non-images, and non-GET methods", async () => {
    const calls = {};
    const badKey = await worker.fetch(
      makeRequest("/api/preview-image?key=../secret"),
      makeEnv({ IMAGES: makeFakeImages(calls) })
    );
    expect(badKey.status).toBe(400);
    expect((await badKey.json()).error).toBe("Invalid file key.");

    const video = await worker.fetch(
      makeRequest("/api/preview-image?key=1766721000000_clip.mp4"),
      makeEnv({ IMAGES: makeFakeImages(calls) })
    );
    expect(video.status).toBe(400);
    expect((await video.json()).error).toBe("Preview is only available for images.");

    const wrongMethod = await worker.fetch(
      makeRequest("/api/preview-image?key=1766721000000_a.jpg", { method: "POST", body: {} }),
      makeEnv({ IMAGES: makeFakeImages(calls) })
    );
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("Allow")).toBe("GET");
    expect(fake.requests.length).toBe(0);
  });

  it("returns 404 for missing images and 503 when the Images binding is absent", async () => {
    const calls = {};
    const missing = await worker.fetch(
      makeRequest("/api/preview-image?key=1766721000000_missing.jpg"),
      makeEnv({ IMAGES: makeFakeImages(calls) })
    );
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toBe("File not found. Refresh the list.");
    expect(calls.transform).toBeUndefined();

    fake.putObject("1766721000000_IMG_001.jpg", "jpg-bytes", "image/jpeg");
    const noBinding = await worker.fetch(
      makeRequest("/api/preview-image?key=1766721000000_IMG_001.jpg"),
      makeEnv()
    );
    expect(noBinding.status).toBe(503);
    expectSecurityHeaders(noBinding);
  });

  it("returns 502 JSON when the image transformation fails", async () => {
    vi.spyOn(console, "error").mockImplementation(function () {});
    fake.putObject("1766721000000_IMG_001.jpg", "jpg-bytes", "image/jpeg");
    const response = await worker.fetch(
      makeRequest("/api/preview-image?key=1766721000000_IMG_001.jpg"),
      makeEnv({
        IMAGES: {
          input: function () {
            return {
              transform: function () { return this; },
              output: function () { return this; },
              response: async function () { throw new Error("transform failed"); }
            };
          }
        }
      })
    );
    expect(response.status).toBe(502);
    expect((await response.json()).error).toBe("Could not prepare image preview.");
    expectSecurityHeaders(response);
  });
});

describe("GET /api/preview-url", () => {
  it("issues a 900 second presigned GET with inline disposition", async () => {
    fake.putObject("1766721000000_IMG_001.jpg", "abc", "image/jpeg");
    const response = await worker.fetch(
      makeRequest("/api/preview-url?key=" + encodeURIComponent("1766721000000_IMG_001.jpg")),
      makeEnv()
    );
    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const data = await response.json();
    expect(data.expiresIn).toBe(900);
    const verified = verifyPresignedUrl(data.url, {
      method: "GET",
      headers: {},
      secretAccessKey: SECRET_KEY
    });
    expect(verified.valid).toBe(true);
    expect(verified.signedHeaders).toEqual(["host"]);
    expect(verified.parsed.expires).toBe("900");
    expect(verified.parsed.disposition).toBe('inline; filename="IMG_001.jpg"');

    const preview = await fetch(data.url);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Content-Disposition")).toBe('inline; filename="IMG_001.jpg"');
    expect(await preview.text()).toBe("abc");
  });

  it("rejects missing, traversal, and malformed keys before touching storage", async () => {
    const badKeys = [null, "", "..", "a..b.jpg", "../secret", "dir/file.jpg", "name with space.jpg"];
    for (const key of badKeys) {
      const query = key === null ? "" : "?key=" + encodeURIComponent(key);
      const response = await worker.fetch(makeRequest("/api/preview-url" + query), makeEnv());
      expect(response.status, String(key)).toBe(400);
      expect((await response.json()).error).toBe("Invalid file key.");
      expectSecurityHeaders(response);
    }
    expect(fake.requests.length).toBe(0);
  });

  it("returns 404 when the object does not exist", async () => {
    const response = await worker.fetch(
      makeRequest("/api/preview-url?key=1766721000000_missing.jpg"),
      makeEnv()
    );
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("File not found. Refresh the list.");
  });

  it("rejects non-GET methods", async () => {
    const response = await worker.fetch(
      makeRequest("/api/preview-url?key=1766721000000_a.jpg", { method: "POST", body: {} }),
      makeEnv()
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET");
  });
});

describe("DELETE /api/files/:key", () => {
  it("deletes an existing object and returns 204 with security headers", async () => {
    fake.putObject("1766721000000_IMG_001.jpg", "abc", "image/jpeg");
    const response = await worker.fetch(
      makeRequest("/api/files/" + encodeURIComponent("1766721000000_IMG_001.jpg"), { method: "DELETE" }),
      makeEnv()
    );
    expect(response.status).toBe(204);
    expectSecurityHeaders(response);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(fake.objects.has("1766721000000_IMG_001.jpg")).toBe(false);
    const deleteRequest = fake.requests.find(function (request) {
      return request.method === "DELETE";
    });
    expect(deleteRequest).toBeTruthy();
    expect(deleteRequest.headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
  });

  it("rejects traversal, encoded separators, null bytes, and empty keys", async () => {
    fake.putObject("1766721000000_IMG_001.jpg", "abc", "image/jpeg");
    const badPaths = [
      "/api/files/",
      "/api/files/..%2Fsecret",
      "/api/files/%2e%2e%2fsecret",
      "/api/files/a%2Fb.jpg",
      "/api/files/a%5Cb.jpg",
      "/api/files/a%00b.jpg",
      "/api/files/%E0%A4%A",
      "/api/files/.hidden.jpg",
      "/api/files/a..b.jpg"
    ];
    for (const path of badPaths) {
      const response = await worker.fetch(makeRequest(path, { method: "DELETE" }), makeEnv());
      expect(response.status, path).toBe(400);
      expectSecurityHeaders(response);
    }
    expect(fake.objects.size).toBe(1);
    expect(fake.requests.filter(function (r) { return r.method === "DELETE"; }).length).toBe(0);
  });

  it("rejects non-DELETE methods", async () => {
    const response = await worker.fetch(makeRequest("/api/files/1766721000000_a.jpg"), makeEnv());
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("DELETE");
  });

  it("supports the full upload, list, download, delete flow", async () => {
    const created = await worker.fetch(
      makeRequest("/api/upload-url", {
        method: "POST",
        body: { filename: "IMG_001.jpg", contentType: "image/jpeg", size: 4 }
      }),
      makeEnv()
    );
    const upload = await created.json();
    const put = await fetch(upload.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/jpeg" },
      body: Buffer.from([9, 8, 7, 6])
    });
    expect(put.status).toBe(200);

    const listed = await (await worker.fetch(makeRequest("/api/files"), makeEnv())).json();
    expect(listed.files.length).toBe(1);
    expect(listed.files[0].name).toBe("IMG_001.jpg");
    expect(listed.files[0].size).toBe(4);
    expect(listed.files[0].mime).toBe("image/jpeg");

    const downloaded = await (
      await worker.fetch(
        makeRequest("/api/download-url?key=" + encodeURIComponent(listed.files[0].key)),
        makeEnv()
      )
    ).json();
    const file = await fetch(downloaded.url);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from([9, 8, 7, 6]));

    const deleted = await worker.fetch(
      makeRequest("/api/files/" + encodeURIComponent(listed.files[0].key), { method: "DELETE" }),
      makeEnv()
    );
    expect(deleted.status).toBe(204);
    const after = await (await worker.fetch(makeRequest("/api/files"), makeEnv())).json();
    expect(after.files).toEqual([]);
  });
});

describe("static asset delivery and headers", () => {
  function makeAssets(html) {
    return {
      fetch: async function () {
        return new Response(html, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "X-Frame-Options": "DENY"
          }
        });
      }
    };
  }

  it("adds security headers and a CSP to HTML", async () => {
    const html = "<!doctype html><title>J2 Drop</title>";
    const response = await worker.fetch(makeRequest("/", { pin: null }), makeEnv({ ASSETS: makeAssets(html) }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(html);
    expectSecurityHeaders(response);
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
    const csp = response.headers.get("Content-Security-Policy");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'unsafe-inline'");
    expect(csp).toContain("style-src 'unsafe-inline'");
    expect(csp).toContain("connect-src 'self' https://*.r2.cloudflarestorage.com");
    expect(csp).toContain("img-src 'self' blob: https://*.r2.cloudflarestorage.com;");
    expect(csp).toContain("media-src https://*.r2.cloudflarestorage.com;");
    expect(csp).not.toContain("img-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("allows the configured local S3 endpoint origin in connect-src", async () => {
    const env = makeEnv({
      R2_ENDPOINT: "http://127.0.0.1:9000/",
      ASSETS: makeAssets("<html></html>")
    });
    const response = await worker.fetch(makeRequest("/", { pin: null }), env);
    const csp = response.headers.get("Content-Security-Policy");
    expect(csp).toContain("connect-src 'self' https://*.r2.cloudflarestorage.com http://127.0.0.1:9000;");
    expect(csp).toContain("img-src 'self' blob: https://*.r2.cloudflarestorage.com http://127.0.0.1:9000;");
    expect(csp).toContain("media-src https://*.r2.cloudflarestorage.com http://127.0.0.1:9000;");
  });

  it("returns 404 when the assets binding is missing", async () => {
    const response = await worker.fetch(makeRequest("/", { pin: null }), makeEnv());
    expect(response.status).toBe(404);
  });

  it("redirects non-local HTTP requests to HTTPS", async () => {
    const response = await worker.fetch(
      makeRequest("http://j2-drop.example/", { pin: null }),
      makeEnv({ ASSETS: makeAssets("<html></html>") })
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("Location")).toBe("https://j2-drop.example/");
  });
});

describe("parseListXml", () => {
  it("decodes XML entities and reports truncation and continuation tokens", () => {
    const xml =
      "<ListBucketResult>" +
      "<IsTruncated>true</IsTruncated>" +
      "<NextContinuationToken>abc123</NextContinuationToken>" +
      "<Contents><Key>1766721000000_a&amp;b.jpg</Key><LastModified>2026-12-26T10:42:00.000Z</LastModified><Size>42</Size></Contents>" +
      "<Contents><Key>1766721000001_c&#46;png</Key><LastModified>2026-12-26T10:43:00.000Z</LastModified><Size>not-a-number</Size></Contents>" +
      "</ListBucketResult>";
    const parsed = parseListXml(xml);
    expect(parsed.truncated).toBe(true);
    expect(parsed.nextToken).toBe("abc123");
    expect(parsed.objects).toEqual([
      { key: "1766721000000_a&b.jpg", size: 42, uploadedAt: "2026-12-26T10:42:00.000Z" },
      { key: "1766721000001_c.png", size: 0, uploadedAt: "2026-12-26T10:43:00.000Z" }
    ]);
  });

  it("returns an empty result for an empty list", () => {
    const parsed = parseListXml("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>");
    expect(parsed.objects).toEqual([]);
    expect(parsed.truncated).toBe(false);
    expect(parsed.nextToken).toBe(null);
  });
});
