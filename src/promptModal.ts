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
 * The blocking 911 pop-up: the whole page, form included, with no close
 * button (Intrado), so the user can't use the app until they've answered.
 * Wazo Mobile draws the box at exactly the size asked, with no frame, so it
 * fills the screen there. Returns false when the host has no modal.
 */
export function openPromptModal(title: string, mobile: boolean): boolean {
  const base = import.meta.env.VITE_PLUGIN_URL;
  if (!base) return false;
  const screenSize = globalThis.screen;
  try {
    app.displayModal({
      url: String(base).replace(/\/+$/, '') + '/app.html?view=prompt',
      title,
      width: mobile && screenSize ? screenSize.width : 600,
      height: mobile && screenSize
        ? screenSize.height
        : Math.min(800, (screenSize?.availHeight || 920) - 120),
      // Needs SDK >= 1.1.1 and a host that honours it.
      hideCloseButton: true,
    });
    return true;
  } catch {
    return false;
  }
}
