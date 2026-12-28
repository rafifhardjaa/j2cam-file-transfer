# Security Specification: J2 Drop

Even though **J2 Drop** is a personal utility, hosting it on a public URL means anyone who discovers the domain could exhaust free-tier storage or access private photos/videos if left unprotected.

## 1. Access Control (PIN Gate)
- Protect **all** API routes (`/api/upload-url`, `/api/files`, `/api/download-url`, `/api/preview-url`, `/api/preview-image`, `/api/files/:key`) with a server-side secret check.
- Compare the provided passcode against `process.env.APP_PIN` (or Cloudflare Worker secret `env.APP_PIN`) using a constant-time comparison where available.
- Reject missing or invalid credentials with `401 Unauthorized`.
- Do **not** expose raw storage bucket credentials or permanent public bucket URLs to the frontend.

## 2. Object Storage Security
- Keep the Cloudflare R2 or Supabase Storage bucket **Private** (disable public read/list access).
- Issue **short-lived presigned URLs**:
  - Upload (`PUT`) URL expiry: **5 minutes (300s)**.
  - Download (`GET`) URL expiry: **15 minutes (900s)** with `Content-Disposition: attachment`.
  - Preview (`GET`) URL expiry: **15 minutes (900s)** with `Content-Disposition: inline` and the same key validation and PIN gate.
  - WebP image previews are served only through the PIN-protected `/api/preview-image` route with `Cache-Control: no-store`; temporary blob URLs live only while the preview is open.
- Enforce strict CORS rules on the storage bucket allowing only your deployed frontend origin (plus `localhost` during local development) and only `PUT`, `GET`, `HEAD`, `OPTIONS`.

## 3. Input Validation & Abuse Prevention
- **MIME Type Allowlist:** Only generate presigned upload URLs for `image/*` and `video/*` content types.
- **Max File Size Check:** Validate the client-declared `size` before issuing a presigned upload URL (e.g., reject files over `300 MB` by default, configurable via `MAX_FILE_SIZE_MB`).
- **Filename Sanitization:** Strip directory paths and unsafe characters using a strict regex (`[^a-zA-Z0-9._-]`) and cap filename length at 120 characters.
- **No Directory Traversal:** Reject any delete or download key containing `..`, `/`, or null bytes.

## 4. Transport & Headers
- Serve exclusively over **HTTPS**.
- Include minimal defensive response headers on HTML and API responses:
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `X-Robots-Tag: noindex, nofollow` (prevent search engines from indexing your personal dropbox)

## 5. Secrets Management
- Never commit `.env` or credential JSON files to Git.
- Rotate `APP_PIN` and storage API tokens periodically if the URL is ever shared temporarily.
