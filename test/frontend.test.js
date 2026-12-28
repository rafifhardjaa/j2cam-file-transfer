import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import * as acorn from "acorn";

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
const workerSource = fs.readFileSync(path.join(root, "src/worker.js"), "utf8");
const storageSource = fs.readFileSync(path.join(root, "src/storage.js"), "utf8");
const readme = fs.readFileSync(path.join(root, "readme.md"), "utf8");
const envExample = fs.readFileSync(path.join(root, ".env.example"), "utf8");
const corsExample = JSON.parse(fs.readFileSync(path.join(root, "r2-cors.example.json"), "utf8"));
const gitignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8");

function extractScript(source) {
  const match = /<script>([\s\S]*?)<\/script>/.exec(source);
  expect(match).toBeTruthy();
  return match[1];
}

function extractCss(source) {
  const match = /<style>([\s\S]*?)<\/style>/.exec(source);
  expect(match).toBeTruthy();
  return match[1];
}

describe("frontend ES5 constraint", () => {
  const script = extractScript(html);

  it("parses as strict ES5", () => {
    expect(function () {
      acorn.parse(script, { ecmaVersion: 5 });
    }).not.toThrow();
  });

  it("contains none of the forbidden client syntax or APIs", () => {
    const forbidden = [
      { label: "arrow function", pattern: /=>/ },
      { label: "template literal", pattern: /`/ },
      { label: "let declaration", pattern: /\blet\s+[A-Za-z_$]/ },
      { label: "const declaration", pattern: /\bconst\s+[A-Za-z_$]/ },
      { label: "async keyword", pattern: /\basync\b/ },
      { label: "await keyword", pattern: /\bawait\b/ },
      { label: "fetch call", pattern: /(^|[^A-Za-z0-9_$])fetch\s*\(/ },
      { label: "Promise", pattern: /\bPromise\b/ },
      { label: "optional chaining", pattern: /\?\./ },
      { label: "nullish coalescing", pattern: /\?\?/ },
      { label: "class syntax", pattern: /\bclass\s+[A-Za-z_$]/ },
      { label: "for..of", pattern: /\bfor\s*\([^)]*\bof\b/ },
      { label: "spread", pattern: /\.\.\./ }
    ];
    for (const rule of forbidden) {
      expect(rule.pattern.test(script), rule.label).toBe(false);
    }
  });

  it("uses XHR upload progress and sends files sequentially", () => {
    expect(script).toContain("new XMLHttpRequest()");
    expect(script).toContain("xhr.upload");
    expect(script).toContain("upload.onprogress");
    expect(script).toContain("xhr.send(file)");
    expect(script).toContain("pendingFiles.shift()");
    expect(script).not.toContain("Promise.all");
    expect(script).not.toContain("canvas");
    expect(script).not.toContain("FileReader");
    const progressCalls = script.match(/xhr\.send\(/g) || [];
    expect(progressCalls.length).toBe(2);
  });

  it("never resizes or re-encodes files", () => {
    expect(html).not.toContain("<canvas");
    expect(html).not.toContain("toBlob");
    expect(html).not.toContain("toDataURL");
    expect(html).not.toContain("drawImage");
  });

  it("previews media on demand and deletes all files sequentially", () => {
    expect(script).toContain('"/api/preview-image?key="');
    expect(script).toContain('"/api/preview-url?key="');
    expect(script).toContain('createElement("img")');
    expect(script).toContain('createElement("video")');
    expect(script).toContain("URL.createObjectURL");
    expect(script).toContain("URL.revokeObjectURL");
    expect(script).toContain("deleteAllFilesSequentially");
    expect(script).toContain("delete-all-confirm");
    expect(script).toContain("This cannot be undone.");
    expect(script).toContain("removePreviewMedia");
  });

  it("formats upload progress and metadata with the designed strings", () => {
    expect(script).toContain('"Uploading " + position + "/" + batchTotal + ": " + file.name + " (" + percent + "%)"');
    expect(script).toContain("\\u00b7");
    expect(script).toContain("Loading files…");
    expect(script).toContain("Unlocking…");
    expect(script).toContain("Checking…");
  });
});

describe("frontend markup and copy", () => {
  it("has required document semantics", () => {
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>J2 Drop</title>");
    expect(html).toContain("<header");
    expect(html).toContain("<main");
    expect(html).toContain("<footer");
    expect((html.match(/<h1[\s>]/g) || []).length).toBe(1);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).not.toContain("user-scalable=no");
    expect(html).not.toContain("maximum-scale=1");
  });

  it("contains every required label and control", () => {
    const required = [
      "J2 Drop",
      "Original-resolution photo &amp; video transfer.",
      ">Lock<",
      ">Unlock<",
      "Access PIN",
      'inputmode="numeric"',
      'accept="image/*,video/*"',
      "multiple",
      ">Send Files<",
      ">Incoming Files<",
      ">Refresh<",
      ">Delete All<",
      ">Cancel<",
      ">Close<",
      "No files uploaded yet.",
      "Send Files",
      "Preview",
      "Download",
      "Delete",
      "Loading files…",
      'role="progressbar"',
      'role="alert"',
      'aria-live="polite"'
    ];
    for (const text of required) {
      expect(html, text).toContain(text);
    }
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<video");
  });

  it("keeps the design palette, layout, and performance constraints", () => {
    const css = extractCss(html);
    const colors = [
      "#008080", "#ECE9D8", "#FFFFFF", "#E5DFD3",
      "#0A246A", "#3A6EA5", "#ACA899", "#404040", "#808080",
      "#7A1C1C", "#B85C5C", "#5E1515", "#2C2825", "#6B655E",
      "#F3E4E4", "#EAD4D4", "#E0C2C2", "#2E6F40"
    ];
    for (const color of colors) {
      expect(html.toUpperCase(), color).toContain(color);
    }
    expect(css).toContain("max-width: 560px");
    expect(css).toContain("height: 8px");
    expect(css).toContain("-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif");
    expect(css).toContain("min-height: 44px");
    expect(css).toContain("cursor: pointer");
    expect(css).toContain("cursor: not-allowed");
    expect(css).not.toContain("backdrop-filter");
    expect(css).not.toContain("box-shadow");
    expect(css).not.toContain("@font-face");
    expect(css).not.toContain("@import");
    expect(css).not.toContain("animation");
    expect(css).not.toContain("transition");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
  });

  it("does not contain em dashes in authored files", () => {
    const authored = [html, workerSource, storageSource, readme, envExample, JSON.stringify(corsExample)];
    for (const text of authored) {
      expect(text).not.toContain("\u2014");
    }
  });
});

describe("deployment artifacts", () => {
  it("documents every required environment variable and ignores secret files", () => {
    const required = [
      "APP_PIN",
      "R2_ACCOUNT_ID",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET_NAME",
      "MAX_FILE_SIZE_MB",
      "R2_ENDPOINT"
    ];
    for (const name of required) {
      expect(envExample, name).toContain(name + "=");
    }
    for (const pattern of [".env", ".env.*", "!.env.example", ".dev.vars", "r2-cors.local.json"]) {
      expect(gitignore, pattern).toContain(pattern);
    }
    expect(readme).toContain("wrangler secret put APP_PIN");
    expect(readme).toContain("r2 bucket cors set");
  });

  it("ships a private-origin R2 CORS example with only R2-supported methods", () => {
    expect(Array.isArray(corsExample.rules)).toBe(true);
    expect(corsExample.rules.length).toBeGreaterThan(0);
    const allowedMethods = new Set(["GET", "PUT", "POST", "DELETE", "HEAD"]);
    for (const rule of corsExample.rules) {
      expect(rule.allowed.origins).toContain("http://localhost:8787");
      expect(rule.allowed.origins.some(function (origin) { return origin.indexOf("YOUR-SUBDOMAIN") !== -1; })).toBe(true);
      expect(rule.allowed.origins).not.toContain("*");
      for (const method of rule.allowed.methods) {
        expect(allowedMethods.has(method), method).toBe(true);
      }
      expect(rule.allowed.methods).not.toContain("POST");
      expect(rule.allowed.methods).not.toContain("DELETE");
      expect(rule.allowed.headers).toContain("Content-Type");
    }
  });
});

describe("backend source contracts", () => {
  it("pins presign expiries to 300s and 900s", () => {
    expect(workerSource).toContain("UPLOAD_URL_TTL_SECONDS = 300");
    expect(workerSource).toContain("DOWNLOAD_URL_TTL_SECONDS = 900");
    expect(workerSource).toContain("DEFAULT_MAX_FILE_SIZE_MB = 300");
  });

  it("checks the PIN in constant time over SHA-256 digests", () => {
    expect(workerSource).toContain("crypto.subtle.digest(\"SHA-256\"");
    expect(workerSource).toContain("difference |= a[i] ^ b[i]");
    expect(workerSource).toContain("X-App-Pin");
  });

  it("never hardcodes real secrets", () => {
    expect(workerSource).not.toMatch(/APP_PIN\s*=\s*["'][^"']+["']/);
    expect(storageSource).not.toMatch(/secretAccessKey\s*:\s*["'][^"']+["']/);
    expect(html).not.toMatch(/R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID|APP_PIN/);
  });
});
