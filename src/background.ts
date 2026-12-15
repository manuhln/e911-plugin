import { app } from '@wazo/euc-plugins-sdk';
import type { WDASession } from '@wazo/euc-plugins-sdk/types';

import { createClient } from './api/client.ts';
import { MESSAGES, resolveLocale } from './locale/index.ts';
import { isDetached } from './screen.ts';
import { isMobileHost, openPromptModal } from './promptModal.ts';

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

// Desktop/web only: while the user owes us a 911 address, every navigation
// outside the 911 tab sends them back to it. (Mobile needs none: its modal
// holds the form.) Lifted on the first navigation after they answer.
let guarded = false;
let bouncedAt = 0;
const TAB_PATH = '/custom/tab/general/e911';

function owesAnswer(me: { needs_confirmation: boolean; status: string | null }) {
  return me.needs_confirmation || isDetached(me.status);
}

function clearBadge() {
  try {
    app.updateBadge({ entityId: 'e911', badgeContent: null });
  } catch {
    // No badge support on this surface.
  }
}

/** /me from our backend (never Intrado), or null when it can't be had. */
async function fetchMe() {
  const apiUrl = import.meta.env.VITE_API_URL;
  // VITE_API_URL is inlined at build time. Unset means this build has no API
  // to call -- do nothing rather than request a relative (host-origin) URL.
  if (!apiUrl) return null;
  const context = await app.getContext();
  const user = context.user as WDASession | undefined;
  if (!user?.token || !user?.host) {
    diag('no-session', { token: !!user?.token, host: !!user?.host });
    return null;
  }
  const result = await createClient({ token: user.token, host: user.host }, apiUrl).getMe();
  // status 0 = the request never got an answer (offline, or CORS refused
  // this script's origin).
  diag('me', { http: result.ok ? 200 : result.status });
  return result.ok ? result.data : null;
}

async function onRoute(location: unknown) {
  if (!guarded) return;
  try {
    // The SDK types `location` as a bare Object; a router location has a
    // pathname. Anything else is logged whole so a miss can be seen.
    const path = typeof location === 'string' ? location
      : String((location as { pathname?: string })?.pathname ?? JSON.stringify(location));
    diag('route', { path: path.slice(0, 120) });
    if (path.includes(TAB_PATH)) return;
    // Our own bounce fires a route change too. If that one doesn't match the
    // tab path (an unexpected shape), don't bounce again in a loop.
    if (Date.now() - bouncedAt < 3000) return;
    const me = await fetchMe();
    // Can't tell (backend down, session gone): let them go. A guard that
    // can't lift would trap the user on one page for good.
    if (!me || !owesAnswer(me)) {
      guarded = false;
      if (me) clearBadge();
      return;
    }
    bouncedAt = Date.now();
    app.openLink(TAB_PATH);
  } catch {
    // Never disturb the host app.
  }
}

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
  try {
    const me = await fetchMe();
    if (!me) return;
    const context = app.getContext();
    const ct = context.app?.host?.clientType;

    // A detached user (said they moved, or a save failed) has no 911 address
    // until they add one: remind them like a stale one.
    const detached = isDetached(me.status);
    if (!owesAnswer(me)) {
      modalShown = false;   // a later move prompts again
      guarded = false;
      // The nudge from a previous check must not outlive the thing it was
      // nudging about, or the user learns to ignore a badge that never
      // clears (Finding 3). The in-tab confirm flow never touches this
      // badge, so this per-session check is the only place that can.
      clearBadge();
      return;
    }

    const locale = resolveLocale(context.app?.locale);
    const title = MESSAGES[locale]['app.title'];
    const text = MESSAGES[locale][detached ? 'detached.title' : 'status.movedTitle'];

    // Badge and notification are independent host capabilities that vary by
    // surface (desktop vs. mobile). Guard each on its own so a host missing
    // one still gets the other.
    // Wazo Mobile shows only a numeric badge (SDK docs), so '!' is lost there.
    const mobile = isMobileHost(context.app?.host?.clientType);
    guarded = !mobile;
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
    // Notifications can't carry buttons, so the answer happens in our own
    // page, shown as a blocking modal.
    // Desktop/web, already detached: nothing to ask, so no modal (Intrado:
    // no "Update my address" step) -- straight to the tab's form, where the
    // route guard keeps them.
    if (!mobile && detached) {
      app.openLink(TAB_PATH);
    } else if (!modalShown && openPromptModal(title, mobile)) {
      modalShown = true;
      diag('modal', { ct });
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
  app.onRouteChanged = (location) => { void onRoute(location); };
  void check();
})();
