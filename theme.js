/* SRRC themes. Load in <head>. Choice is stored per signed-in email on this device.
   Classic sets nothing, so each page keeps its own colours. */
(function () {
  'use strict';
  /* name, background gradient, accent (r,g,b), base shade */
  var THEMES = [
    ['Classic'],
    ['Cyber Bloom',  '#8f0056,#493240,#1d1219',         '255,77,181',  '#1d1219'],
    ['Neon Pulse',   '#4d1350,#7a2231,#6b300c',         '242,113,33',  '#210b22'],
    ['Mint Eclipse', '#1f4037,#493240',                 '95,211,168',  '#14241f'],
    ['Lime Crush',   '#4a4811,#14503a',                 '249,245,134', '#10180f'],
    ['Crimson Noir', '#02060E 35%,#C50337 160%',        '255,77,115',  '#02060E'],
    ['Royal Violet', '#02060E 35%,#9303C5 160%',        '198,97,240',  '#02060E'],
    ['Black Ice',    '#121212,#0F2230 55%,#24536b',     '74,156,199',  '#0c151c'],
    ['Black Lime',   '#121212,#1F2A06 55%,#3d5c00',     '215,255,63',  '#111408']
  ];
  var root = document.documentElement, rgb = '242,96,12';

  function key() {
    try {
      var s = JSON.parse(localStorage.getItem('srrc-session') || 'null');
      return s && s.user && s.expiresAt > Date.now() ? 'srrc-theme:' + String(s.user.email).toLowerCase() : '';
    } catch (e) { return ''; }
  }
  function saved() {
    var name = '';
    try { name = localStorage.getItem(key()) || ''; } catch (e) { /* storage blocked */ }
    for (var i = 0; i < THEMES.length; i++) if (THEMES[i][0] === name) return i;
    return 0;
  }
  function mix(hex, amount) {
    return '#' + [1, 3, 5].map(function (i) {
      var v = parseInt(hex.substr(i, 2), 16);
      return ('0' + Math.round(v + (255 - v) * amount).toString(16)).slice(-2);
    }).join('');
  }

  var style = document.createElement('style');
  document.head.appendChild(style);

  function setLogo(name) {
    var logo = document.querySelector && document.querySelector('img.mark');
    var menuLogo = document.querySelector && document.querySelector('img[data-theme-logo]');
    if (!logo && !menuLogo) return;
    var file = 'Logos/pubglogo-' + name.toLowerCase().replace(/ /g, '') + '.png';
    var rootFile = file.slice('Logos/'.length);
    var candidates = [rootFile, file];
    if (rootFile !== 'pubglogo-classic.png') candidates.push('pubglogo-classic.png', 'Logos/pubglogo-classic.png');
    [logo, menuLogo].forEach(function (image) {
      if (!image) return;
      var current = image.getAttribute('src');
      if ((current === rootFile || current === file) && image.complete && image.naturalWidth > 0) return;
      var candidate = 0;
      function loadNext(){
        if (candidate >= candidates.length) { image.onerror = null; return; }
        image.onerror = loadNext;
        image.setAttribute('src', candidates[candidate++]);
      }
      loadNext();
    });
  }

  function paint(i) {
    var t = THEMES[i];
    setLogo(t[0]);
    if (!i) { root.removeAttribute('data-theme'); style.textContent = ''; rgb = '242,96,12'; return; }
    rgb = t[2];
    var base = t[3], vars = {
      '--t-accent': 'rgb(' + rgb + ')', '--t-rgb': rgb,
      '--t-bar': [1, 3, 5].map(function (n) { return parseInt(base.substr(n, 2), 16); }).join(','),
      '--amber': 'rgb(' + rgb + ')', '--orange': 'rgb(' + rgb + ')',
      '--paper-dim': '#C4C4C4', '--dim': '#C4C4C4', '--muted': '#C4C4C4'
    };
    [['--ink-900 --ink9 --bg', 0], ['--ink-800 --ink8', 0.03], ['--ink-700 --ink7 --surface', 0.08],
     ['--ink-600 --ink6 --line', 0.18], ['--ink-500 --ink5 --line-strong', 0.32]].forEach(function (g) {
      g[0].split(' ').forEach(function (v) { vars[v] = mix(base, g[1]); });
    });
    root.setAttribute('data-theme', t[0].toLowerCase().replace(/ /g, '-'));
    style.textContent = 'html:root[data-theme]{' +
      Object.keys(vars).map(function (k) { return k + ':' + vars[k]; }).join(';') +
      ';min-height:100%;background:linear-gradient(160deg,' + t[1] + ') fixed ' + base + '}' +
      'html[data-theme] body,html[data-theme] #net{background:transparent}';
  }
  function apply() { paint(saved()); }

  function announce(text) {
    var n = document.getElementById('themeNote');
    if (!n) {
      n = document.createElement('div');
      n.id = 'themeNote';
      n.setAttribute('role', 'status');
      n.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:90;padding:6px 14px;border-radius:999px;background:#000;color:#fff;border:1px solid rgb(' + rgb + ');font:12px sans-serif;white-space:nowrap';
      document.body.appendChild(n);
    }
    n.style.borderColor = 'rgb(' + rgb + ')';
    n.textContent = text;
    n.hidden = false;
    clearTimeout(n.timer);
    n.timer = setTimeout(function () { n.hidden = true; }, 1600);
  }
  function next() {
    var k = key(), i = (saved() + 1) % THEMES.length;
    if (!k) return;
    try { localStorage.setItem(k, THEMES[i][0]); } catch (e) { announce('Theme could not be saved'); return; }
    paint(i);
    announce(THEMES[i][0]);
  }

  window.SRRCTheme = { apply: apply, next: next, rgb: function () { return rgb; } };
  apply();
  window.addEventListener('pageshow', apply);
  window.addEventListener('storage', apply);

  /* Only index.html has the logo. */
  document.addEventListener('DOMContentLoaded', function () {
    var logo = document.querySelector('img.mark');
    if (!logo) return;
    apply();
    logo.tabIndex = 0;
    logo.setAttribute('role', 'button');
    logo.setAttribute('aria-label', 'PUBG logo, change theme');
    logo.style.cursor = 'pointer';
    function go() { if (!document.body.classList.contains('launching')) next(); }
    logo.addEventListener('click', go);
    logo.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
    });
  });
})();
