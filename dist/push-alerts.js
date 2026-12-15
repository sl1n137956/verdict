/** Pick alerts on this device. The device makes its own push key; the owner pastes one code into a GitHub secret. */

const STORE = 'verdict.push.v1';
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function pushSupport() {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'ok';
  // iPhone only offers web push to a site opened from its Home Screen icon.
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ? 'ios-tab' : 'none';
}

export function savedCode() {
  try { return JSON.parse(localStorage.getItem(STORE))?.code || ''; } catch { return ''; }
}

export async function enableAlerts() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE)); } catch { /* make new keys */ }
  if (!saved?.pub || !saved?.priv) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    saved = { pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), priv: (await crypto.subtle.exportKey('jwk', pair.privateKey)).d };
  }
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked for Verdict. Allow them in Settings, then try again.');
  const reg = await navigator.serviceWorker.register('./sw.js');
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && b64url(sub.options?.applicationServerKey || new ArrayBuffer(0)) !== saved.pub) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(saved.pub) });
  saved.code = btoa(JSON.stringify({ sub: sub.toJSON(), pub: saved.pub, priv: saved.priv }));
  localStorage.setItem(STORE, JSON.stringify(saved));
  return saved.code;
}

export function renderPushPanel({ support = 'none', code = '', notice = '', busy = false } = {}) {
  const steps = code ? `<ol class="push-steps">
      <li>Copy the code below.</li>
      <li>On GitHub, open the verdict repo → Settings → Secrets and variables → Actions → New repository secret.</li>
      <li>Name it <strong>VERDICT_PUSH</strong> and paste the code. Picks then come to this device.</li>
    </ol>
    <textarea class="push-code" readonly rows="3" aria-label="Alert code">${escape(code)}</textarea>
    <button type="button" class="button compact" data-action="copy-push-code">Copy code</button>` : '';
  const body = support === 'ios-tab'
    ? '<p>On iPhone, alerts only work from the app icon: tap Share → Add to Home Screen, open Verdict from that icon, then come back here.</p>'
    : support !== 'ok' ? '<p>This browser cannot get push alerts.</p>'
      : `<button type="button" class="button compact" data-action="enable-push"${busy ? ' disabled' : ''}>${code ? 'Alerts are on · refresh code' : 'Turn on pick alerts'}</button>`;
  return `<section class="panel model-panel push-panel" aria-labelledby="push-title">
    <h2 id="push-title">Pick alerts</h2>
    <p>Get a notification on this device whenever a new betting pick qualifies.</p>
    ${body}
    ${notice ? `<p role="status">${escape(notice)}</p>` : ''}
    ${steps}
  </section>`;
}
