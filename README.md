<div align="center">

# درسپک موبایل · DarsPack Mobile

**Your school files, on your phone. Offline, Persian-first, no account needed.**

همه‌ی فایل‌های درسی‌ات (جزوه، نمونه‌سوال، کاربرگ) روی گوشی — فارسی، آفلاین و بدون حساب کاربری.

</div>

DarsPack Mobile is the phone companion to the desktop [DarsPack](https://github.com/AFG473319/DarsPack) app, made for Iranian middle-school students. It connects to the desktop library over your home Wi-Fi, so you can browse, search and filter your class notes (جزوه), sample exams (نمونه‌سوال) and worksheets (کاربرگ) from your phone. When the desktop app is not reachable, the mobile app falls back to built-in sample data so you can still explore the interface offline.

Uploading files from the phone and classifying them into subjects are planned for later versions. The current base version focuses on browsing, searching and filtering.

درسپک موبایل همراه گوشیِ نسخه‌ی دسکتاپ درسپک است. روی شبکه‌ی خانگی (Wi-Fi) به کتابخانه‌ی دسکتاپ وصل می‌شود و می‌توانی جزوه‌ها، نمونه‌سوال‌ها و کاربرگ‌ها را روی گوشی مرور، جست‌وجو و فیلتر کنی. وقتی دسکتاپ در دسترس نباشد، برنامه با داده‌های نمونه ادامه می‌دهد تا رابط کاربری را آفلاین هم ببینی. آپلود و دسته‌بندی فایل‌ها از روی گوشی در نسخه‌های بعدی می‌آید.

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

On every push to `main`, CI additionally builds installable Android test APKs (signed with the debug key — for testing on a phone, not store releases) and uploads them as workflow artifacts for 30 days: `arm64-v8a` and `armeabi-v7a` splits, plus a universal APK. The native `android/` project is generated in CI with `expo prebuild` and is not committed. Real release signing with a guarded keystore is planned for store builds later.

To run the app interactively, use the usual Expo scripts once dependencies are installed:

```sh
npm start           # expo start
npm run android     # expo start --android
npm run ios         # expo start --ios
```

## Status · وضعیت

Base scaffold (v0.1.0): browse/search/filter school files from the desktop library over home Wi-Fi, with sample data when not connected. Upload and classification arrive in later versions.
