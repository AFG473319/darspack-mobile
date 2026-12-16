# Screenshots · اسکرین‌شات‌ها

Deterministic screenshots of every screen and state, produced in CI
on an Android emulator and uploaded as a workflow artifact. Used
for bug diagnosis and for picking website/README images.

## How it works

- The shots build is the normal app with the entry point swapped:
  the workflow replaces `index.ts` with `src/shots/ShotsApp`, which
  renders one fixed scene per deep link
  (`darspack://shots?scene=<id>&palette=<name>`) using fixture data
  (`src/shots/fixtures.ts`), a forced palette, and a hidden status
  bar. Production builds are unaffected.
- `shots/manifest.json` lists the scene × palette captures. A test
  (`src/shots/scenes.test.ts`, runs in the regular check job) keeps
  it in sync with the scene registry (`src/shots/sceneIds.ts`):
  every scene is captured at least once, no unknown ids/palettes.
- `shots/capture.sh` drives the emulator over adb: one deep link
  per entry, a settle wait, then a screencap. `shots/crop.py` then
  derives the clean set (system-bar strips cropped) and a labeled
  contact sheet from the raw captures.
- The workflow (`.github/workflows/screenshots.yml`) runs manually
  (`workflow_dispatch`, with an optional comma-separated scene
  filter) and automatically on pull requests that touch app or
  screenshot sources.

## Getting the images

Actions → **Screenshots** → open a run → download the
`darspack-screenshots-<run>` artifact. Inside:

- `raw/` — full-screen emulator captures (status/nav bars included).
- `clean/` — app-only images (1080 px wide), plus `contact-sheet.png`
  with a thumbnail of every capture for a quick overview.
- `logcat.txt` — device log from the capture run, for failures.

File names are `<scene>__<palette>.png`. Palettes: `dark` (every
scene), plus `light`, `green`, `green_light`, `pink`, `pink_light`,
`yellow`, `yellow_light` for the library, settings and detail
screens. Copy chosen `clean/` images wherever they are needed
(README, website); nothing is committed automatically.

## Emulator profile and crop tuning

Profile: Pixel 6 class AVD, API 35, `google_apis`, x86_64,
1080×2400. The status bar is hidden at capture time (hidden
status bar in the harness root plus immersive-full on the
emulator). The gesture-navigation pill is not hidden by immersive
mode on this profile, so `shots/crop.py` paints over the bottom
`--pill-rows` (default 36) by extending the last content row
downward instead of cropping app pixels away. If a profile change
shows bars in `clean/`, adjust `--pill-rows`/`--top`/`--bottom`
in `shots/crop.py` and re-derive from the downloaded `raw/` set —
no new capture run is needed for crop-only changes.

## Adding a scene

1. Add the id to `SHOT_SCENE_IDS` in `src/shots/sceneIds.ts`.
2. Render it in the `renderShotScene` switch in
   `src/shots/scenes.tsx` with fixture data from
   `src/shots/fixtures.ts` (extend the fixtures if a new state
   needs data). Keep fixtures deterministic: fixed dates, hashes,
   sizes.
3. Add at least one `{ "id": ..., "palette": "dark" }` entry to
   `shots/manifest.json` (more palettes if the scene is a good
   palette showcase). The `scenes.test.ts` check fails until this
   is done, so drift surfaces in the normal CI check job.

If the state to capture is internal to a component (an open sheet,
a selection, a dialog), prefer a small optional `initial*` prop on
that component — the pattern already used by the library, trash,
bulk-edit and sync screens — over tap automation. Defaults must
keep production behavior unchanged.

## Not captured (v1 gaps)

- The loading spinner and the import-progress overlay: both belong
  to `AppShell` (`src/App.tsx`), not to a screen component.
- Native `Alert` dialogs, the system file/folder pickers, the
  share sheet and the QR camera preview: operating-system UI or
  hardware-bound surfaces, not app rendering. The camera scanner
  would only show the emulator's virtual scene camera.

## Layout

```
src/shots/            harness app code (fixtures, scenes, root, test)
  ShotsApp.tsx        deep-link root with forced palette
  scenes.tsx          scene id -> real screen component + fixtures
  fixtures.ts         deterministic catalog / detections / sync plan
  sceneIds.ts         scene id registry (pure data)
shots/
  manifest.json       captures to make (scene x palette)
  emulator-run.sh     boot wait + APK install + capture (one shell)
  capture.sh          adb driver (deep link -> settle -> screencap)
  crop.py             clean derivatives + contact sheet
.github/workflows/screenshots.yml
```
