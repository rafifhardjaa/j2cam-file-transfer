# Design Specification: J2 Drop

## 1. Visual Direction
Clean, warm, and functional minimalism inspired by a **Warm Alabaster** canvas with **Dark Crimson** accents. Because the primary sender is a legacy Samsung J2 Prime (5-inch 540×960 qHD screen, 1.5GB RAM), aesthetics must **never** compromise rendering speed or memory.

### Palette
- **Background Canvas:** `#F5F2EB` (Warm Alabaster)
- **Surface Card:** `#FFFFFF` (Pure White, subtle `1px solid #E5DFD3` border)
- **Primary Accent:** `#7A1C1C` (Dark Crimson) — primary actions, branding
- **Primary Accent Pressed:** `#5E1515`
- **Text Primary:** `#2C2825` (Deep Charcoal)
- **Text Secondary:** `#6B655E` (Warm Slate)
- **Danger / Delete Background:** `#F3E4E4` with `#7A1C1C` text
- **Success Indicator:** `#2E6F40`

## 2. Performance & Compatibility Constraints
- **No heavy CSS effects:** Avoid `backdrop-filter: blur(...)` cascades, animated gradients, box-shadow stacks, or parallax—older mobile WebKit/Blink engines stutter and consume excess memory.
- **No heavy icon fonts or SVG bundles:** Use lightweight inline SVG icons (`<= 18px`) or clean text labels for actions.
- **No webfont downloads required:** Use the native system font stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`) for instant first paint.

## 3. Layout & Wireframe (Mobile-First, Single Column)
Max container width: `560px`, centered, `16px` horizontal padding.

1. **Header:**
   - Title: `J2 Drop` (20px, bold, `#7A1C1C`)
   - Subtitle: `Original-resolution photo & video transfer.` (13px, `#6B655E`)
   - Right-aligned subtle button: `Lock` (clears stored PIN)
2. **PIN Gate Screen (when unauthenticated):**
   - Single centered card with password/PIN input (`inputmode="numeric"`), error message slot, and full-width `Unlock` button.
3. **Upload Card:**
   - Full-width native file picker trigger (`<input type="file" multiple accept="image/*,video/*" />`) styled clearly for touch (`min-height: 44px`).
   - Summary line showing selected file count and total size (e.g., `4 files selected (48.2 MB)`).
   - Full-width primary button: `Send Files` (disabled while uploading).
   - Progress block (visible only during/after upload):
     - Text status: `Uploading 2/4: VID_20261226.mp4 (62%)`
     - Simple flat horizontal progress bar (`height: 8px`, `#E5DFD3` track, `#7A1C1C` fill).
4. **Incoming Files Card:**
   - Header row: `Incoming Files` + compact `Refresh` and `Delete All` buttons. `Delete All` asks for confirmation and deletes files one at a time.
   - Clean vertical list of items separated by `1px solid #EEE`:
     - File name (truncated with ellipsis if long)
     - Metadata line: `12.4 MB · image/jpeg · 10:42 AM`
     - Compact action row: `Preview` (quiet button), `Download` (dark charcoal `#2C2825` button) and `Delete` (muted crimson `#F3E4E4` button).
   - On-demand preview overlay: tapping `Preview` loads one item inline, shows a loading or error message, and releases the media when closed. Photos use a 1200px WebP transformation through the Cloudflare Images binding with the original image as fallback; videos stream inline from R2.
   - Empty state: `No files uploaded yet.`
   - **Important:** Do **not** auto-render heavy full-resolution `<img>` or `<video>` thumbnails in the list on the J2 Prime. Previews load only on demand, one file at a time, to avoid decoding dozens of megabytes into RAM.

## 4. Touch Accessibility
- All interactive buttons and inputs must have a minimum tap target height of `44px` for comfortable one-handed use on smaller screens.
