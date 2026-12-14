import { app } from '@wazo/euc-plugins-sdk';
import type { WDASession } from '@wazo/euc-plugins-sdk/types';

import { createClient } from './api/client.ts';
import { MESSAGES, resolveLocale } from './locale/index.ts';
import { isDetached } from './screen.ts';

/**
 * Raise the "did you move" prompt without the user opening the tab.
 *
 * The backend decides staleness by comparing the caller's IP against the one
 * recorded when they last confirmed, and answers from its own records. This
 * makes no request to the emergency-services provider, which matters: they
 * permit only four concurrent connections across our entire account.
 *
 * This runs outside the visible tab, on the host's own schedule, so nothing
 * here may throw or leave an unhandled rejection -- a failure has no UI to
 * report to and must never disturb the host app. It also must not poll: one
 * check per session event is the contract, not a timer. And it must not
 * cache or re-derive staleness itself -- the backend deliberately does not
 * refresh `needs_confirmation`'s underlying IP on a read, so a read here
 * only ever reports what the backend already decided.
 */
// The modal is far more intrusive than the badge, so it shows once per
// background-script lifetime (one Wazo login) while the badge is re-asserted every check.
let modalShown = false;

// ponytail: temporary diagnostics for Wazo Mobile, remove once it works.
// Each step GETs a missing file on our own plugin server; the 404 lands in
// its access log with the step in the query string. No-cors and fire-and-
// forget, so it can't fail or wait on anything.
function diag(step: string, extra: Record<string, unknown> = {}) {
  try {
    const base = import.meta.env.VITE_PLUGIN_URL;
    if (!base) return;
    const q = new URLSearchParams({
      step,
      origin: String(globalThis.location?.origin),
      rn: String(!!(globalThis as any).ReactNativeWebView),
      pid: String(!!(app as any)._pluginId),
      t: String(Date.now()),
      ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, String(v)])),
    });
    void fetch(String(base).replace(/\/+$/, '') + '/diag.gif?' + q, { mode: 'no-cors' })
      .catch(() => {});
  } catch {
    // Diagnostics must never break the script.
  }
}

async function check() {
  const apiUrl = import.meta.env.VITE_API_URL;
  // VITE_API_URL is inlined at build time. Unset means this build has no API
  // to call -- do nothing rather than request a relative (host-origin) URL.
  if (!apiUrl) return;

  try {
    const context = await app.getContext();
    const user = context.user as WDASession | undefined;
    const ct = context.app?.host?.clientType;
    if (!user?.token || !user?.host) {
      diag('no-session', { ct, token: !!user?.token, host: !!user?.host });
      return;
    }

    const client = createClient({ token: user.token, host: user.host }, apiUrl);
    const result = await client.getMe();
    // status 0 = the request never got an answer (offline, or CORS refused
    // this script's origin).
    diag('me', { ct, http: result.ok ? 200 : result.status });
    if (!result.ok) return;

    // A detached user (said they moved, or a save failed) has no 911 address
    // until they add one: remind them like a stale one.
    const detached = isDetached(result.data.status);
    if (!result.data.needs_confirmation && !detached) {
      modalShown = false;   // a later move prompts again
      // The nudge from a previous check must not outlive the thing it was
      // nudging about, or the user learns to ignore a badge that never
      // clears (Finding 3). The in-tab confirm flow never touches this
      // badge, so this per-session check is the only place that can.
      try {
        app.updateBadge({ entityId: 'e911', badgeContent: null });
      } catch {
        // No badge support on this surface.
      }
      return;
    }

    const locale = resolveLocale(context.app?.locale);
    const title = MESSAGES[locale]['app.title'];
    const text = MESSAGES[locale][detached ? 'detached.title' : 'status.movedTitle'];

    // Badge and notification are independent host capabilities that vary by
    // surface (desktop vs. mobile). Guard each on its own so a host missing
    // one still gets the other.
    // Wazo Mobile shows only a numeric badge (SDK docs), so '!' is lost there.
    // Our whitelabel iOS app reports no clientType (ct=null), so also
    // recognise the React Native WebView the mobile app runs us in.
    const mobile = ['ios', 'android'].includes(String(context.app?.host?.clientType))
      || !!(globalThis as any).ReactNativeWebView;
    try {
      app.updateBadge({ entityId: 'e911', badgeContent: mobile ? 1 : '!' });
      diag('badge', { ct, detached });
    } catch {
      // No badge support on this surface.
    }
    try {
      app.displayNotification(title, text);
    } catch {
      // No notification support on this surface.
    }
    // Notifications can't carry buttons or open our tab (SDK 0.0.19-1.1.1),
    // so the buttons live in our own page, shown as a modal.
    const pluginUrl = import.meta.env.VITE_PLUGIN_URL;
    if (pluginUrl && !modalShown) {
      try {
        modalShown = true;
        // Wazo Mobile draws the modal as a bare box of exactly this size --
        // no frame, no title -- and has no openLink to reach our tab. So on
        // mobile it fills the screen and carries the whole page, form included.
        const screenSize = globalThis.screen;
        app.displayModal({
          url: String(pluginUrl).replace(/\/+$/, '') + '/app.html?view=prompt'
            + (mobile ? '&mobile=1' : ''),
          title,
          height: mobile && screenSize ? screenSize.height : 420,
          width: mobile && screenSize ? screenSize.width : 420,
          // Intrado: the user must answer, not dismiss. Needs SDK >= 1.1.1
          // and a host that honours it.
          hideCloseButton: true,
        });
        diag('modal', { ct });
      } catch {
        // No modal support on this surface; the badge and notification remain.
      }
    }
  } catch (error) {
    diag('error', { message: String(error).slice(0, 100) });
    // Swallow everything. This script has no UI to report to, and its only
    // job is an optional nudge -- never worth disturbing the host app over.
  }
}

(async () => {
  diag('loaded');
  try {
    await app.initialize();
    diag('initialized', { ct: app.getContext().app?.host?.clientType });
  } catch {
    diag('init-timeout');
    // app.initialize() rejects if no host answers within its own 5s
    // timeout. There's no tab here to fall back to a boot-error screen
    // (see main.tsx) -- just stop.
    return;
  }
  app.onNewSession = () => { void check(); };
  void check();
})();
