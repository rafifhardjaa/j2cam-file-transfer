import {
  readStorageConfig,
  presignPut,
  presignGet,
  listObjects,
  getObject,
  deleteObject,
  objectExists
} from "./storage.js";

const UPLOAD_URL_TTL_SECONDS = 300;
const DOWNLOAD_URL_TTL_SECONDS = 900;
const DEFAULT_MAX_FILE_SIZE_MB = 300;
const PREVIEW_IMAGE_MAX_WIDTH = 1200;
const PREVIEW_IMAGE_QUALITY = 80;

const MIME_BY_EXTENSION = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  jfif: "image/jpeg",
  pjpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  qt: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  "3gp": "video/3gpp",
  "3gpp": "video/3gpp",
  avi: "video/x-msvideo",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  mts: "video/mp2t",
  m2ts: "video/mp2t",
  ogv: "video/ogg"
};

function addSecurityHeaders(headers) {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  return headers;
}

function securityHeaders() {
  return addSecurityHeaders(new Headers());
}

function json(data, status, extraHeaders) {
  const headers = securityHeaders();
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  if (extraHeaders) {
    for (const name in extraHeaders) {
      headers.set(name, extraHeaders[name]);
    }
  }
  return new Response(JSON.stringify(data), { status: status, headers: headers });
}

function methodNotAllowed(allow) {
  return json({ error: "Method not allowed." }, 405, { Allow: allow });
}

function storageUnavailable() {
  return json({ error: "Storage is unavailable. Try again." }, 502);
}

async function pinMatches(provided, expected) {
  if (typeof provided !== "string" || provided.length === 0) return false;
  if (typeof expected !== "string" || expected.length === 0) return false;
  const encoder = new TextEncoder();
  const digests = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected))
  ]);
  const a = new Uint8Array(digests[0]);
  const b = new Uint8Array(digests[1]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= a[i] ^ b[i];
  }
  return difference === 0;
}

function readMaxFileSizeMb(env) {
  const value = Number(env.MAX_FILE_SIZE_MB);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_FILE_SIZE_MB;
}

function isAllowedContentType(value) {
  return (
    typeof value === "string" &&
    value.length <= 100 &&
    /^(image|video)\/[a-z0-9][a-z0-9.+-]*$/.test(value)
  );
}

export function sanitizeFilename(input) {
  if (typeof input !== "string") return "";
  const parts = input.split(/[\\/]/);
  let name = parts[parts.length - 1];
  name = name.replace(/[\u0000-\u001f\u007f]/g, "");
  name = name.replace(/[^A-Za-z0-9._-]/g, "_");
  name = name.replace(/\.{2,}/g, ".");
  name = name.replace(/^\.+/, "");
  if (name.length > 120) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = name.slice(0, 120 - extension.length) + extension;
  }
  if (!name || !/[A-Za-z0-9]/.test(name)) return "";
  return name;
}

export function isValidKey(key) {
  return (
    typeof key === "string" &&
    key.length > 0 &&
    key.length <= 200 &&
    key.charAt(0) !== "." &&
    key.indexOf("..") === -1 &&
    /^[A-Za-z0-9._-]+$/.test(key)
  );
}

function nameFromKey(key) {
  const stripped = key.replace(/^\d+_/, "");
  return stripped || key;
}

function mimeForKey(key) {
  const dot = key.lastIndexOf(".");
  if (dot === -1) return "application/octet-stream";
  return MIME_BY_EXTENSION[key.slice(dot + 1).toLowerCase()] || "application/octet-stream";
}

function fileFromObject(object) {
  return {
    key: object.key,
    name: nameFromKey(object.key),
    size: object.size,
    mime: mimeForKey(object.key),
    uploadedAt: object.uploadedAt
  };
}

function newestFirst(a, b) {
  const timeA = Date.parse(a.uploadedAt) || 0;
  const timeB = Date.parse(b.uploadedAt) || 0;
  if (timeB !== timeA) return timeB - timeA;
  if (a.key === b.key) return 0;
  return a.key < b.key ? 1 : -1;
}

async function handleUploadUrl(request, env, storage) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  let body;
  try {
    body = await request.json();
  } catch (error) {
    return json({ error: "Send a JSON body." }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "Send a JSON object." }, 400);
  }
  const contentType = typeof body.contentType === "string" ? body.contentType.toLowerCase() : "";
  if (!isAllowedContentType(contentType)) {
    return json({ error: "Only image and video files are allowed." }, 400);
  }
  const maxMb = readMaxFileSizeMb(env);
  const maxBytes = Math.floor(maxMb * 1024 * 1024);
  if (typeof body.size !== "number" || !Number.isInteger(body.size) || body.size <= 0) {
    return json({ error: "File size must be a positive whole number of bytes." }, 400);
  }
  if (body.size > maxBytes) {
    return json({ error: "File is larger than the " + maxMb + " MB limit." }, 400);
  }
  const safeName = sanitizeFilename(body.filename);
  if (!safeName) {
    return json({ error: "Filename is missing or has no usable characters." }, 400);
  }
  const key = Date.now() + "_" + safeName;
  try {
    const uploadUrl = await presignPut(storage, key, contentType, UPLOAD_URL_TTL_SECONDS);
    return json(
      { key: key, uploadUrl: uploadUrl, contentType: contentType, expiresIn: UPLOAD_URL_TTL_SECONDS },
      200
    );
  } catch (error) {
    console.error("presign PUT failed", error);
    return storageUnavailable();
  }
}

async function handleListFiles(request, storage) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  try {
    const objects = await listObjects(storage);
    const files = objects.map(fileFromObject).sort(newestFirst);
    return json({ files: files }, 200);
  } catch (error) {
    console.error("list objects failed", error);
    return storageUnavailable();
  }
}

async function handleDownloadUrl(request, url, storage) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const key = url.searchParams.get("key");
  if (!isValidKey(key)) {
    return json({ error: "Invalid file key." }, 400);
  }
  try {
    if (!(await objectExists(storage, key))) {
      return json({ error: "File not found. Refresh the list." }, 404);
    }
    const downloadUrl = await presignGet(storage, key, nameFromKey(key), DOWNLOAD_URL_TTL_SECONDS);
    return json({ url: downloadUrl, expiresIn: DOWNLOAD_URL_TTL_SECONDS }, 200);
  } catch (error) {
    console.error("presign GET failed", error);
    return storageUnavailable();
  }
}

async function handlePreviewUrl(request, url, storage) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const key = url.searchParams.get("key");
  if (!isValidKey(key)) {
    return json({ error: "Invalid file key." }, 400);
  }
  try {
    if (!(await objectExists(storage, key))) {
      return json({ error: "File not found. Refresh the list." }, 404);
    }
    const previewUrl = await presignGet(
      storage,
      key,
      nameFromKey(key),
      DOWNLOAD_URL_TTL_SECONDS,
      true
    );
    return json({ url: previewUrl, expiresIn: DOWNLOAD_URL_TTL_SECONDS }, 200);
  } catch (error) {
    console.error("presign preview failed", error);
    return storageUnavailable();
  }
}

async function handlePreviewImage(request, url, env, storage) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const key = url.searchParams.get("key");
  if (!isValidKey(key)) {
    return json({ error: "Invalid file key." }, 400);
  }
  if (mimeForKey(key).indexOf("image/") !== 0) {
    return json({ error: "Preview is only available for images." }, 400);
  }
  if (!env.IMAGES || typeof env.IMAGES.input !== "function") {
    return json({ error: "Image previews are not configured." }, 503);
  }
  let objectResponse;
  try {
    objectResponse = await getObject(storage, key);
  } catch (error) {
    console.error("get object for preview failed", error);
    return storageUnavailable();
  }
  if (objectResponse.status === 404) {
    return json({ error: "File not found. Refresh the list." }, 404);
  }
  if (!objectResponse.ok || !objectResponse.body) {
    console.error("get object for preview failed", objectResponse.status);
    return storageUnavailable();
  }
  let transformed;
  try {
    transformed = await env.IMAGES.input(objectResponse.body)
      .transform({ width: PREVIEW_IMAGE_MAX_WIDTH })
      .output({ format: "image/webp", quality: PREVIEW_IMAGE_QUALITY })
      .response({ headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("image transform failed", error);
    return json({ error: "Could not prepare image preview." }, 502);
  }
  const headers = addSecurityHeaders(new Headers(transformed.headers));
  headers.set("Cache-Control", "no-store");
  return new Response(transformed.body, { status: transformed.status, headers: headers });
}

async function handleDeleteFile(request, rawKey, storage) {
  if (request.method !== "DELETE") return methodNotAllowed("DELETE");
  let key;
  try {
    key = decodeURIComponent(rawKey);
  } catch (error) {
    return json({ error: "Invalid file key." }, 400);
  }
  if (!isValidKey(key)) {
    return json({ error: "Invalid file key." }, 400);
  }
  try {
    await deleteObject(storage, key);
    const headers = securityHeaders();
    headers.set("Cache-Control", "no-store");
    return new Response(null, { status: 204, headers: headers });
  } catch (error) {
    console.error("delete object failed", error);
    return storageUnavailable();
  }
}

async function handleApi(request, env) {
  if (typeof env.APP_PIN !== "string" || env.APP_PIN.length === 0) {
    return json({ error: "Server is not configured. Set APP_PIN and the R2 secrets first." }, 503);
  }
  if (!(await pinMatches(request.headers.get("X-App-Pin"), env.APP_PIN))) {
    return json({ error: "Unauthorized." }, 401);
  }
  const storage = readStorageConfig(env);
  if (!storage) {
    return json({ error: "Server storage is not configured. Set the R2 environment variables." }, 503);
  }
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/api/upload-url") {
    return handleUploadUrl(request, env, storage);
  }
  if (path === "/api/files") {
    return handleListFiles(request, storage);
  }
  if (path === "/api/download-url") {
    return handleDownloadUrl(request, url, storage);
  }
  if (path === "/api/preview-url") {
    return handlePreviewUrl(request, url, storage);
  }
  if (path === "/api/preview-image") {
    return handlePreviewImage(request, url, env, storage);
  }
  if (path.indexOf("/api/files/") === 0) {
    return handleDeleteFile(request, path.slice("/api/files/".length), storage);
  }
  return json({ error: "Not found." }, 404);
}

function storageOrigins(env) {
  let origins = "https://*.r2.cloudflarestorage.com";
  if (env.R2_ENDPOINT) {
    try {
      origins += " " + new URL(env.R2_ENDPOINT).origin;
    } catch (error) {
      // Ignore a malformed optional endpoint; the default storage origin stays allowed.
    }
  }
  return origins;
}

function htmlContentSecurityPolicy(env) {
  const origins = storageOrigins(env);
  return (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
    "connect-src 'self' " + origins + "; img-src 'self' blob: " + origins + "; media-src " + origins + "; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
}

async function serveAsset(request, env) {
  if (!env.ASSETS) {
    return new Response("Not found.", { status: 404 });
  }
  const response = await env.ASSETS.fetch(request);
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  const contentType = headers.get("Content-Type") || "";
  if (contentType.indexOf("text/html") === 0) {
    headers.set("Content-Security-Policy", htmlContentSecurityPolicy(env));
    headers.set("Cache-Control", "no-cache");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: headers
  });
}

function isLocalHostname(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

function redirectToHttps(url) {
  url.protocol = "https:";
  const headers = securityHeaders();
  headers.set("Location", url.toString());
  return new Response(null, { status: 308, headers: headers });
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.protocol === "http:" && !isLocalHostname(url.hostname)) {
        return redirectToHttps(url);
      }
      if (url.pathname === "/api" || url.pathname.indexOf("/api/") === 0) {
        return await handleApi(request, env);
      }
      return await serveAsset(request, env);
    } catch (error) {
      console.error("unhandled error", error);
      return json({ error: "Unexpected server error." }, 500);
    }
  }
};
