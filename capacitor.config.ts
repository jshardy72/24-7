/**
 * Capacitor Native Wrapper Configuration for:
 *  - Apple App Store (iOS / iPadOS)
 *  - Google Play Store (Android)
 *
 * Brand Icon & Splash Source:
 *  - App Icon (iOS 1024x1024 opaque RGB): public/apple-app-store-1024x1024.png
 *  - App Icon (Android 512x512 & adaptive): public/google-play-icon-512x512.png + public/pwa-maskable-512x512.png
 *  - Splash Screen (2732x2732 universal): public/splash-2732x2732.png
 */
export interface CapacitorStoreConfig {
  appId: string;
  appName: string;
  webDir: string;
  server: {
    androidScheme: 'https';
    iosScheme: 'https';
  };
  ios: {
    contentInset: 'automatic';
    preferredContentMode: 'mobile';
    backgroundColor: '#FFFFFF';
  };
  android: {
    allowMixedContent: boolean;
    backgroundColor: '#FFFFFF';
    captureInput: boolean;
  };
  plugins: {
    SplashScreen: {
      launchShowDuration: number;
      backgroundColor: string;
      showSpinner: boolean;
      androidScaleType: string;
    };
    StatusBar: {
      style: 'DARK' | 'LIGHT';
      backgroundColor: string;
    };
  };
}

const config: CapacitorStoreConfig = {
  appId: 'com.rides247.mansfield',
  appName: '24/7 Rides',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'https',
  },
  ios: {
    contentInset: 'automatic',
    preferredContentMode: 'mobile',
    backgroundColor: '#FFFFFF',
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#FFFFFF',
    captureInput: true,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      backgroundColor: '#FFFFFF',
      showSpinner: false,
      androidScaleType: 'CENTER_INSIDE',
    },
    StatusBar: {
      style: 'LIGHT',
      backgroundColor: '#1D4ED8',
    },
  },
};

export default config;
