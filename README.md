<div align="center">

# درس‌پک موبایل · DarsPack Mobile

**Your school files, on your phone. Offline-first library and planner, Persian-first, no account needed.**

همه‌ی فایل‌های درسی‌ات (جزوه، نمونه‌سوال، کاربرگ) روی گوشی — کتابخانه و برنامه‌ریزی آفلاین روی دستگاه، فارسی و بدون حساب کاربری.

</div>

DarsPack Mobile is the standalone Android app of the [DarsPack](https://github.com/AFG473319/DarsPack) library, made for Iranian middle-school students. The library lives entirely on the phone: files are copied into the app's own storage, classified by subject, chapter and kind, and searchable offline in Persian. The library, search and planner work offline on-device; the AI assistant (with your own API key and provider) and LAN sync are optional network features. No account is needed.

درس‌پک موبایل نسخهٔ مستقل اندروید کتابخانهٔ درس‌پک است. کتابخانه کاملاً روی گوشی می‌نشیند: فایل‌ها در فضای خود برنامه کپی می‌شوند، بر اساس درس و فصل و نوع دسته‌بندی می‌شوند و به فارسی و آفلاین قابل جست‌وجو هستند. کتابخانه، جست‌وجو و برنامه‌ریزی به‌صورت آفلاین روی گوشی کار می‌کنند؛ دستیار هوش مصنوعی (با کلید و ارائه‌دهندهٔ خودتان) و همگام‌سازی شبکهٔ محلی امکانات اختیاری شبکه‌ای هستند. حساب کاربری لازم نیست.

## Features · امکانات

- **Add files three ways:** the system file picker (multiple files at once), a whole folder, or «Share to درس‌پک» from other apps such as messengers and the file manager. Files are copied into the app-managed library and hashed (SHA-256) at import. Folder imports are capped (500 files, depth, and per-file and total size limits); skipped files are reported instead of being included silently.
- **Classify after every import:** a review step pre-fills subject, chapter and kind from a filename suggestion, and only applies them when you save. The subject is a free-text field with tap-to-fill suggestions, like the desktop combo: type any name, or pick one. Files you skip stay visible under the «بدون درس» (no subject) filter and can be classified later. Metadata (subject, فصل, درس کتاب, kind, tags, note, school year) stays editable per file.
- **Content detection:** the first pages of PDFs (including /Title metadata), Office documents (docx/pptx/odt/odp) and plain-text files are sampled locally; subject, chapter and kind are suggested with a confidence hint, and high-confidence chapter/lesson/kind are stored immediately. Confirmed classifications also teach filename-token hints, so later files from the same class suggest themselves. The toggle lives in Settings.
- **Fast, cancellable imports:** files are copied, hashed, and sampled by a small worker pool with a live progress card (current file and count) and a prominent cancel button that responds during copying, hashing, and sampling alike — hardware back cancels too, and files that already finished before the cancel stay in the library. Sampling reads only what's needed — a bounded PDF prefix and, for Office files, just the wanted ZIP parts — so detection no longer slows imports down the way whole-file decompression used to.
- **Appearance:** dark, light and green palettes matching the desktop themes, with an automatic mode that follows the system light/dark setting and manual overrides in Settings.
- **Movable library and backups:** the library folder can be moved to a folder of your choice from Settings (files are copied over and verified before the switch; old copies are removed only after the new folder is saved), and the library can be exported to a ZIP backup and restored later, with SHA-256 verification for records that carry a hash — records without a hash are restored without it. Backup export and restore enforce fixed size limits, so an over-limit library fails the export instead of producing a backup that restore would reject.
- **Persian-aware search:** «فصل ۳» finds the same files as «فصل 3», and Arabic ي / ك match Persian ی / ک. Half-spaces (ZWNJ) are handled correctly. Kind and subject filters live in one filter sheet with counts.
- **Duplicates are flagged, never deleted:** exact copies (same content) and same-name different-content pairs are marked in the list and explained on the detail screen, where you can jump between the grouped files and decide yourself.
- **Trash with restore:** deleted files move to the in-app trash and can be restored; permanent deletion always asks for an explicit confirmation tap.
- **Sync with the PC over your Wi-Fi:** with sharing on in the desktop app, the phone merges its library with the PC's both ways — scan the QR code in the desktop share window to autofill the address, enter the PIN, review a per-file preview, and sync. Only missing files move; metadata fills blanks only, and deletions never propagate.
- **AI assistant:** an in-app chat (sparkles button on the Library screen, also opening a fresh conversation) backed by your own OpenRouter or Google AI Studio API key, stored in the phone's secure store. The model selector lists each provider's tool-capable models, with a manual model-id override. The assistant can search and read file text, classify and bulk-edit metadata, trash/restore/erase, manage planner tasks (list by today/overdue/upcoming sections, create, edit, complete and delete), open/share/save files, change themes and settings, export and restore backups, sync with the PC (the PIN is typed into the app and never reaches the model), and move the library folder. Assistant replies render Markdown (headings, lists, quotes, inline emphasis and code blocks). Tool activity appears above each reply in a compact timeline. New files enter through the chatbox's paperclip button: attachments are imported into the library before the message is sent and handed to the assistant by id. A separate text-generation model can be configured for auto chat titles; without one, titles come from the first message. When extracted text is empty (scanned pages) and the model supports file/vision input, a dedicated tool sends the PDF or image itself to the model. Runs continue while you browse other screens — confirmations appear above whatever screen you are on, and a finished run leaves a notice. Three access tiers control confirmations — strict (confirms mutations, anything leaving the app, and access; reading file text sends it to your chosen provider), auto (confirms destructive actions, anything leaving the app, access, bulk/trash-shaped writes, and the first file-content read in a chat), and full access (confirms nothing in-app; system pickers, the share sheet and the sync PIN prompt still appear) — set globally in Settings and overridable per chat from the composer's tier menu. Multiple named chats persist on-device.
- **Planning (برنامه‌ریزی):** a free offline to-do list behind the «کتابخانه / برنامه‌ریزی» switch on the home screen. Tasks carry a title, an optional note, a Jalali (شمسی) due date and a planned date-and-time, and are grouped into overdue, today, tomorrow, upcoming, no-date and done. Tasks live in their own on-device store and travel inside the ZIP backup; there is no account, no notification permission and no sync to the desktop app.
- **Open, share, save out:** tapping «باز کردن فایل» hands the stored copy to the phone's viewer app for that file type (explicit MIME type, with a share-sheet fallback when no viewer handles it). «اشتراک‌گذاری» sends the file through the system share sheet, and «ذخیره در دانلودها» copies it into the phone's Downloads folder (picked once, then remembered). The detail screen also shows the stored file's on-device address.

## Screenshots · تصاویر

| | |
|---|---|
| <img src="docs/screenshots/library-dark.png" width="330" alt="Library, dark theme"> | <img src="docs/screenshots/library-light.png" width="330" alt="Library, light theme"> |
| Library (dark) · کتابخانه (تیره) | Library (light) · کتابخانه (روشن) |
| <img src="docs/screenshots/detail.png" width="330" alt="File details"> | <img src="docs/screenshots/import-review.png" width="330" alt="Import review"> |
| File details · جزئیات فایل | Import review · دسته‌بندی فایل‌های تازه |
| <img src="docs/screenshots/settings.png" width="330" alt="Settings"> | <img src="docs/screenshots/sync-preview.png" width="330" alt="Sync preview"> |
| Settings · تنظیمات | Sync preview · پیش‌نمایش همگام‌سازی |

Captures are produced from fixed scenes by the **Screenshots** workflow (see below); the full set of 64 captures is available as that workflow's artifact.

## Development · توسعه

Built with Expo (React Native + TypeScript), Persian-first and RTL.

CI is the source of truth for checks — every push and pull request is verified automatically, so you do not need a full local toolchain set up just to open a change. CI installs dependencies (`npm ci` when `package-lock.json` is present, otherwise `npm install`) and runs:

```sh
npm audit --audit-level=high  # fails on high or critical findings
npm run typecheck   # tsc --noEmit
npm test            # vitest run
npx expo-doctor     # non-blocking report
npx expo export --platform android --output-dir dist-export  # Android bundle smoke check
```

CI additionally builds installable Android test APKs (debug-signed, for testing on a phone only — not store or tag-release builds) and uploads each one as its own workflow artifact for 30 days: an `arm64-v8a` APK, an `armeabi-v7a` APK and a universal APK, each named `darspack-mobile-<version>-<abi>.apk` and signature-verified before upload. Pushing a `v*` tag additionally runs the Release workflow, which builds the same APKs signed with the release keystore from the `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` CI secrets and attaches them to the GitHub Release for that tag; the Release workflow fails if any of those secrets is missing, if the tag version disagrees with the package version, or — when the `RELEASE_CERT_SHA256` repository variable is set — if an APK signer does not match it. The native `android/` project is generated in CI with `expo prebuild` and is not committed. An install signed with the old debug key cannot be updated in place by a release-signed APK: export a ZIP backup first, uninstall the old app, then install the signed APK and restore the backup.

Screenshots of every screen and state are produced by the **Screenshots** workflow: it builds the harness in `src/shots` (fixed scenes rendered on an Android emulator in CI) and uploads raw and clean PNGs as a workflow artifact — runnable manually at any time, and automatically on pull requests that touch app or screenshot sources. Selected captures are kept in `docs/screenshots/` (shown above). See `shots/README.md` for how captures are made and how to add a scene.

To run the app interactively, use the usual Expo scripts once dependencies are installed:

```sh
npm start           # expo start
npm run android     # expo start --android
npm run ios         # expo start --ios
```

## Status · وضعیت

Version 0.5.0: standalone on-device library — import by picker, folder or share intent, with pooled imports, live progress and responsive cancellation (prominent cancel button, hardware back cancels too), original filenames preserved through import, sync, share and export; classification review with filename and content suggestions; Persian search and one filter sheet; paper-and-ink UI with ruled file lists, motion throughout (screen transitions, list entrances, press and selection feedback, all respecting reduce-motion) and the eight family palettes, dark/light with system-following mode; movable library folder; ZIP backup and restore; duplicate/conflict flags; trash and restore; open/share/save-to-Downloads actions with the stored file's address on the detail screen; LAN sync with the desktop app (QR address scan, per-file preview, two-way merge, progress and result summary); AI assistant with OpenRouter/Google providers, fetched model lists, secure-store keys, tiered tool confirmations, chat attachments, background-continuing runs, and persisted multi-chat conversations.
