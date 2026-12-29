/** The host of an address, or '' when it isn't one. */
export function safeHost(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}
