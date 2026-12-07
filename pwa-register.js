(() => {
  'use strict';
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  const isSecure = window.isSecureContext || ['localhost', '127.0.0.1'].includes(window.location.hostname);
  if (!isSecure) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
      // Restricted WebViews (e.g. legacy WeChat built-in browsers) degrade gracefully without blocking gameplay
    });
  });
})();
