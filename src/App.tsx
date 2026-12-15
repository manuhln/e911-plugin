import { useCallback, useEffect, useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { app } from '@wazo/euc-plugins-sdk';

import { createClient, type E911Client } from './api/client.ts';
import type {
  ApiFail, Civic, LocationResponse, MeResponse, SavedLocation, Session, SubmitPayload,
} from './api/types.ts';
import { isAddressProvisioned, messageKeyFor, selectScreen, severityFor } from './screen.ts';
import Message from './components/Message.tsx';
import AddressForm from './components/AddressForm.tsx';
import SavedLocations from './components/SavedLocations.tsx';

export default function App({ session, prompt = false, full = false }:
  { session: Session; prompt?: boolean; full?: boolean }) {
  const intl = useIntl();
  const [client] = useState<E911Client>(() =>
    createClient(session, import.meta.env.VITE_API_URL ?? ''));

  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [fail, setFail] = useState<ApiFail | null>(null);
  const [editing, setEditing] = useState(false);
  const [finished, setFinished] = useState<LocationResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState<Civic | null>(null);

  // `background` skips the loading screen: a refresh triggered by something
  // other than the initial mount (e.g. removing a saved address) must not
  // unmount whatever the user is currently looking at -- notably the address
  // form, which would otherwise wipe every field they'd typed (Finding 7).
  // `keepFail` leaves the current failure banner alone on a successful
  // reload: a failed action's error must outlive the refresh that follows it.
  const load = useCallback(async (background = false, keepFail = false) => {
    if (!background) setLoading(true);
    const result = await client.getMe();
    if (result.ok) { setMe(result.data); if (!keepFail) setFail(null); } else { setFail(result); }
    if (!background) setLoading(false);
  }, [client]);

  useEffect(() => { void load(); }, [load]);

  const screen = selectScreen({
    loading, me, fail, editing, finished: finished !== null,
  });

  // The desktop modal can still land on a user with no address (their state
  // changed between the background check and this page loading). There is
  // nothing to ask them here, so hand straight over to the tab's form --
  // no "Update my address" step (Intrado).
  const compactDetached = prompt && !full
    && (screen === 'detached' || screen === 'form');
  useEffect(() => {
    if (compactDetached) openTab();
  }, [compactDetached]);

  // The provider's own spelling on a 422 rejection -- offered as a one-click
  // fill-in on the form, never auto-applied. `alternatives` stays unrendered:
  // its shape (dict for one, list for several) has never been observed from
  // this backend, so building UI against it would be a guess.
  const suggested = fail?.corrected ?? null;

  // In the modal, a finished action closes it; there is nothing else to do there.
  function closeIfPrompt() {
    if (!prompt) return;
    try { app.removeModal(); } catch { /* not in a modal */ }
  }

  // ponytail: SDK 0.0.19 has no "open tab" call. openLink just hands the URL
  // to the host; whether it routes in-app to our tab is untested.
  function openTab() {
    try { app.openLink('/custom/tab/general/e911'); } catch { /* no host */ }
    closeIfPrompt();
  }

  async function onStillHere() {
    setBusy(true);
    const result = await client.confirm();
    setBusy(false);
    if (result.ok) { await load(); closeIfPrompt(); return; }
    setFail(result);
  }

  async function onMoved() {
    setBusy(true);
    const result = await client.moved();
    setBusy(false);
    // Open the form whatever the answer: the user still needs to give their
    // new address, and the banner explains a failure. (A failure meaning we
    // can't serve the user at all -- 401/503/offline -- still wins and shows
    // the unavailable screen.) The reload keeps the failure so it stays visible.
    // The modal has no room for the form, so it hands straight over to the
    // tab, which opens on the form for a detached user (Intrado: no
    // in-between "Update my address" screen).
    if (prompt && !full) { openTab(); return; }
    setFail(result.ok ? null : result);
    setEditing(true);
    await load(true, true);
  }

  // One call, no "check" first: Intrado validates on save and asked us
  // never to send a separate validation request.
  async function save(payload: SubmitPayload, civic: Civic) {
    setBusy(true);
    setSubmitted(civic);
    const result = await client.submitLocation(payload);
    setBusy(false);
    if (result.ok) {
      setFinished(result.data);
      setEditing(false);
      setFail(null);
      return;
    }
    setFail(result);            // back to the form, banner explaining why
    // A failed save can still have changed what's provisioned server-side
    // (e.g. the backend detached the old address) -- reload so the screen
    // reflects whatever the server now holds (Finding 5).
    await load(false, true);
  }

  const onSave = (civic: Civic, label: string) => void save({ ...civic, label }, civic);
  // A saved address goes by id, never with a label: a label typed for a
  // hand-edited address would overwrite whatever saved entry has that name.
  const onUseSaved = (location: SavedLocation) =>
    void save({ saved_location_id: location.id }, location.address);

  async function onRemoveSaved(location: SavedLocation) {
    setBusy(true);
    const result = await client.deleteSavedLocation(location.id);
    setBusy(false);
    // A saved address is only ever deleted, never edited in place, so a
    // success here can't change what's provisioned -- reload for the fresh
    // saved_locations list, not to refresh the live address. `background`
    // because this can happen while the address form is open and filled in
    // (Finding 7): the saved-locations list sits right above the form.
    if (result.ok) { await load(true); return; }
    setFail(result);
  }

  function onDone() {
    setFinished(null);
    setSubmitted(null);
    setEditing(false);
    void load();
    closeIfPrompt();
  }

  const addressLines = (civic: Civic) => (
    <address className="e911-address">
      {[civic.house_number, civic.street].filter(Boolean).join(' ')}<br />
      {civic.suite ? <>{civic.suite}<br /></> : null}
      {civic.city}, {civic.state} {civic.postal_code}<br />
      {civic.country}
    </address>
  );

  // The modal has no close button (Intrado), so a state where there is
  // nothing to answer -- or we can't serve the user -- must offer one:
  // never trap someone who may need to dial.
  const closeButton = (
    <div className="e911-actions">
      <button type="button" onClick={closeIfPrompt}>
        <FormattedMessage id="prompt.close" />
      </button>
    </div>
  );

  // The desktop modal: the host draws it far shorter than requested, so only
  // the notification's title and the buttons. The address itself is entered
  // in the tab, where the user sees what they're registering. (Mobile's
  // full-screen modal falls through to the whole page below.)
  if (prompt && !full) {
    const detached = screen === 'detached' || screen === 'form';   // form = no address at all
    return (
      <main className="e911 e911--prompt">
        {screen === 'loading' && <p><FormattedMessage id="app.loading" /></p>}
        {(screen === 'needs_confirmation' || detached) && (
          <h2><FormattedMessage id={detached ? 'detached.title' : 'status.movedTitle'} /></h2>
        )}
        {fail && <Message messageKey={messageKeyFor(fail)} severity={severityFor(fail)} />}
        {screen === 'needs_confirmation' && (
          <div className="e911-actions">
            <button type="button" disabled={busy} onClick={() => void onStillHere()}>
              <FormattedMessage id="status.stillHere" />
            </button>
            <button type="button" disabled={busy} onClick={() => void onMoved()}>
              <FormattedMessage id="status.iMoved" />
            </button>
          </div>
        )}
        {screen !== 'loading' && screen !== 'needs_confirmation' && !detached && !fail && (
          <p><FormattedMessage id="prompt.openTab" /></p>
        )}
        {screen !== 'loading' && screen !== 'needs_confirmation' && !detached && closeButton}
      </main>
    );
  }

  return (
    <main className={full ? 'e911 e911--full' : 'e911'}>
      <h1 className="e911-title"><FormattedMessage id="app.title" /></h1>
      {full && (screen === 'unavailable' || screen === 'no_identity' || screen === 'confirmed')
        && closeButton}

      {fail && screen !== 'no_identity' && screen !== 'unavailable' && (
        <Message messageKey={messageKeyFor(fail)} severity={severityFor(fail)} />
      )}

      {screen === 'loading' && <p><FormattedMessage id="app.loading" /></p>}

      {screen === 'unavailable' && (
        <section className="e911-card">
          <Message
            messageKey={fail ? messageKeyFor(fail) : 'error.unknown'}
            severity={fail ? severityFor(fail) : 'error'}
          />
          {/* This tab runs inside desktop and mobile hosts, where "reload
              the app" (the copy above) usually isn't something the user can
              do -- and a flaky connection is exactly when they'd land here
              (Finding 4). */}
          <div className="e911-actions">
            <button type="button" onClick={() => void load()}>
              <FormattedMessage id="action.retry" />
            </button>
          </div>
        </section>
      )}

      {screen === 'no_identity' && (
        <section className="e911-card">
          <h2><FormattedMessage id="noIdentity.title" /></h2>
          <p><FormattedMessage id="noIdentity.body" /></p>
        </section>
      )}

      {(screen === 'needs_confirmation' || screen === 'form' || screen === 'detached') && !!me?.saved_locations.length && (
        <SavedLocations
          locations={me.saved_locations}
          busy={busy}
          onUse={onUseSaved}
          onRemove={(location) => void onRemoveSaved(location)}
        />
      )}

      {screen === 'needs_confirmation' && (
        <section className="e911-card e911-card--warn">
          <h2><FormattedMessage id="status.movedTitle" /></h2>
          <p><FormattedMessage id="status.movedBody" /></p>
          {me?.address ? addressLines(me.address) : null}
          {me && !isAddressProvisioned(me.status) && (
            <p><FormattedMessage id="status.notYetActive" /></p>
          )}
          <div className="e911-actions">
            <button type="button" disabled={busy} onClick={() => void onStillHere()}>
              <FormattedMessage id="status.stillHere" />
            </button>
            <button type="button" disabled={busy} onClick={() => void onMoved()}>
              <FormattedMessage id="status.iMoved" />
            </button>
          </div>
        </section>
      )}

      {screen === 'detached' && (
        <section className="e911-card e911-card--warn">
          <h2><FormattedMessage id="detached.title" /></h2>
          <p><FormattedMessage id="detached.body" /></p>
          {me?.address && (
            <>
              {addressLines(me.address)}
              <div className="e911-actions">
                <button type="button" disabled={busy} onClick={() => void onStillHere()}>
                  <FormattedMessage id="detached.back" />
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {screen === 'confirmed' && me?.address && (
        <section className="e911-card">
          <p className="e911-muted">
            <FormattedMessage id="app.forWhom" values={{ label: me.identity.label }} />
          </p>
          {addressLines(me.address)}
          <p>
            <FormattedMessage
              id={isAddressProvisioned(me.status) ? 'status.confirmed'
                : me.status === 'missing' ? 'status.missing' : 'status.notYetActive'}
            />
          </p>
          <p className="e911-muted">
            {me.last_confirmed_at
              ? intl.formatMessage({ id: 'app.lastConfirmed' }, {
                  date: intl.formatDate(me.last_confirmed_at, { dateStyle: 'medium' }) })
              : intl.formatMessage({ id: 'app.neverConfirmed' })}
          </p>
          <div className="e911-actions">
            <button type="button" onClick={() => setEditing(true)}>
              <FormattedMessage id="status.change" />
            </button>
            {/* No re-register for a subscriber Intrado lost (status
                missing): Intrado alerts the admin, who restores it on the
                ERS portal (Intrado, 2026-12). */}
          </div>
        </section>
      )}

      {/* A detached user goes straight to the form, under the card above. */}
      {(screen === 'form' || screen === 'detached') && (
        <>
          {suggested && (
            <section className="e911-card e911-card--warn">
              <h2><FormattedMessage id="form.suggestedTitle" /></h2>
              {addressLines(suggested)}
              <div className="e911-actions">
                <button type="button" onClick={() => { setSubmitted(suggested); setFail(null); }}>
                  <FormattedMessage id="validated.useCorrected" />
                </button>
              </div>
            </section>
          )}
          <AddressForm
            key={JSON.stringify(submitted ?? me?.address ?? null)}
            initial={submitted ?? me?.address ?? null}
            choices={me?.choices ?? null}
            busy={busy}
            onSave={onSave}
            onCancel={me?.address && screen === 'form'
              ? () => { setEditing(false); setFail(null); } : null}
          />
        </>
      )}

      {screen === 'done' && finished && (
        <section className="e911-card">
          <h2><FormattedMessage id="done.title" /></h2>
          <p><FormattedMessage id={finished.unchanged ? 'done.unchanged' : 'done.body'} /></p>
          <div className="e911-actions">
            <button type="button" onClick={onDone}><FormattedMessage id="done.back" /></button>
          </div>
        </section>
      )}

    </main>
  );
}
