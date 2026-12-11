<div align="center">

# درسپک موبایل · DarsPack Mobile

**Your school files, on your phone. Offline, Persian-first, no account needed.**

همه‌ی فایل‌های درسی‌ات (جزوه، نمونه‌سوال، کاربرگ) روی گوشی — فارسی، آفلاین و بدون حساب کاربری.

</div>

DarsPack Mobile is the standalone Android app of the [DarsPack](https://github.com/AFG473319/DarsPack) library, made for Iranian middle-school students. The library lives entirely on the phone: files are copied into the app's own storage, classified by subject, chapter and kind, and searchable offline in Persian. No account, no network connection and no other device are needed.

درسپک موبایل نسخهٔ مستقل اندروید کتابخانهٔ درسپک است. کتابخانه کاملاً روی گوشی می‌نشیند: فایل‌ها در فضای خود برنامه کپی می‌شوند، بر اساس درس و فصل و نوع دسته‌بندی می‌شوند و به فارسی و آفلاین قابل جست‌وجو هستند. نه حساب کاربری لازم است، نه اینترنت و نه دستگاه دیگری.

## Features · امکانات

- **Add files three ways:** the system file picker (multiple files at once), a whole folder, or «Share to درسپک» from other apps such as messengers and the file manager. Files are copied into the app-managed library and hashed (SHA-256) at import.
- **Classify after every import:** a review step pre-fills subject, chapter and kind from a filename suggestion, and only applies them when you save. Files you skip stay visible under the «بدون درس» (no subject) filter and can be classified later. Metadata (subject, فصل, درس کتاب, kind, tags, note, school year) stays editable per file.
- **Persian-aware search:** «فصل ۳» finds the same files as «فصل 3», and Arabic ي / ك match Persian ی / ک. Half-spaces (ZWNJ) are handled correctly. Kind and subject filters live in one filter sheet with counts.
- **Duplicates are flagged, never deleted:** exact copies (same content) and same-name different-content pairs are marked in the list and explained on the detail screen, where you can jump between the grouped files and decide yourself.
- **Trash with restore:** deleted files move to the in-app trash and can be restored; permanent deletion always asks for an explicit confirmation tap.
- **Open anywhere:** tapping «باز کردن فایل» hands the stored copy to the phone's viewer app for that file type.

## Development · توسعه

Built with Expo (React Native + TypeScript), Persian-first and RTL.

CI is the source of truth for checks — every push and pull request is verified automatically, so you do not need a full local toolchain set up just to open a change. CI installs dependencies and runs:

```sh
npm install --no-audit --no-fund
npm run typecheck   # tsc --noEmit
npm test            # vitest run
npx expo-doctor     # non-blocking report
npx expo export --platform android --output-dir dist-export  # Android bundle smoke check
```

CI additionally builds installable Android test APKs (signed with the debug key — for testing on a phone, not store releases) and uploads each one as its own workflow artifact for 30 days: an `arm64-v8a` APK, an `armeabi-v7a` APK and a universal APK, each named `darspack-mobile-<version>-<abi>.apk` and signature-verified before upload. The native `android/` project is generated in CI with `expo prebuild` and is not committed. Real release signing with a guarded keystore is planned for store builds later.

To run the app interactively, use the usual Expo scripts once dependencies are installed:

```sh
npm start           # expo start
npm run android     # expo start --android
npm run ios         # expo start --ios
```

## Status · وضعیت

Version 0.2.0: standalone on-device library — import by picker, folder or share intent; classification review with filename suggestions; Persian search and one filter sheet; duplicate/conflict flags; trash and restore.
