# 24/7 Rides — Apple App Store (iOS) & Google Play Store (Android) Publishing Guide

All required icons and store graphics have been generated directly from the **24/7 Rides** logo photo (heart with road border, yellow car, bold **24 / 7 Rides** text, and **The RideShare that cares**).

## Pre-Generated Brand Assets (in `public/`)
| Store Requirement | File | Dimensions & Format |
| --- | --- | --- |
| Apple App Store Icon (Connect) | `public/apple-app-store-1024x1024.png` | 1024×1024 opaque 24-bit RGB PNG (no alpha) |
| iOS Home Screen Icons | `public/apple-touch-icon.png` (180), `167`, `152`, `120` | Opaque RGB PNGs |
| Google Play High-Res Icon | `public/google-play-icon-512x512.png` | 512×512 PNG |
| Android Adaptive Maskable Icon | `public/pwa-maskable-512x512.png` | 512×512 PNG (safe-zone padded) |
| Google Play Feature Graphic | `public/google-play-feature-1024x500.png` | 1024×500 RGB PNG |
| Universal iOS & Android Splash | `public/splash-2732x2732.png` | 2732×2732 RGB PNG |

App Identity:
- **App Name**: `24/7 Rides`
- **Bundle ID / Application ID**: `com.rides247.mansfield`

---

## 1. Apple App Store (iOS / iPadOS) via Capacitor + Xcode
1. Build the production web bundle:
   ```bash
   npm run build
   ```
2. Install Capacitor iOS tooling locally on a Mac with Xcode:
   ```bash
   npm install @capacitor/core @capacitor/cli @capacitor/ios @capacitor/assets
   npx cap add ios
   npx cap sync ios
   ```
3. Copy `public/apple-app-store-1024x1024.png` into `resources/icon-only.png` and `public/splash-2732x2732.png` into `resources/splash.png`, then run:
   ```bash
   npx capacitor-assets generate --ios
   npx cap open ios
   ```
4. In Xcode, select your Apple Developer Team, confirm Display Name is **24/7 Rides**, Archive (`Product -> Archive`), and upload to **App Store Connect**.
5. Once live, paste your Apple App Store URL into the **Admin QR Share Modal** (`Apple App Store URL`) so iPhone/iPad QR scans automatically redirect straight to the Apple App Store.

---

## 2. Google Play Store (Android `.aab`) via Bubblewrap TWA or Capacitor
### Option A — Google Play Trusted Web Activity (Fastest)
1. Update `host` in `twa-manifest.json` to your live HTTPS domain.
2. Build the signed Android App Bundle (`.aab`):
   ```bash
   npx @bubblewrap/cli build
   ```
3. Upload `app-release-bundle.aab`, `public/google-play-icon-512x512.png`, and `public/google-play-feature-1024x500.png` in **Google Play Console**.
4. Copy the SHA-256 fingerprint from Play Console (**App integrity -> App signing**) into `public/.well-known/assetlinks.json`.

### Option B — Capacitor Android Native Shell
```bash
npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/assets
npx cap add android
npx cap sync android
npx capacitor-assets generate --android
npx cap open android
```

Once live, paste your Google Play Store URL into the **Admin QR Share Modal** (`Google Play Store URL`) so Android QR scans automatically redirect straight to Google Play.

---

## 3. Automatic OS-Based Rider QR Routing (`/get-app`)
The Rider QR code points to `/get-app?app=rider`:
- **iPhone / iPad (iOS)** → redirects to the saved Apple App Store link (or opens the 24/7 Rides iOS install flow if not yet published).
- **Android** → redirects to the saved Google Play Store link (or opens the 24/7 Rides Android install flow if not yet published).
- **Windows / Mac / Linux / Desktop Computer** → redirects straight to the **24/7 Rides Website**.
