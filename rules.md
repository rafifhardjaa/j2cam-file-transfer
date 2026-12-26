# Engineering & Agentic AI Rules: J2 Drop

These rules govern any agentic AI or developer building, modifying, or deploying **J2 Drop**.

## 1. Legacy Browser Compatibility (Samsung J2 Prime)
- **ES5 Client-Side JavaScript Only:** In the frontend JS served to the browser, strictly use `var`, standard `function` declarations, `XMLHttpRequest` (for reliable upload progress events), and traditional `for` loops.
- **Forbidden in client JS:** Do not use `async/await`, optional chaining (`?.`), nullish coalescing (`??`), `fetch()` without polyfills, arrow functions (`=>`), `const`/`let`, or heavy npm client bundles.
- **Sequential Upload Queue:** Always upload files **one at a time** (inside an `onLoad` / callback chain). Never upload multiple files concurrently (`Promise.all` style), as this will crash the J2 Prime browser tab due to RAM limits.

## 2. Original Quality Guarantee
- Never draw images to `<canvas>` to resize, re-encode, or strip EXIF data.
- Never apply server-side image/video compression.
- Always stream or upload the exact raw `File` binary received from `<input type="file">`.
- Always serve downloads with `Content-Disposition: attachment; filename="..."` so mobile browsers save the original file directly instead of playing/opening it inline and forcing manual "Save As".

## 3. Architecture & Code Discipline
- Keep the frontend as a single lightweight HTML file (or minimal static assets) with zero build-step bloat.
- Use **presigned PUT URLs** for uploads to object storage (Cloudflare R2 or Supabase Storage) so large videos do not hit serverless body size limits (e.g., Vercel 4.5MB limit).
- Sanitize all filenames before generating object keys: strip path traversal characters (`../`, `/`, `\`) and non-alphanumeric symbols except `.`, `_`, and `-`.
- Prefix object keys with a sortable timestamp (e.g., `1766721000000_IMG_001.jpg`) to avoid accidental overwrites and allow simple chronological sorting.

## 4. Cleanliness & Repo Structure
- Keep secrets strictly in environment variables (`.env` / platform secrets)—never hardcode API keys, R2 credentials, or the access PIN in source files.
- Provide a `.env.example` documenting every required variable.
- Keep responses and UI copy concise, direct, and free of placeholder lorem ipsum.
