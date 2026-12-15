import { app } from '@wazo/euc-plugins-sdk';

/**
 * Wazo Mobile. Our whitelabel iOS app reports no clientType, so the React
 * Native WebView it runs us in is the reliable sign.
 */
export function isMobileHost(clientType?: string | null): boolean {
  return ['ios', 'android'].includes(String(clientType))
    || !!(globalThis as any).ReactNativeWebView;
}

/**
 * The blocking 911 pop-up, with no close button (Intrado).
 *
 * Mobile: full-screen, the whole page with the form -- Wazo Mobile draws the
 * box at exactly the size asked, with no frame. Desktop/web: Wazo ignores the
 * size and leaves its iframe at the browser default 150px, so only the short
 * prompt fits; "I moved" goes to the tab, and the background script's route
 * guard keeps the user there. Returns false when the host has no modal.
 */
export function openPromptModal(title: string, mobile: boolean): boolean {
  const base = import.meta.env.VITE_PLUGIN_URL;
  if (!base) return false;
  const screenSize = globalThis.screen;
  try {
    app.displayModal({
      url: String(base).replace(/\/+$/, '') + '/app.html?view=prompt'
        + (mobile ? '&mobile=1' : ''),
      title,
      width: mobile && screenSize ? screenSize.width : 420,
      height: mobile && screenSize ? screenSize.height : 420,
      // Needs SDK >= 1.1.1 and a host that honours it.
      hideCloseButton: true,
    });
    return true;
  } catch {
    return false;
  }
}
