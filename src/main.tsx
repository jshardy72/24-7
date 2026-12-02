import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FirebaseProvider } from './contexts/FirebaseContext';
import './index.css';

if (import.meta.env.PROD) {
  // Register PWA service worker in production builds for iOS & Android installability
  registerSW({ immediate: true });
} else if ('serviceWorker' in navigator) {
  // Evict any previously registered dev service worker so dev HTML/modules never go stale
  navigator.serviceWorker.getRegistrations().then((regs) => {
    regs.forEach((reg) => {
      void reg.unregister();
    });
  });
  if ('caches' in window) {
    caches.keys().then((keys) => {
      keys.forEach((k) => {
        void caches.delete(k);
      });
    });
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <FirebaseProvider>
      <App />
    </FirebaseProvider>
  </ErrorBoundary>
);
