/* SRRC session helper, shared by the landing page and every protected page.
   Needs config.js loaded first. Exposes window.SRRCAuth. */
(function () {
  'use strict';

  var KEY = 'srrc-session';
  var CLEAR_ON_LOGOUT = ['srrc-patient-cache'];
  var mem = null; /* fallback when localStorage is unavailable (private mode) */

  function apiUrl() {
    var c = window.SRRC_CONFIG;
    return c && typeof c.API_URL === 'string' ? c.API_URL : '';
  }
  function configured() {
    var u = apiUrl();
    return !!u && u.indexOf('PASTE') !== 0;
  }
  function makeErr(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  function readSession() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { s = null; }
    if (!s) s = mem;
    return s && s.token && s.user && s.expiresAt > Date.now() ? s : null;
  }
  function writeSession(s) {
    mem = s;
    try {
      if (s) localStorage.setItem(KEY, JSON.stringify(s));
      else localStorage.removeItem(KEY);
    } catch (e) { /* storage unavailable: the in-memory copy still works for this page */ }
  }

  /** POSTs JSON as text/plain (a "simple" request, so no CORS preflight). */
  function post(payload) {
    if (!configured()) return Promise.reject(makeErr('CONFIG', 'The web app URL is not set in config.js yet.'));
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 30000);
    return fetch(apiUrl(), { method: 'POST', body: JSON.stringify(payload), signal: ctl.signal, redirect: 'follow' })
      .then(function (r) {
        if (!r.ok) throw makeErr('NETWORK', 'Server returned ' + r.status + '.');
        return r.json();
      })
      .then(function (j) {
        if (!j || !j.ok) throw makeErr((j && j.code) || 'ERROR', (j && j.error) || 'Request failed.');
        return j;
      })
      .catch(function (e) {
        if (e && e.name === 'AbortError') throw makeErr('NETWORK', 'Timed out. Check your connection and retry.');
        if (e instanceof TypeError) throw makeErr('NETWORK', 'Cannot reach the server. Check your connection.');
        throw e;
      })
      .then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
  }

  function login(email, pin) {
    return post({ module: 'auth', action: 'login', email: email, pin: pin }).then(function (j) {
      var s = { token: j.token, expiresAt: j.expiresAt, user: j.user };
      writeSession(s);
      return s;
    });
  }

  function logout() {
    writeSession(null);
    try { CLEAR_ON_LOGOUT.forEach(function (k) { localStorage.removeItem(k); }); } catch (e) { /* ignore */ }
  }

  /** Calls a protected module. An AUTH error clears the stored session before it is rethrown. */
  function call(moduleName, action, payload) {
    var s = readSession();
    if (!s) return Promise.reject(makeErr('AUTH', 'Please sign in.'));
    return post(Object.assign({}, payload, { module: moduleName, action: action, token: s.token }))
      .catch(function (e) {
        if (e.code === 'AUTH') writeSession(null);
        throw e;
      });
  }

  /** Re-checks the session with the server and refreshes the stored user (name, admin flag). */
  function verify() {
    return call('auth', 'me').then(function (j) {
      var s = readSession();
      if (s) { s.user = j.user; writeSession(s); }
      return j.user;
    });
  }

  function redirectToLogin() {
    var page = (location.pathname.split('/').pop() || '');
    var next = /^[A-Za-z0-9._-]+\.html$/.test(page) && page !== 'index.html' ? '?next=' + encodeURIComponent(page) : '';
    location.replace('index.html' + next);
  }

  /** Call at the top of a protected page. Returns false (and redirects) when there is no session. */
  function requireAuth() {
    if (readSession()) return true;
    redirectToLogin();
    return false;
  }

  window.SRRCAuth = {
    login: login,
    logout: logout,
    call: call,
    verify: verify,
    requireAuth: requireAuth,
    redirectToLogin: redirectToLogin,
    isConfigured: configured,
    getUser: function () { var s = readSession(); return s ? s.user : null; }
  };
})();
