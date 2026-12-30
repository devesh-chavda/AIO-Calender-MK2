# AIO Calender MK2 (v3.2.0)

[![Release](https://img.shields.io/badge/release-v3.2.0--production-blue.svg)](https://github.com/devesh-chavda/AIO-Calender-MK2/releases/tag/v3.2.0)
[![Platform](https://img.shields.io/badge/platform-Android%207.0%20to%2017%2B%20%7C%20Windows%20x64%20%7C%20Web-brightgreen.svg)](#downloads-v320)
[![React](https://img.shields.io/badge/React-19.2-blue?logo=react)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-8.3-646CFF?logo=vite)](https://vitejs.dev/)
[![Capacitor](https://img.shields.io/badge/Capacitor-8.5-119EFF?logo=capacitor)](https://capacitorjs.com/)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri)](https://tauri.app/)
[![Firebase](https://img.shields.io/badge/Firebase-v12-FFCA28?logo=firebase)](https://firebase.google.com/)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](#license)

> **AIO Calender MK2** is the second-generation, production-hardened academic management platform built for modern university students and educators. Combining a fast responsive web client, a native Windows x64 Tauri v2 desktop app, and a native Android exact-alarm engine, MK2 ensures you never miss a lecture, lab session, or assignment deadline.

- **Latest GitHub Release (`v3.2.0`)**: [https://github.com/devesh-chavda/AIO-Calender-MK2/releases/tag/v3.2.0](https://github.com/devesh-chavda/AIO-Calender-MK2/releases/tag/v3.2.0)
- **Primary Web URL**: [https://aio-calender-mk2.vercel.app](https://aio-calender-mk2.vercel.app)
- **About & Privacy**: [About](https://aio-calender-mk2.vercel.app/about.html) &bull; [Privacy Policy](https://aio-calender-mk2.vercel.app/privacy.html)
- **Android Application ID**: `com.aiocalendermk2`

---

## Downloads (`v3.2.0`)

Production-hardened release builds incorporating all **P01–P25** security, reliability, and optimization updates are published on [GitHub Releases](https://github.com/devesh-chavda/AIO-Calender-MK2/releases/tag/v3.2.0):

| Platform | File | Size | SHA-256 |
|---|---|---:|---|
| **Android (API 24–36+)** | [`AIO-Calender-MK2.apk`](https://github.com/devesh-chavda/AIO-Calender-MK2/releases/download/v3.2.0/AIO-Calender-MK2.apk) | `1.47 MiB` (`1,545,581` B) | `BD83DA9B7E779A1EC7FC6970F03BF0378D9094CD0B1A5C2A625987916330E96D` |
| **Windows x64 (Portable)** | [`AIO-Calender-MK2-Portable.exe`](https://github.com/devesh-chavda/AIO-Calender-MK2/releases/download/v3.2.0/AIO-Calender-MK2-Portable.exe) | `9.43 MiB` (`9,888,768` B) | `AF173697675A415F83E757F00783A0CF1DA4008B754C4148C2B2FB5AF7E1F5BF` |
| **Windows x64 (Installer)** | [`AIO-Calender-MK2-Setup.exe`](https://github.com/devesh-chavda/AIO-Calender-MK2/releases/download/v3.2.0/AIO-Calender-MK2-Setup.exe) | `2.25 MiB` (`2,358,670` B) | `766466602A5D9C2FFEF8B521A7EFC6FE6AC65F858E335781680837240E739764` |

*(Locally staged in git-ignored `optimized-builds/`; pre-hardening baseline binaries are preserved untouched in `initial-builds/`.)*

---

## Table of Contents

- [Downloads (`v3.2.0`)](#downloads-v320)
- [Overview & The MK2 Evolution](#overview--the-mk2-evolution)
- [Key Features](#key-features)
  - [1. Unified Academic Timetable & Grid Matrix](#1-unified-academic-timetable--grid-matrix)
  - [2. Agenda & Upcoming Deadlines](#2-agenda--upcoming-deadlines)
  - [3. Zero-Battery-Drain Native AlarmClock Engine](#3-zero-battery-drain-native-alarmclock-engine)
  - [4. Universal Android Compatibility (7.0 to 17+)](#4-universal-android-compatibility-70-to-17)
  - [5. OEM & Samsung One UI Battery Optimization Tuning](#5-oem--samsung-one-ui-battery-optimization-tuning)
  - [6. Real-Time Cloud Sync & Offline-First Storage](#6-real-time-cloud-sync--offline-first-storage)
- [Tech Stack](#tech-stack)
- [Project Architecture](#project-architecture)
- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Environment Configuration](#environment-configuration)
  - [Web Development](#web-development)
  - [Building for Production (Web)](#building-for-production-web)
- [Android Build & Deployment](#android-build--deployment)
  - [Capacitor Sync](#capacitor-sync)
  - [Keystore & Release Signing](#keystore--release-signing)
  - [Building the Signed Release APK](#building-the-signed-release-apk)
- [Windows Desktop Build (Tauri v2)](#windows-desktop-build-tauri-v2)
- [Security Invariants & Privacy Guardrails](#security-invariants--privacy-guardrails)
- [Point of Return & Backup Policy](#point-of-return--backup-policy)
- [License](#license)

---

## Overview & The MK2 Evolution

**AIO Calender MK1** originated as an exploratory academic timetable tool. While functional on desktop web, MK1 suffered from the typical pitfalls of hybrid web-wrapped apps:
- Background notifications frequently killed by aggressive Android OEM power management (Samsung, Xiaomi, OnePlus).
- Notification loss upon device reboots.
- Slow cold start times and layout shifts.
- Reliance on web popup authentication that broke inside mobile webviews.

**AIO Calender MK2** is a complete ground-up re-engineering designed for uncompromising production reliability:

| Capability | AIO Calender MK1 | AIO Calender MK2 (v2.0) |
|---|---|---|
| **Android Background Alarms** | Standard Web Notifications / standard alarms (killed by Android Doze) | Native `AlarmManager.setAlarmClock()` that pierces Doze mode with 0% extra battery drain |
| **Device Reboot Resilience** | Alarms lost on phone restart | `AIOBootReceiver` with `directBootAware="true"` reschedules all alarms before unlock |
| **Android OS Support** | Android 10+ only | Universal support from **Android 7.0 (API 24)** up to **Android 17+ (API 36+)** |
| **Lock-Screen Waking** | None | Full-screen intent with `showWhenLocked` and `turnScreenOn` flags |
| **OEM Background Guard** | None | In-app diagnostics & 1-tap deep links to Samsung, Xiaomi, OnePlus auto-start managers |
| **Google Authentication** | Web popup (often blocked on mobile) | Native in-app Google Sign-In with `@codetrix-studio/capacitor-google-auth` + Web OAuth fallback |
| **Cloud Synchronization** | Basic REST sync | Real-time bi-directional Firebase Firestore listeners with offline fallback |
| **Release Signing** | Unsigned debug builds | Production v1, v2, v3, and v4 APK signing schemes with SHA-256 fingerprint verification |

---

## Key Features

### 1. Unified Academic Timetable & Grid Matrix
- **Dual Visual Modes**: Toggle effortlessly between an intuitive **Daily Agenda View** and a comprehensive **Weekly Grid Matrix** spanning 8:00 AM to 8:00 PM.
- **Dynamic Time Marker**: Live indicator highlighting the ongoing lecture and the minutes remaining until class ends.
- **Course Metadata**: Rich cards displaying course name, course code, instructor, classroom/lecture hall, custom color categorization, and syllabus notes.
- **Multi-Semester Organization**: Seamlessly switch between academic terms (e.g., Monsoon 2026, Winter 2026) without data mingling.

### 2. Agenda & Upcoming Deadlines
- **Task & Assignment Hub**: Track assignments, lab reports, project deliverables, and exams.
- **Priority Categorization**: Color-coded badges for High, Medium, and Low urgency tasks.
- **Automated Deadline Warnings**: Custom lead-time alerts configured specifically for upcoming deliverables (e.g., 1 hour, 1 day, or daily reminders).
- **Completion Tracking**: Single-tap task completion with visual strikethroughs and instant cloud sync.

### 3. Zero-Battery-Drain Native AlarmClock Engine
Standard timers and periodic background workers consume CPU cycles and get throttled or terminated by Android's Doze mode. MK2 implements a dedicated native bridge:
- **`AIOAlarmScheduler`**: Registers system alarms using `AlarmManager.setAlarmClock(AlarmClockInfo, pendingIntent)`.
- **System Alarm Priority**: The Android OS guarantees exact execution for alarms scheduled via `AlarmClockInfo`, granting head-of-line execution privileges.
- **Zero Polling**: Zero background services or persistent wake locks while idling, resulting in absolute 0% idle battery consumption.
- **Persistent Storage**: Alarms are serialized to secure device storage via `AIOAlarmStorage`, surviving app updates and process eviction.

### 4. Universal Android Compatibility (7.0 to 17+)
- **Target SDK 35 / Compile SDK 36**: Pre-configured for modern Android 15, 16, and 17+ developer previews.
- **Min SDK 24**: Maintains 100% backward compatibility for legacy devices running Android 7.0 Nougat.
- **Edge-to-Edge & Gesture Navigation**: Fully compatible with Android 15+ edge-to-edge system bar enforcement and predictive back gestures (`enableOnBackInvokedCallback="true"`).

### 5. OEM & Samsung One UI Battery Optimization Tuning
Aggressive battery management software on popular OEM brands (Samsung One UI, Xiaomi HyperOS/MIUI, OnePlus/Oppo OxygenOS/ColorOS, Vivo FuntouchOS, Huawei EMUI) frequently puts calendar apps to sleep:
- **Advanced Settings Menu**: A clean, accessible diagnostic dropdown directly in the app bar.
- **Exemption Inspector**: Instantly reports whether `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` is active and whether `SCHEDULE_EXACT_ALARM` permissions are granted.
- **One-Tap OEM Deep Links**: Direct shortcut intents targeting manufacturer auto-start and memory cleaner whitelists.
- **Instant Test Notification Trigger**: Allows users to immediately verify Heads-Up notification sound, vibration, and banner display.

### 6. Real-Time Cloud Sync & Offline-First Storage
- **Firebase Firestore Live Sync**: Uses snapshot listeners (`onSnapshot`) for instant cross-device updates between laptop, tablet, and smartphone.
- **Offline Resilience**: Full offline availability via cached local storage; changes made offline sync automatically upon reconnection.
- **Strict User Scoping**: Academic schedules are strictly compartmentalized under `/users/{userId}/...` paths, fully protected by hardened Firestore security rules.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Frontend Framework** | [React 19.2](https://react.dev/) |
| **Build Tooling & Bundler** | [Vite 8.3](https://vitejs.dev/) with Rolldown chunk splitting |
| **Styling & Design System** | [Tailwind CSS v4](https://tailwindcss.com/) with Dark Mode support |
| **Mobile Runtime** | [Capacitor 8.5](https://capacitorjs.com/) |
| **Windows Desktop Runtime** | [Tauri v2](https://tauri.app/) (Rust + WebView2, RFC 8252 loopback OAuth) |
| **Native Android Layer** | Java 17, Android SDK 24-36, Jetpack Core, AlarmManager |
| **Authentication** | Firebase Auth + `@codetrix-studio/capacitor-google-auth` |
| **Database & Real-Time Sync**| Cloud Firestore (Firebase SDK v12) |
| **Hosting & Edge Delivery** | [Vercel](https://vercel.com/) (Fluid Compute, Edge Redirects) |

---

## Project Architecture (Modular Monorepo)

```text
aio-calender-mk2/
├── web/                                 # 🌐 Web Frontend & Vercel Target
│   ├── src/                             # React 19 components, sanitizers & sync helpers
│   ├── public/                          # Web assets & externalized init script
│   ├── tests/                           # Web unit/integration tests (47/47)
│   ├── index.html                       # Web entry point
│   ├── desktop-auth.html                # Hardened RFC 8252 loopback OAuth relay
│   ├── vite.config.js                   # Vite bundler & chunk-splitting config
│   ├── eslint.config.js                 # ESLint rules
│   ├── package.json                     # Web-specific dependencies & scripts
│   └── vercel.json                      # Vercel headers, redirects & rewrites
│
├── mobile/                              # 📱 Android Native Project
│   ├── android/                         # Full native Android Studio project (SDK 24-36)
│   │   ├── app/                         # App module, Java sources, R8 rules, manifests
│   │   ├── build.gradle                 # Native Gradle build scripts
│   │   └── variables.gradle             # Global SDK versions (minSdk 24, compileSdk 36)
│   ├── assets/                          # App icon & splash screen sources
│   ├── capacitor.config.json            # Capacitor bridge config (points to ../web/dist)
│   ├── package.json                     # Mobile tooling dependencies & scripts
│   └── scripts/
│       └── patch-google-auth.cjs        # Postinstall patch for Capacitor Google Auth
│
├── desktop/                             # 💻 Windows x64 Native Project (Tauri v2)
│   ├── src-tauri/                       # Rust backend, loopback server, CSP & capabilities
│   ├── README.md                        # Architecture documentation for Windows client
│   └── package.json                     # Desktop run & build scripts
│
├── optimized-builds/                    # 🚀 Hardened v3.2.0 Release Binaries (GIT-IGNORED)
│   ├── AIO-Calender-MK2.apk             # R8-minified signed Android Release APK (1.47 MiB)
│   ├── AIO-Calender-MK2-Portable.exe    # Windows x64 Standalone Portable Executable (9.43 MiB)
│   └── AIO-Calender-MK2-Setup.exe       # Windows x64 NSIS Setup Installer (2.25 MiB)
│
├── initial-builds/                      # 🛡️ Pre-hardening Baseline Binaries (GIT-IGNORED, untouched)
│   ├── AIO-Calender-MK2.apk             # Baseline Android Release APK
│   ├── AIO-Calender-MK2-Portable.exe    # Baseline Windows Portable Executable
│   └── AIO-Calender-MK2-Setup.exe       # Baseline Windows Setup Installer
│
├── checkpoints/                         # 🗄️ Permanent Milestone Backup Bundles/Archives
│
├── .gitignore                           # Strict ignore rules protecting secrets & binaries
├── .vercelignore                        # Strict isolation for Vercel deployment
├── GEMINI.md                            # Project invariants & guardrails
├── package.json                         # Root monorepo workspace & convenience scripts
├── vercel.json                          # Root Vercel build & domain routing configuration
└── README.md                            # Comprehensive production documentation
```

---

## Getting Started

### Prerequisites
- **Node.js**: v20 LTS or higher
- **Package Manager**: `npm` (v10+)
- **Android Studio** (for mobile development): Hedgehog / Ladybug or newer with Android SDK 35/36 installed
- **Java Development Kit**: JDK 17 or JDK 21 (or Android Studio JBR)

### Environment Configuration
Copy the example environment template into `web/`:
```bash
cp .env.example web/.env
```
Populate `web/.env` with your Firebase project credentials:
```env
VITE_FIREBASE_API_KEY=your_api_key
VITE_FIREBASE_AUTH_DOMAIN=aio-calender-mk2.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=aio-calender-mk2
VITE_FIREBASE_STORAGE_BUCKET=aio-calender-mk2.firebasestorage.app
VITE_FIREBASE_MESSAGING_SENDER_ID=your_sender_id
VITE_FIREBASE_APP_ID=your_app_id
VITE_FIREBASE_DATABASE_ID=(default)
VITE_GOOGLE_OAUTH_CLIENT_ID=your_google_oauth_client_id.apps.googleusercontent.com
```

### Web Development
Start the local development server:
```bash
npm run dev
# or: npm --prefix web run dev
```
Navigate to `http://localhost:5173` in your browser.

### Building for Production (Web)
Run the Vite production build:
```bash
npm run build:web
# or: npm --prefix web run build
```
The optimized web distribution will be emitted to `web/dist/`.

---

## Android Build & Deployment

### Capacitor Sync
Export web assets to the native Android platform:
```bash
npm run build:web
cd mobile
npx cap sync android
```

### Keystore & Release Signing
MK2 uses a dedicated release keystore with SHA-256 certificate fingerprints registered in Google Cloud Console and Firebase:
- Keystore file: `mobile/android/app/aio-calender-mk2.keystore` *(git-ignored)*
- Configuration: `mobile/android/keystore.properties` *(git-ignored)*

Verify your `mobile/android/keystore.properties`:
```properties
storePassword=YOUR_KEYSTORE_PASSWORD
keyPassword=YOUR_KEY_PASSWORD
keyAlias=aiocalendermk2
storeFile=aio-calender-mk2.keystore
```

### Building the Signed Release APK
From the root monorepo directory:
```bash
npm run build:mobile
```
Or directly from `mobile/android`:
```bash
cd mobile/android
./gradlew assembleRelease
```
The production R8-minified, signed APK is generated at:
`mobile/android/app/build/outputs/apk/release/app-release.apk`
and staged for distribution at:
`optimized-builds/AIO-Calender-MK2.apk`

> Release signing is **fail-closed**: builds without `mobile/android/keystore.properties` or `MK2_KEYSTORE_PASSWORD` / `MK2_KEY_ALIAS` / `MK2_KEY_PASSWORD` environment variables fail immediately with a `GradleException` (no hardcoded fallback passwords).

---

## Windows Desktop Build (Tauri v2)

Build both the Windows x64 Portable executable and NSIS Setup installer from the root monorepo directory:
```bash
npm run build:desktop
```
Outputs are copied automatically to:
- `optimized-builds/AIO-Calender-MK2-Portable.exe`
- `optimized-builds/AIO-Calender-MK2-Setup.exe`

*(The desktop client does not modify Windows Registry autostart keys; background persistence is managed strictly via the in-memory System Tray lifecycle.)*

---

## Security Invariants & Privacy Guardrails

1. **Zero Secrets in Git or Vercel**: Keystore binaries (`*.keystore`, `*.jks`), `keystore.properties`, private credentials (`*.json`), and environment secrets (`.env*`) are strictly blocked by `.gitignore` and `.vercelignore`.
2. **Authorized Account Isolation**: Testing and user data synchronization are strictly bound to the authorized project administrator account (`Deveshchavda207@gmail.com`).
3. **Hardened Firestore Access Control**: Strict 9-field workspace allowlist, 6-key `notifSettings` validation, `uid`/`createdAt` immutability, `userId` regex & length checks, `email`/`photoURL` validation, and owner-only enforcement (`request.auth.uid == userId`). Verified with `223/223` dual-DB emulator tests and live unauthenticated `HTTP 403` enforcement.
4. **Domain & Header Enforcement**: Primary production traffic is served from `aio-calender-mk2.vercel.app` with hardened `CSP`, `X-Frame-Options: DENY`, `nosniff`, `Permissions-Policy`, `HSTS`, `robots.txt` crawler controls, and `X-Robots-Tag: noindex, nofollow` scoped to `/desktop-auth.html`.

---

## Point of Return & Backup Policy

All verified milestone states are recorded via annotated git tags:
- `v2.0.0-stable-milestone` — Verified v2.0 baseline
- `v3.0.0-stable-milestone` — Windows x64 Native Client & RFC 8252 Loopback OAuth release
- `v3.1.0-pre-testing-checkpoint` — Pre-testing baseline prior to `P01`–`P25` hardening
- [`v3.2.0`](https://github.com/devesh-chavda/AIO-Calender-MK2/releases/tag/v3.2.0) — Production-hardened release (`P01`–`P25`) with Android APK and Windows x64 `.exe` release assets

Pre-hardening binaries remain preserved untouched in `initial-builds/`, while hardened release rebuilds are emitted exclusively to `optimized-builds/`.

To create a local standalone recovery bundle:
```bash
git bundle create aio-calender-mk2-backup-v3.2.bundle --all
```

---

## License

This project is licensed under the MIT License. Copyright (c) 2026 Devesh Chavda.
