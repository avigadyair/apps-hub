/* מרכז האפליקציות – רכיב חיבור לאפליקציה
 * שימוש: <script src="https://avigadyair.github.io/apps-hub/hub.js" data-app="מזהה-האפליקציה" defer></script>
 * מדווח כניסות והתקנות, בודק חסימה / תוקף גישה ומחזיר הרשאות:
 *   AppHub.ready.then(r => ...)   AppHub.can('upload')   window.addEventListener('apphub', e => e.detail)
 * אם השרת לא זמין – האפליקציה ממשיכה לעבוד (לפי המצב האחרון שנשמר).
 */
(function () {
  'use strict';
  var API = 'https://kymvnwxvooouwtfsvrue.supabase.co/functions/v1/hub';
  var me = document.currentScript || document.querySelector('script[data-app][src*="hub.js"]');
  var APP = (me && me.getAttribute('data-app')) || window.APPHUB_APP;
  if (!APP) return;
  var K = 'apphub.' + APP + '.';
  function get(k) { try { return localStorage.getItem(K + k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(K + k, v); } catch (e) {} }

  var device = get('device');
  if (!device) {
    device = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
    set('device', device);
  }
  var ua = navigator.userAgent || '';
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  var platform = /; wv\)|Version\/[\d.]+ Chrome\/[\d.]+ Mobile/.test(ua) && /Android/.test(ua) ? 'android-app'
    : standalone ? 'pwa' : /Android/.test(ua) ? 'android-web' : /iPhone|iPad/.test(ua) ? 'ios-web' : 'web';

  var state = { allowed: true, perms: {}, device: device, app: APP };
  var resolve; var ready = new Promise(function (r) { resolve = r; });
  window.AppHub = {
    ready: ready, device: device, app: APP,
    can: function (k) { return !!(state.perms && state.perms[k]); },
    get state() { return state; },
    activate: function (code) { return send('open', code); },
    downloadUrl: API + '/dl/' + encodeURIComponent(APP) + '?d=' + encodeURIComponent(device) + '&via=app'
  };

  function apply(r) {
    state = r; state.device = device; state.app = APP;
    if (r.allowed === false) lock(r); else unlock();
    try { window.dispatchEvent(new CustomEvent('apphub', { detail: r })); } catch (e) {}
    resolve(r);
  }

  function send(type, pair) {
    var body = { app: APP, device: device, type: type, platform: platform, standalone: standalone, ua: ua.slice(0, 300) };
    if (pair) body.pair = pair;
    return fetch(API + '/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true })
      .then(function (res) { return res.json(); })
      .then(function (r) {
        if (typeof r.allowed !== 'boolean') throw new Error('bad');
        set('last', JSON.stringify({ r: r, t: Date.now() }));
        apply(r); return r;
      })
      .catch(function () {
        // בלי רשת: לפי המצב האחרון, ואם הוגדר תוקף – בודקים אותו כאן
        var c = null; try { c = JSON.parse(get('last') || 'null'); } catch (e) {}
        var r = c ? c.r : { allowed: true, perms: {} };
        if (r.allowed && r.until && new Date(r.until) < new Date()) r = Object.assign({}, r, { allowed: false, reason: 'expired', message: 'תקופת השימוש הסתיימה. לחידוש יש לפנות למנהל' });
        r.offline = true; apply(r); return r;
      });
  }

  // ---------- מסך חסימה ----------
  var box;
  function lock(r) {
    if (!document.body) { document.addEventListener('DOMContentLoaded', function () { lock(r); }); return; }
    if (!box) {
      box = document.createElement('div');
      box.id = 'apphub-lock';
      box.setAttribute('dir', 'rtl');
      box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#f6f4ef;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,"Segoe UI",Arial,sans-serif;color:#222';
      document.body.appendChild(box);
    }
    var canCode = r.reason === 'need-code' || r.reason === 'expired';
    box.innerHTML = '<div style="max-width:360px;width:100%;text-align:center">' +
      '<div style="font-size:44px;margin-bottom:8px">🔒</div>' +
      '<div style="font-size:19px;font-weight:700;margin-bottom:8px" id="apphub-msg"></div>' +
      (canCode ? '<input id="apphub-code" placeholder="קוד הפעלה" autocomplete="off" style="width:100%;box-sizing:border-box;font-size:20px;text-align:center;letter-spacing:3px;padding:12px;border:1px solid #ccc;border-radius:12px;margin-top:14px;text-transform:uppercase">' +
        '<button id="apphub-go" style="width:100%;margin-top:10px;padding:12px;font-size:17px;border:0;border-radius:12px;background:#2d5bd7;color:#fff">הפעלה</button>' +
        '<div id="apphub-err" style="color:#b3261e;margin-top:8px;min-height:20px"></div>' : '') +
      '<button id="apphub-retry" style="margin-top:12px;padding:8px 14px;font-size:14px;border:1px solid #bbb;border-radius:10px;background:transparent;color:#555">בדיקה חוזרת</button>' +
      '<div style="margin-top:16px;font-size:11px;color:#999">מזהה מכשיר: ' + device.slice(0, 8) + '</div></div>';
    box.querySelector('#apphub-msg').textContent = r.message || 'האפליקציה אינה זמינה';
    box.querySelector('#apphub-retry').onclick = function () { send('open'); };
    if (canCode) {
      var inp = box.querySelector('#apphub-code');
      if (r.pair === 'wrong') box.querySelector('#apphub-err').textContent = 'הקוד שגוי';
      box.querySelector('#apphub-go').onclick = function () { if (inp.value.trim()) send('login', inp.value.trim()); };
      inp.onkeydown = function (e) { if (e.key === 'Enter') box.querySelector('#apphub-go').click(); };
    }
  }
  function unlock() { if (box) { box.remove(); box = null; } }

  // ---------- התחלה ----------
  var firstInstall = (platform === 'android-app' || platform === 'pwa') && !get('installed');
  if (firstInstall) set('installed', '1');
  send(firstInstall ? 'install' : 'open');
  window.addEventListener('appinstalled', function () { set('installed', '1'); send('install'); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      var c = null; try { c = JSON.parse(get('last') || 'null'); } catch (e) {}
      if (!c || Date.now() - c.t > 30 * 60 * 1000) send('open');
    }
  });
})();
