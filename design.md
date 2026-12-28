# Design Specification: J2 Drop

## 1. Visual Direction
Retro desktop software from the late 1990s and Windows XP era: a teal desktop holds a beige application window with a blue gradient title bar, beveled controls, sunken input fields, an inset file list, and a status bar footer. Because the primary sender is a legacy Samsung J2 Prime (5-inch 540×960 qHD screen, 1.5GB RAM), the retro look is built only from borders, flat fills, and two lightweight gradients. It must **never** compromise rendering speed or memory.

### Palette
- **Desktop Canvas:** `#008080` (Classic Teal)
- **Window Face:** `#ECE9D8` (Luna Beige)
- **Highlight / Field Surface:** `#FFFFFF`
- **Bevel Mid Shadow:** `#ACA899`
- **Inset Shadow:** `#808080`
- **Bevel Dark Shadow:** `#404040`
- **Title Bar Start:** `#0A246A` (Navy)
- **Title Bar End:** `#3A6EA5` (Steel Blue)
- **Primary Accent:** `#7A1C1C` (Dark Crimson) for primary actions, focus, errors, and danger
- **Primary Accent Highlight:** `#B85C5C` for the raised bevel
- **Primary Accent Pressed:** `#5E1515`
- **Text Primary:** `#2C2825` (Deep Charcoal)
- **Text Secondary:** `#6B655E` (Warm Slate)
- **Hover / Track Fill:** `#E5DFD3`
- **Danger Background:** `#F3E4E4` with `#7A1C1C` text; hover `#EAD4D4`, pressed `#E0C2C2`
- **Success Indicator:** `#2E6F40`

The accent is reserved for the primary action, focus rings, error copy, and destructive controls. Download uses the title-bar navy; secondary actions use the beige raised button.

## 2. Performance & Compatibility Constraints
- **No heavy CSS effects:** Avoid `backdrop-filter`, box shadows, animations, transitions, animated gradients, or parallax. Depth comes from 2px bevel borders (light top/left, dark bottom/right) and simple flat or linear-gradient fills.
- **No heavy icon fonts or SVG bundles:** Use clean text labels for actions.
- **No webfont downloads required:** Use the native system font stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`) for instant first paint.
- **No external assets:** Everything renders with inline CSS and system fonts.

## 3. Layout & Wireframe (Mobile-First, Single Column)
Max container width: `560px`, centered on the teal desktop. The `.shell` is the application window: 3px navy frame, rounded top corners, beige face, title bar, content area, and bottom status bar.

1. **Title Bar (Header):**
   - Blue gradient from `#0A246A` to `#3A6EA5`.
   - Title: `J2 Drop` (18px, bold, white)
   - Subtitle: `Original-resolution photo & video transfer.` (12px, white)
   - Right-aligned beige raised button: `Lock` (clears stored PIN)
2. **PIN Gate Screen (when unauthenticated):**
   - Single grooved card with password/PIN input (`inputmode="numeric"`, sunken white field), error message slot, and full-width raised crimson `Unlock` button.
3. **Upload Card:**
   - Full-width native file picker trigger (`<input type="file" multiple accept="image/*,video/*" />`) styled as a white drop zone with a dashed crimson border (`min-height: 64px`).
   - Summary line showing selected file count and total size (e.g., `4 files selected (48.2 MB)`).
   - Full-width raised crimson button: `Send Files` (disabled while uploading).
   - Progress block (visible only during/after upload):
     - Text status: `Uploading 2/4: VID_20261226.mp4 (62%)`
     - Sunken segmented progress bar (`height: 8px`, white track, crimson blocks; green blocks on success).
4. **Incoming Files Card:**
   - Header row: `Incoming Files` + beige `Refresh` and pale crimson `Delete All` buttons. `Delete All` asks for confirmation in a raised beveled confirmation row and deletes files one at a time.
   - Inset white list box (`2px` sunken border) with items separated by dotted `#ACA899` rules:
     - File name (truncated with ellipsis if long)
     - Metadata line: `12.4 MB · image/jpeg · 10:42 AM`
     - Compact action row: beige `Preview`, navy `Download`, and pale crimson `Delete` raised buttons.
   - On-demand preview overlay styled as a retro dialog window (navy frame, blue gradient title bar, beige face, white sunken media stage): tapping `Preview` loads one item inline, shows a loading or error message, and releases the media when closed. Photos use a 1200px WebP transformation through the Cloudflare Images binding with the original image as fallback; videos stream inline from R2.
   - Empty state: `No files uploaded yet.`
   - **Important:** Do **not** auto-render heavy full-resolution `<img>` or `<video>` thumbnails in the list on the J2 Prime. Previews load only on demand, one file at a time, to avoid decoding dozens of megabytes into RAM.
5. **Status Bar (Footer):**
   - Inset beige pane with a thin sunken border at the bottom of the window.
   - Copy: `Files stay in your private bucket until you delete them.` (12px, muted text).

## 4. Touch Accessibility
- All interactive buttons and inputs must have a minimum tap target height of `44px` for comfortable one-handed use on smaller screens.
- Focus is always visible: `3px` solid crimson outline, switching to white on buttons inside the blue title bar.
- Disabled controls show the not-allowed cursor and a muted beige embossed state.
