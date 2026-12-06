# Quick Count placard snap — repro evidence

Run from `src/frontend`:

```bash
yarn test:quickcount-snap-repro
```

## Setup

Headless Chromium (Playwright) loads `quickCountSnapRepro.harness.html`:

- Live preview: `canvas.captureStream(30)` whose hue / `FID:n` label advances over time.
- **Stale `ImageCapture` mock**: `takePhoto()` always returns the JPEG from **frame 0**, mimicking Android Chrome where `ImageCapture` lags the visible `<video>` frame.

## Bug 1 — wrong/stale frame on Snap (master / PR #11 path)

| Check | Result |
|-------|--------|
| Capture path | `preview_image_capture` (`ImageCapture.takePhoto` before canvas fallback) |
| Live `FID` at capture | 62 (stream advanced well past frame 0) |
| Snap pixels match live at capture time | **false** |
| Canvas-only path + `waitForNextPresentedFrame` | **true** (live `FID` 80) |
| 1920 / JPEG 0.85 downscale on fresh snap | center RGB delta **0** vs source; still distinct from stale master JPEG |

**Conclusion:** Not caused by upload downscale or stream reuse alone — **`ImageCapture` returned a stale buffer** while the preview showed a current frame.

## Bug 2 — Retake photo (master UX)

State machine mirroring `QuickCountSharedScanner` on `master`:

| Action | In review UI? |
|--------|----------------|
| After initial snap | yes |
| After **Retake** (master: `releaseSnapAssets` + immediate `performInPageSnap`) | **yes** (`snapId` increments) |
| After **Retake** (fixed: clear review + `resumeLivePreview`, no auto-snap) | **no** |

**Conclusion:** Retake called `performInPageSnap()` immediately, so the user never returned to the live preview (same as pressing snap again while still in review).
