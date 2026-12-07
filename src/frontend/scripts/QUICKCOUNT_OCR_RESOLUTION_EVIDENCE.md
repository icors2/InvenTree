# Quick Count OCR failure after PR #12 — evidence

## Hypothesis

PR #12 removed `ImageCapture.takePhoto()` (stale buffer) and snaps by drawing
`<video>` to canvas at `videoWidth`×`videoHeight`. Older Android path used
`takePhoto()` at **sensor resolution** while the preview stream was often **640×480
or similar**, so zxing/Tesseract no longer received enough pixels.

### Square still vs portrait rectangle (user clue)

| | PR #10 working path | PR #12 regression |
|--|---------------------|-------------------|
| On-screen preview | 16∶9 box, `object-fit: cover` | 16∶9 box, `object-fit: contain` → **narrow portrait column** in field mode |
| Bytes uploaded | **`ImageCapture.takePhoto()`** → typically **square** (or 4∶3) sensor JPEG, multi‑MP | Full **stream frame** → tall **portrait rectangle** (e.g. 720×1280) |
| Server layout | No fixed square crop in `placard_read.py`; parser scans whole image | Same — but barcode modules occupy **fewer pixels** on the long edge |

Square stills from **`ImageCapture` were also much higher resolution** (multi‑MP sensor), not just a different aspect. Portrait **low‑res stream** uploads keep the same narrow width (e.g. 720 px) whether or not the JPEG is cropped square — OCR fails when module width in pixels is too small (`test_read_placard_still_fails_at_preview_stream_resolution`, `test_read_placard_still_decodes_at_high_res_square`). The server does not hard-code square aspect.

We still snap **square center-cover** at `min(videoWidth, videoHeight)` so framing matches the old operator habit and **1∶1 preview (`object-fit: cover`)** is WYSIWYG, after negotiating the highest practical square-ish stream.

**Fix:** Request `aspectRatio: 1` + high width/height where supported; preview **1∶1** with `cover` (WYSIWYG); snap via **square center-cover** canvas at `min(videoWidth, videoHeight)` native resolution, JPEG 0.95, **no client downscale**.

Client **1920 / JPEG 0.85 downscale** (PR #11) did not cause empty OCR when the
source was already too small — it only capped large images.

## Backend verification (synthetic placard)

`ShopFloorReadPlacardTests.test_read_placard_still_fails_at_preview_stream_resolution`:

| Upload simulation | Dimensions | Typical bytes | Part decode |
|-------------------|------------|---------------|-------------|
| Full placard still | 3000×4000 | ~hundreds of KB | **Yes** (`SNAP-IPN-77`) |
| Preview-stream canvas | 640×853 | ~tens of KB | **No** (0 barcodes) |

Barcode on the synthetic placard is ~235 px wide on the 3000 px canvas; at 640 px
wide the module bars are too few pixels for zxing-cpp.

Run:

```bash
invoke dev.test --keepdb --runtest=plugin.builtin.barcodes.test_shop_floor_barcode.ShopFloorReadPlacardTests.test_read_placard_still_fails_at_preview_stream_resolution
```

## Code path diff (PR #10 merge `67bc3d8` → master before this fix)

| | PR #10–#12 master | This fix |
|--|-------------------|----------|
| Snap API | `ImageCapture` then canvas fallback | Canvas + `waitForNextPresentedFrame` only |
| Snap pixels | Sensor photo **or** `videoWidth`×`videoHeight` | `videoWidth`×`videoHeight` |
| `getUserMedia` | `ideal` 1280×720 | `ideal` 1920×1080, `min` long edge 1280 + `applyConstraints` |
| Client upload | Downscale to 1920, JPEG 0.85 | **Native** dimensions, JPEG **0.95** |

Field scan and placard share `ingestStill` → `preparePlacardUploadJpeg` →
`POST /plugin/shopfloorbarcode/read-placard/` (unchanged field name `image`).

## Server upload limits

| Limit | Value | Location |
|-------|-------|----------|
| Plugin read | 12 MiB per request | `placard_read.MAX_IMAGE_BYTES` |
| OCR-qty endpoint | 6 MiB read | `shop_floor_barcode.py` |
| Django default in-memory POST | 2.5 MiB | Django `DATA_UPLOAD_MAX_MEMORY_SIZE` (larger files use temp disk) |

Typical native snap (1920×1080 JPEG ~0.95): **~400 KiB–1.5 MiB**. 12 MP portrait
can be **2–8 MiB** — still under plugin cap; may spill to disk above 2.5 MiB.

## Debug logging (no secrets)

With `?debug=1`, snap flow logs `take_snap_ok` and `upload_prepared` with
`width`, `height`, `longEdge`, `bytes`, `trackWidth`, `trackHeight`,
`meetsMinCapture`.

## Frontend guards

```bash
yarn test:quickcount-camera-stream
yarn test:quickcount-placard-upload
yarn test:quickcount-snap-repro
```
