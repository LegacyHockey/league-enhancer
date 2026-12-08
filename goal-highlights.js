/* =====================================================================
 * Legacy.Hockey — MNHockey.TV goal highlights on game pages
 *
 * Loaded on a game page (/game/show/<id>) by one line in the game notes:
 *   <script src="https://cdn.jsdelivr.net/gh/LegacyHockey/league-enhancer@main/goal-highlights.js"></script>
 *
 * Reads the game ID from the page URL and looks for
 *   legacy-hockey-data/highlights/<id>.json
 * If found, adds a "Watch" button to each goal in the scoring summary that
 * has a clip, and plays the clip in an MNHockey.TV-branded lightbox.
 * No file = nothing happens. Clip data changes never require touching the
 * game page again.
 *
 * Goals are matched by team + game clock, falling back to team + scorer,
 * so a coach's later boxscore edit (e.g. a corrected time) doesn't shift
 * clips onto the wrong goals.
 * ===================================================================== */
(function () {
  'use strict';
  if (window.__lhHighlights) return;
  window.__lhHighlights = true;

  var CFG = {
    data: 'https://raw.githubusercontent.com/LegacyHockey/legacy-hockey-data/main/highlights/',
    // A clip is a LiveBarn clip ID, or a full address to a video file (e.g. an MP4
    // hosted in legacy-hockey-data/highlights/clips/ for clips added after the fact).
    clip: function (id) { return /^https?:\/\//.test(id) ? id : 'https://assetcdn.reactoo.com/liveBarn/' + id + '/master.m3u8'; },
    hls: 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js',
    brand: 'MNHockey.TV',
    brandUrl: 'https://www.mnhockey.tv',
    ga: 'G-8L7RS3HMSQ'   // Legacy Hockey's own GA4 stream; events go only here
  };

  var m = location.pathname.match(/\/game\/show\/(\d+)/);
  if (!m) return;
  var gameId = m[1];

  // GA4: send highlight events straight to Legacy Hockey's property (send_to),
  // not to whatever other tag the page carries. No page views are sent.
  var gaReady = false;
  function track(name, params) {
    try {
      window.dataLayer = window.dataLayer || [];
      if (!window.gtag) window.gtag = function () { window.dataLayer.push(arguments); };
      if (!gaReady) {
        gaReady = true;
        if (!document.querySelector('script[src*="googletagmanager.com/gtag/js"]')) {
          var s = document.createElement('script');
          s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + CFG.ga;
          document.head.appendChild(s);
          window.gtag('js', new Date());
        }
        window.gtag('config', CFG.ga, { send_page_view: false });
      }
      params.send_to = CFG.ga;
      window.gtag('event', name, params);
    } catch (e) {}
  }

  function norm(s) { return (s || '').replace(/\s+/g, ' ').trim().toLowerCase(); }

  function loadScript(src) {
    return new Promise(function (res, rej) {
      if (window.Hls) return res();
      var s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
  }

  function waitFor(sel, tries) {
    return new Promise(function (res) {
      (function t(n) {
        var el = document.querySelector(sel);
        if (el || n >= tries) return res(el);
        setTimeout(function () { t(n + 1); }, 300);
      })(0);
    });
  }

  var CSS =
    '.lh-btn{display:inline-flex;align-items:center;gap:4px;margin-left:8px;padding:2px 8px;font:600 11px/1.6 sans-serif;color:#fff;background:#0b2d5b;border:0;border-radius:4px;cursor:pointer;vertical-align:middle}' +
    '.lh-btn:hover{background:#163f7a}' +
    '#lh-bd{display:none;position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:2147483647;align-items:center;justify-content:center}' +
    '#lh-bd.on{display:flex}' +
    '#lh-m{background:#111;border-radius:8px;width:92%;max-width:900px;overflow:hidden;font-family:sans-serif}' +
    '#lh-h{display:flex;justify-content:space-between;align-items:center;padding:10px 14px;color:#fff;font-size:14px;font-weight:600}' +
    '#lh-x{background:none;border:0;color:#fff;font-size:24px;line-height:1;cursor:pointer}' +
    '#lh-v{display:block;width:100%;background:#000;aspect-ratio:16/9;max-height:75vh}' +
    '#lh-f{display:flex;justify-content:space-between;padding:8px 14px;font-size:12px;color:#aaa}' +
    '#lh-f a{color:#fff;font-weight:700;text-decoration:none}' +
    '#lh-err{display:none;padding:8px 14px;color:#f88;font-size:12px}' +
    '#lh-err a{color:#8af}';

  var CAM = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>';

  var bd, vid, err, title, fb, hls = null;

  function buildModal() {
    var st = document.createElement('style'); st.id = 'lh-hl-css'; st.textContent = CSS;
    document.head.appendChild(st);
    bd = document.createElement('div'); bd.id = 'lh-bd';
    bd.innerHTML =
      '<div id="lh-m"><div id="lh-h"><span id="lh-t"></span><button id="lh-x" type="button" aria-label="Close">&times;</button></div>' +
      '<video id="lh-v" controls playsinline></video>' +
      '<div id="lh-err">Clip couldn\'t load. <a id="lh-fb" href="#" target="_blank" rel="noopener">Open directly &nearr;</a></div>' +
      '<div id="lh-f"><span>Highlights provided by <a href="' + CFG.brandUrl + '" target="_blank" rel="noopener">' + CFG.brand + '</a></span>' +
      '<a href="' + CFG.brandUrl + '" target="_blank" rel="noopener">Watch full games &rarr;</a></div></div>';
    document.body.appendChild(bd);
    vid = bd.querySelector('#lh-v'); err = bd.querySelector('#lh-err');
    title = bd.querySelector('#lh-t'); fb = bd.querySelector('#lh-fb');
    bd.querySelector('#lh-x').onclick = close;
    bd.onclick = function (e) { if (e.target === bd) close(); };
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && bd.classList.contains('on')) close();
    });
  }

  function open(g) {
    var src = CFG.clip(g.clip);
    title.textContent = g.label;
    fb.href = src;
    err.style.display = 'none';
    if (hls) { hls.destroy(); hls = null; }
    vid.onerror = null;
    if (!/\.m3u8(\?|$)/i.test(src)) {
      // Plain video file (MP4): play directly, no HLS.
      vid.onerror = function () { err.style.display = 'block'; };
      vid.src = src;
    } else if (window.Hls && window.Hls.isSupported()) {
      // A just-posted clip can fail its first load while LiveBarn's servers warm up:
      // retry up to twice before showing the error.
      var tries = 0;
      var start = function () {
        if (hls) { hls.destroy(); }
        hls = new window.Hls(); hls.loadSource(src); hls.attachMedia(vid);
        hls.on(window.Hls.Events.MANIFEST_PARSED, function () { vid.play().catch(function () {}); });
        hls.on(window.Hls.Events.ERROR, function (e, d) {
          if (!d.fatal) return;
          if (tries++ < 2 && bd.classList.contains('on')) {
            // Some LiveBarn clips are stored at index.m3u8 instead of master.m3u8.
            if (/\/master\.m3u8$/.test(src)) src = src.replace(/master\.m3u8$/, 'index.m3u8');
            setTimeout(start, 1500);
          }
          else { err.style.display = 'block'; }
        });
      };
      start();
    } else if (vid.canPlayType('application/vnd.apple.mpegurl')) {
      vid.src = src;
    } else {
      err.style.display = 'block';
    }
    bd.classList.add('on'); document.body.style.overflow = 'hidden';
    vid.play().catch(function () {});
    track('goal_highlight_play', { game_id: gameId, clip_id: String(g.clip).slice(0, 100),
      highlight: (g.scorer + ' - ' + g.period + ' ' + g.time).slice(0, 100), matchup: (window.__lhMatchup || '').slice(0, 100) });
  }

  function close() {
    bd.classList.remove('on'); document.body.style.overflow = '';
    vid.pause();
    if (hls) { hls.destroy(); hls = null; }
    vid.onerror = null; vid.removeAttribute('src'); vid.load();
  }

  function attach(ul, goals) {
    // Two passes over all goals: exact team + clock matches are claimed first
    // (including goals with no clip, so they hold their slot), then team + scorer
    // for rows whose time changed. Keeps a player's two goals from swapping clips.
    var used = [];
    var added = 0;
    var rows = [];
    ul.querySelectorAll('li.scoring_info').forEach(function (row) {
      var clockEl = row.querySelector('li.game_clock');
      var d = row.querySelector('li.play_details');
      if (!clockEl || !d || d.querySelector('.lh-btn')) return;
      var a = d.querySelector('a');
      rows.push({ d: d, clock: norm(clockEl.textContent),
        team: norm((row.querySelector('li.team_name') || {}).textContent),
        scorer: norm(a ? a.textContent : ''), pick: -1 });
    });
    rows.forEach(function (r) {
      goals.forEach(function (g, i) {
        if (r.pick >= 0 || used[i] || norm(g.team) !== r.team) return;
        if (norm(g.time) === r.clock) { r.pick = i; used[i] = true; }
      });
    });
    rows.forEach(function (r) {
      if (r.pick >= 0) return;
      goals.forEach(function (g, i) {
        if (r.pick >= 0 || used[i] || norm(g.team) !== r.team) return;
        if (r.scorer && norm(g.scorer) === r.scorer) { r.pick = i; used[i] = true; }
      });
    });
    rows.forEach(function (r) {
      if (r.pick < 0 || !goals[r.pick].clip) return;
      var d = r.d;
      var g = goals[r.pick];
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'lh-btn'; b.innerHTML = CAM + ' Watch';
      b.title = 'Watch on ' + CFG.brand;
      b.onclick = function (e) { e.preventDefault(); e.stopPropagation(); open(g); };
      d.appendChild(b);
      added++;
    });
    return added;
  }

  fetch(CFG.data + gameId + '.json?t=' + Math.floor(Date.now() / 60000), { cache: 'no-cache' })  // minute stamp skips GitHub's 5-minute raw cache
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) {
      if (!data || !data.goals || !data.goals.length) return;
      return waitFor('ul.scoring_summary li.scoring_info', 40).then(function () {
        var ul = document.querySelector('ul.scoring_summary');
        if (!ul) return;
        return loadScript(CFG.hls).catch(function () {}).then(function () {
          buildModal();
          var n = attach(ul, data.goals);
          console.log('Goal highlights: ' + n + ' of ' + data.goals.length + ' clips attached');
          window.__lhMatchup = data.matchup || '';
          if (n) track('goal_highlights_view', { game_id: gameId, matchup: window.__lhMatchup.slice(0, 100), clips: n });
        });
      });
    })
    .catch(function () {});
})();
