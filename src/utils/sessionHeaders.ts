/**
 * Shared client request headers for Driver & Admin persistent session endpoints.
 * Lets the server distinguish an embedded cross-site preview iframe (which needs
 * SameSite=None; Partitioned cookies) from top-level mobile PWAs & browsers
 * (which stay reliably signed in with native first-party SameSite=Lax cookies).
 */
export function getSessionRequestHeaders(
  extraHeaders?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  try {
    if (typeof window !== 'undefined' && window.self !== window.top) {
      headers['X-Embedded-Frame'] = '1';
    }
  } catch {
    // Accessing window.top throws SecurityError only inside a cross-origin iframe
    headers['X-Embedded-Frame'] = '1';
  }
  return headers;
}
