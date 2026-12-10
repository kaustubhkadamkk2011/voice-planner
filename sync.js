/* Voice Planner cloud sync (Firebase Auth + Firestore over REST, no SDK).
 * Works in the extension page, the extension service worker and the phone web app.
 *
 * Data lives in one Firestore document per user: planners/{uid}
 *   { data: "<json>" }  json = { v, items: {id: item}, tomb: {id: deletedAt}, settings, settingsAt }
 * Each device keeps a "base" snapshot of what it last synced. Comparing local state
 * to the base tells us what changed here (new, edited or deleted items); comparing
 * updatedAt timestamps merges that with what changed on other devices.
 */
(function (root) {
  const cfg = () => root.FIREBASE_CONFIG || {};
  const configured = () => !!(cfg().apiKey && cfg().projectId && !/^(PASTE|__)/.test(String(cfg().apiKey)));

  // ---- tiny storage adapter: chrome.storage in the extension, localStorage on the web
  const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  const kv = {
    async get(k) {
      if (hasChrome) return (await chrome.storage.local.get(k))[k] ?? null;
      try { return JSON.parse(localStorage.getItem('vp_' + k)); } catch { return null; }
    },
    async set(k, v) {
      if (hasChrome) return chrome.storage.local.set({ [k]: v });
      try { localStorage.setItem('vp_' + k, JSON.stringify(v)); } catch { /* storage unavailable */ }
    },
    async del(k) {
      if (hasChrome) return chrome.storage.local.remove(k);
      try { localStorage.removeItem('vp_' + k); } catch { /* ignore */ }
    },
  };

  // ---- auth
  const AUTH = 'https://identitytoolkit.googleapis.com/v1/accounts:';
  const TOKEN = 'https://securetoken.googleapis.com/v1/token?key=';
  const ERR = {
    EMAIL_EXISTS: 'An account with this email already exists. Use Sign in instead.',
    EMAIL_NOT_FOUND: 'No account with this email. Use Create account first.',
    INVALID_PASSWORD: 'Wrong password.',
    INVALID_LOGIN_CREDENTIALS: 'Wrong email or password.',
    INVALID_EMAIL: 'That email address doesn’t look right.',
    USER_DISABLED: 'This account is disabled.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Wait a few minutes and try again.',
    OPERATION_NOT_ALLOWED: 'Email sign-in is not enabled in the Firebase project.',
    'WEAK_PASSWORD : Password should be at least 6 characters': 'Password must be at least 6 characters.',
  };
  async function post(url, body, form) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const code = (j.error && j.error.message) || `HTTP ${r.status}`;
      throw new Error(ERR[code] || ERR[code.split(' ')[0]] || code);
    }
    return j;
  }

  async function saveAuth(a) { await kv.set('cloudAuth', a); return a; }
  async function getAuth() { return kv.get('cloudAuth'); }

  async function signIn(email, password, create) {
    if (!configured()) throw new Error('Cloud sync is not configured yet.');
    const j = await post(`${AUTH}${create ? 'signUp' : 'signInWithPassword'}?key=${cfg().apiKey}`,
      { email, password, returnSecureToken: true });
    await kv.del('syncBase'); // new account/device pairing: start a fresh merge
    return saveAuth({ uid: j.localId, email: j.email, idToken: j.idToken, refreshToken: j.refreshToken,
      expiresAt: Date.now() + (+j.expiresIn - 60) * 1000 });
  }
  async function resetPassword(email) {
    await post(`${AUTH}sendOobCode?key=${cfg().apiKey}`, { requestType: 'PASSWORD_RESET', email });
  }
  async function signOut() { await kv.del('cloudAuth'); await kv.del('syncBase'); await kv.del('syncStatus'); }

  async function idToken() {
    let a = await getAuth();
    if (!a) return null;
    if (Date.now() < a.expiresAt) return a;
    const j = await post(TOKEN + cfg().apiKey, { grant_type: 'refresh_token', refresh_token: a.refreshToken }, true);
    a = { ...a, idToken: j.id_token, refreshToken: j.refresh_token, expiresAt: Date.now() + (+j.expires_in - 60) * 1000 };
    return saveAuth(a);
  }

  // ---- firestore document
  const docUrl = (uid) =>
    `https://firestore.googleapis.com/v1/projects/${cfg().projectId}/databases/(default)/documents/planners/${uid}`;

  async function pull(a) {
    const r = await fetch(docUrl(a.uid), { headers: { Authorization: 'Bearer ' + a.idToken } });
    if (r.status === 404) return { remote: null, updateTime: null };
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || `Cloud read failed (${r.status})`);
    let remote = null;
    try { remote = JSON.parse(j.fields.data.stringValue); } catch { remote = null; }
    return { remote, updateTime: j.updateTime };
  }

  async function push(a, data, updateTime) {
    const pre = updateTime ? `currentDocument.updateTime=${encodeURIComponent(updateTime)}` : 'currentDocument.exists=false';
    const r = await fetch(`${docUrl(a.uid)}?updateMask.fieldPaths=data&${pre}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + a.idToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { data: { stringValue: JSON.stringify(data) } } }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409 || r.status === 412 || (j.error && /FAILED_PRECONDITION|ALREADY_EXISTS/.test(j.error.status || ''))) return null; // someone else wrote first
    if (!r.ok) throw new Error((j.error && j.error.message) || `Cloud write failed (${r.status})`);
    return j.updateTime;
  }

  // ---- merge
  const strip = (it) => { const { updatedAt, ...rest } = it; return rest; };
  const sig = (o) => JSON.stringify(o);

  // Each list is stored as items tagged with a one-letter kind so a single per-item merge covers all of them.
  const KINDS = [['tasks', 't'], ['events', 'e'], ['plans', 'p'], ['templates', 'm']];

  function localToItems(state, base) {
    const now = Date.now();
    const items = {};
    const baseItems = (base && base.items) || {};
    for (const [kind, k] of KINDS) {
      for (const it of state[kind] || []) {
        const plain = { ...strip(it), k };
        const changed = baseItems[it.id] !== sig(plain);
        items[it.id] = { ...plain, updatedAt: changed ? now : (it.updatedAt || now) };
      }
    }
    const tomb = {};
    for (const id of Object.keys(baseItems)) if (!items[id]) tomb[id] = now; // deleted here since last sync
    const settingsChanged = !base || base.settings !== sig(state.settings || {});
    return { items, tomb, settings: state.settings || {}, settingsAt: settingsChanged ? now : (base.settingsAt || 0) };
  }

  function merge(local, remote) {
    if (!remote) return local;
    const items = { ...remote.items };
    for (const [id, it] of Object.entries(local.items)) {
      if (!items[id] || (it.updatedAt || 0) >= (items[id].updatedAt || 0)) items[id] = it;
    }
    const tomb = { ...(remote.tomb || {}) };
    for (const [id, t] of Object.entries(local.tomb)) tomb[id] = Math.max(tomb[id] || 0, t);
    const cutoff = Date.now() - 60 * 86400000;
    for (const [id, t] of Object.entries(tomb)) {
      if (items[id] && (items[id].updatedAt || 0) > t) continue; // re-created/edited after delete
      delete items[id];
      if (t < cutoff) delete tomb[id];
    }
    const localWins = (local.settingsAt || 0) >= (remote.settingsAt || 0);
    return {
      items, tomb,
      settings: localWins ? local.settings : remote.settings,
      settingsAt: Math.max(local.settingsAt || 0, remote.settingsAt || 0),
    };
  }

  function itemsToState(m) {
    const out = { tasks: [], events: [], plans: [], templates: [] };
    const byK = Object.fromEntries(KINDS.map(([kind, k]) => [k, kind]));
    for (const it of Object.values(m.items)) {
      const { k, ...rest } = it;
      out[byK[k] || 'tasks'].push(rest);
    }
    return { ...out, settings: m.settings };
  }

  function makeBase(m) {
    const items = {};
    for (const [id, it] of Object.entries(m.items)) items[id] = sig(strip(it));
    return { items, settings: sig(m.settings || {}), settingsAt: m.settingsAt };
  }

  let running = null;
  /** Sync local state with the cloud. Returns the merged state, or null if not signed in. */
  function sync(state) {
    if (running) return running;
    running = (async () => {
      try {
        if (!configured()) return null;
        const a = await idToken();
        if (!a) return null;
        const base = await kv.get('syncBase');
        const local = localToItems(state, base);
        for (let attempt = 0; attempt < 4; attempt++) {
          const { remote, updateTime } = await pull(a);
          const merged = merge(local, remote);
          const same = remote && sig(merged) === sig({ items: remote.items, tomb: remote.tomb || {}, settings: remote.settings, settingsAt: remote.settingsAt });
          const ok = same ? updateTime : await push(a, { v: 1, ...merged }, updateTime);
          if (ok) {
            await kv.set('syncBase', makeBase(merged));
            await kv.set('syncStatus', { at: Date.now(), ok: true });
            return itemsToState(merged);
          }
        }
        throw new Error('Another device kept writing at the same time. Will retry shortly.');
      } catch (e) {
        await kv.set('syncStatus', { at: Date.now(), ok: false, error: String(e.message || e) });
        throw e;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  root.Cloud = {
    configured, signIn, signOut, resetPassword, sync,
    user: async () => { const a = await getAuth(); return a ? { email: a.email, uid: a.uid } : null; },
    status: () => kv.get('syncStatus'),
    _merge: merge, _localToItems: localToItems, _itemsToState: itemsToState, _makeBase: makeBase,
  };
})(typeof self !== 'undefined' ? self : globalThis);
