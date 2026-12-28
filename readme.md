# J2 Drop

A lightweight, cloud-hosted web app for transferring original-resolution photos and videos from a **Samsung Galaxy J2 Prime** to a primary Android phone. No WhatsApp, no compression, no laptop required.

## Documentation Blueprint
This repository includes a complete spec suite:
- `prd.md` - Product goals, user flows, and free-tier cloud architecture.
- `design.md` - Mobile-first Warm Alabaster UI spec tuned for low-RAM legacy devices.
- `rules.md` - Engineering constraints (ES5 compatibility, sequential upload queue, zero compression).
- `security.md` - Private bucket setup, short-lived presigned URLs, PIN authentication, and input validation.

## Stack
- **Compute / API:** Cloudflare Workers (`src/worker.js`).
- **Storage:** Private Cloudflare R2 bucket. Uploads and downloads go directly to R2 through short-lived presigned URLs (PUT: 300s, GET: 900s with attachment disposition).
- **Frontend:** Single static `public/index.html` with inline CSS and ES5 JavaScript, served through the Worker's static assets binding. No build step.

## How It Works
- The browser sends `X-App-Pin` with every API request. The Worker checks it against `APP_PIN` with a constant-time comparison of SHA-256 digests and returns `401` otherwise.
- `POST /api/upload-url` validates the declared MIME type (`image/*` or `video/*`), byte size, and filename, then returns a presigned PUT URL. The raw `File` is uploaded with `XMLHttpRequest` and `upload.onprogress`, one file at a time.
- `GET /api/files` lists the bucket through R2's S3 API and returns newest-first metadata.
- `GET /api/download-url?key=...` checks that the object exists and returns a presigned GET URL with `Content-Disposition: attachment`.
- `GET /api/preview-image?key=...` streams a 1200px WebP preview of an image through the Cloudflare Images binding (`env.IMAGES`) for lighter browser decoding. If the binding is missing or a transform fails, the UI falls back to the original inline preview.
- `GET /api/preview-url?key=...` returns a presigned GET URL with `Content-Disposition: inline` for video previews and image preview fallback.
- `DELETE /api/files/:key` validates the key and deletes the object from R2. The UI's confirmed `Delete All` action calls this route sequentially for the current files.
- Originals are never modified. No list thumbnails, canvas resizing, re-encoding, or metadata stripping happens anywhere. Previews load one file on demand and release it when closed.

## Environment Variables
Copy `.env.example` for reference. For local development create `.dev.vars` (ignored by Git) with the same keys. For production, set them as Worker secrets or variables in the Cloudflare dashboard.

```env
APP_PIN=your-secret-pin
R2_ACCOUNT_ID=your-cloudflare-account-id
R2_ACCESS_KEY_ID=your-r2-access-key
R2_SECRET_ACCESS_KEY=your-r2-secret-key
R2_BUCKET_NAME=j2-drop-private
MAX_FILE_SIZE_MB=300
```

Optional for local or offline testing:

```env
R2_ENDPOINT=http://127.0.0.1:9000
```

Leave `R2_ENDPOINT` unset in production so the Worker uses `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`. Never commit `.env`, `.dev.vars`, or credential files.

## Deploy to Cloudflare

1. Install dependencies and sign in to Wrangler:

   ```bash
   npm install
   npx wrangler login
   ```

2. Create a private R2 bucket. Do not enable public access or a public `r2.dev` URL:

   ```bash
   npx wrangler r2 bucket create j2-drop-private
   ```

3. In the Cloudflare dashboard create an **R2 API token** scoped to Object Read & Write for that bucket. Save the Access Key ID and Secret Access Key.

4. Set the Worker secrets and variables:

   ```bash
   npx wrangler secret put APP_PIN
   npx wrangler secret put R2_ACCESS_KEY_ID
   npx wrangler secret put R2_SECRET_ACCESS_KEY
   ```

   Set `R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, and `MAX_FILE_SIZE_MB` (optional, default `300`) as plain Worker variables in the dashboard or in `wrangler.toml` under `[vars]`.

5. Deploy the Worker:

   ```bash
   npm run deploy
   ```

   Wrangler prints the public HTTPS URL (for example `https://j2-drop.<subdomain>.workers.dev`). Cloudflare serves the Worker over HTTPS.

6. Configure the bucket's CORS policy. Copy `r2-cors.example.json` to a local file, replace `YOUR-SUBDOMAIN` with your deployed origin, and keep only the origins you use (deployed origin plus `http://localhost:8787` for local development). Apply it:

   ```bash
   npx wrangler r2 bucket cors set j2-drop-private --file r2-cors.local.json
   ```

   The policy allows only `PUT`, `GET`, and `HEAD` from those origins with the `Content-Type` request header. R2 answers browser preflight `OPTIONS` requests itself; `OPTIONS` is not a valid entry in R2's `methods` list. CORS is required on the bucket for the browser's direct PUT upload to succeed. Keep the local file out of Git if it names private hosts.

7. Open the deployed URL, enter the PIN, and send a file.

## Local Development
Create `.dev.vars` with `APP_PIN` and R2 settings. `wrangler dev` can use a real R2 bucket, or point `R2_ENDPOINT` at any S3-compatible test server (the CSP automatically allows that endpoint's origin for uploads). The `[images]` binding in `wrangler.toml` enables WebP previews; if it is unavailable locally, image previews fall back to the original inline URL.

Image previews use Cloudflare Images transformations. The Free plan includes 5,000 unique transformations per month, counted once per image per calendar month; no charge applies on the Free plan after that limit, and the UI falls back to the original image preview.

```bash
npm run dev
```

The app is served at `http://localhost:8787`.

## Checks

```bash
npm test
npm run check:worker
```

- `npm test` runs the Worker API tests (auth, validation, traversal rejection, presign expiry and signature verification, preview URLs, list pagination, delete) and frontend checks (ES5 parse, required UI copy, design palette, no em dashes).
- `npm run check:worker` runs `wrangler deploy --dry-run` to validate the Worker bundle and assets.

## Security Notes
- The R2 bucket must stay private. Only temporary presigned URLs are handed to the browser.
- All API routes under `/api/` require the PIN.
- Filenames are stripped of paths and unsafe characters, capped at 120 characters, and prefixed with a millisecond timestamp.
- Keys with `..`, `/`, `\`, or null bytes are rejected for download and delete requests.
- Responses carry `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Robots-Tag: noindex, nofollow`. The HTML page also sends a strict Content-Security-Policy.
- Rotate `APP_PIN` and the R2 API token if the URL is ever shared temporarily.

## Quick Start Prompt for Agentic AI
When handing this folder to your coding agent, you can use:
> Read `prd.md`, `design.md`, `rules.md`, and `security.md`. Implement the complete J2 Drop web application using Cloudflare Workers + R2 (with presigned PUT/GET URLs) and a single ES5-compatible HTML/CSS/JS frontend. Keep everything lightweight and ready for deployment.
