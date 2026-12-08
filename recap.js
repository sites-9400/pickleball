/* Paddle District — Open Play Recap
 * Shared end-of-session recap: podium + top 10 + QR, rendered identically in
 * view.html (player-facing ended state) and app.html (admin Recap tab).
 *
 * Exposes window.PDRecap = { buildRecapData, render, saveImage, pickSaveStrategy, detectEnv }.
 * buildRecapData is pure (no DOM) and is unit-tested in recap.test.js under Node.
 */
(function (global) {
  'use strict';

  // ---- pure helpers ----------------------------------------------------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var WD = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  var MO = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY',
            'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

  // Recap dates and times are always Philippine time (UTC+8, no daylight saving),
  // whatever timezone the device is set to. An organizer's laptop on EST showed
  // the wrong hours before. phDate shifts the instant so its UTC fields read as Manila.
  var PH_OFFSET = 8 * 3600000;
  function phDate(ts) { return new Date(ts + PH_OFFSET); }

  function fmtDate(ts) {
    if (!ts) return '';
    var d = phDate(ts);
    return WD[d.getUTCDay()] + ' · ' + MO[d.getUTCMonth()] + ' ' + d.getUTCDate();
  }

  function hm(d) { // d = phDate(ts) -> {h12, mer, min}
    var h = d.getUTCHours(), mer = h < 12 ? 'AM' : 'PM', h12 = h % 12; if (h12 === 0) h12 = 12;
    return { h12: h12, mer: mer, min: d.getUTCMinutes() };
  }

  // 'HH:MM' (24h, Manila) for <input type="time">, and back: the Manila clock time
  // on the Manila calendar day of refTs. Returns ms or null.
  function phHHMM(ts) {
    if (!ts) return '';
    var d = phDate(ts), h = d.getUTCHours(), m = d.getUTCMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  function phTimeOn(refTs, hhmm) {
    var mt = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!refTs || !mt) return null;
    var h = +mt[1], mi = +mt[2];
    if (h > 23 || mi > 59) return null;
    var d = phDate(refTs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, mi) - PH_OFFSET;
  }

  // ---- ranking (shared by app.html, view.html and the recap) -------------
  // The organizer's "Rank by" choice decides the medals; ties go to point difference.
  var METRICS = { wins: 'WINS', points: 'POINTS', winpct: 'WIN %', ptpct: 'POINT %' };
  function normMetric(m) { return Object.prototype.hasOwnProperty.call(METRICS, m) ? m : 'wins'; }
  function statsOf(p) {
    var gp = p.gamesPlayed || 0, w = p.wins || 0, pf = p.points || 0, pa = p.pointsAgainst || 0, tot = pf + pa;
    return { gp: gp, wins: w, points: pf, diff: pf - pa,
      winPct: gp > 0 ? Math.round(w / gp * 100) : 0, ptPct: tot > 0 ? Math.round(pf / tot * 100) : 0 };
  }
  function metricVal(p, m) {
    var s = statsOf(p);
    return m === 'points' ? s.points : m === 'winpct' ? s.winPct : m === 'ptpct' ? s.ptPct : s.wins;
  }
  function metricText(p, m) {
    var v = metricVal(p, m);
    return (m === 'winpct' || m === 'ptpct') ? v + '%' : '' + v;
  }
  // Sorted copy: metric desc, then point difference desc, then name.
  function rankList(list, metric) {
    var m = normMetric(metric);
    return (list || []).slice().sort(function (a, b) {
      var va = metricVal(a, m), vb = metricVal(b, m);
      if (vb !== va) return vb - va;
      var da = statsOf(a).diff, db = statsOf(b).diff;
      if (db !== da) return db - da;
      return String(a.name).localeCompare(String(b.name));
    });
  }
  // Podium eligibility. p.podium: true = on, false = off, unset = the default,
  // which is OFF for a locked-in pair (mutual partnerId) and ON for everyone else.
  function isLockedIn(p, all) {
    if (!p || p.partnerId == null) return false;
    for (var i = 0; i < (all || []).length; i++) {
      var q = all[i];
      if (q && q.id === p.partnerId) return q.partnerId === p.id;
    }
    return false;
  }
  function podiumEligible(p, all) {
    if (!p) return false;
    if (p.podium === true) return true;
    if (p.podium === false) return false;
    return !isLockedIn(p, all);
  }
  // Medal index (0,1,2) per player id for an already-ranked list: the first three
  // ELIGIBLE players. Everyone keeps their real position in the list.
  function medalMap(ranked, all) {
    var out = {}, n = 0;
    for (var i = 0; i < ranked.length && n < 3; i++) {
      if (podiumEligible(ranked[i], all || ranked)) out[ranked[i].id != null ? ranked[i].id : ranked[i].name] = n++;
    }
    return out;
  }

  // The session's start, end and length as the recap shows them. Prefers actual
  // play (see playTime); the organizer's edited start/end (recapStart/recapEnd)
  // win over both, and the length follows the edited times.
  function sessionSpan(state, now) {
    state = state || {};
    var start = state.sessionStartTime || null, end = state.sessionEndTime || null;
    var ms = start ? Math.max(0, (end || now || start) - start - (state.sessionPausedMs || 0)) : 0;
    var play = playTime(state.gameHistory);
    if (play) { start = play.start; end = play.end; ms = play.ms; }
    var es = typeof state.recapStart === 'number' && isFinite(state.recapStart) ? state.recapStart : null;
    var ee = typeof state.recapEnd === 'number' && isFinite(state.recapEnd) ? state.recapEnd : null;
    if (es !== null) start = es;
    if (ee !== null) end = ee;
    if ((es !== null || ee !== null) && start && end) ms = Math.max(0, end - start);
    return { start: start, end: end, ms: ms, edited: es !== null || ee !== null };
  }
  function pcs(p) { return p.min ? p.h12 + ':' + (p.min < 10 ? '0' : '') + p.min : '' + p.h12; }

  function fmtTimeRange(start, end) {
    if (!start) return '';
    var a = hm(phDate(start));
    if (!end) return pcs(a) + ' ' + a.mer;
    var b = hm(phDate(end));
    if (a.mer === b.mer) return pcs(a) + '–' + pcs(b) + ' ' + b.mer; // e.g. 4–9 PM
    return pcs(a) + ' ' + a.mer + '–' + pcs(b) + ' ' + b.mer;         // e.g. 10 AM–1 PM
  }

  function fmtCourts(courtDefs) {
    var defs = courtDefs || [];
    if (!defs.length) return '';
    var nums = [];
    for (var i = 0; i < defs.length; i++) {
      var m = String(defs[i].name || '').match(/\d+/);
      if (m) nums.push(parseInt(m[0], 10)); else { nums = null; break; }
    }
    if (nums && nums.length === defs.length) {
      var min = Math.min.apply(null, nums), max = Math.max.apply(null, nums);
      return min === max ? 'COURT ' + min : 'COURTS ' + min + '–' + max;
    }
    return defs.length + (defs.length === 1 ? ' COURT' : ' COURTS');
  }

  // ---- photo framing ---------------------------------------------------
  // frame = { z: zoom (1 = just fills the box), x, y: photo point kept at the box centre }.
  // Returns the drawn size and offset, clamped so the box is always covered.
  function photoLayout(iw, ih, W, H, frame) {
    var f = frame || {};
    var z = Math.min(4, Math.max(1, +f.z || 1));
    var x = Math.min(1, Math.max(0, f.x == null ? 0.5 : +f.x));
    var y = Math.min(1, Math.max(0, f.y == null ? 0.5 : +f.y));
    var s = Math.max(W / iw, H / ih) * z, w = iw * s, h = ih * s;
    var left = Math.min(0, Math.max(W - w, W / 2 - x * w));
    var top = Math.min(0, Math.max(H - h, H / 2 - y * h));
    return { w: w, h: h, left: left, top: top };
  }
  function parseFrame(str) {
    var p = String(str || '').split(',').map(Number);
    return p.length === 3 && p.every(function (n) { return isFinite(n); }) ? { z: p[0], x: p[1], y: p[2] } : null;
  }
  var imgCache = {};
  function loadImg(url) {
    if (!imgCache[url]) imgCache[url] = new Promise(function (res, rej) {
      var im = new Image(); im.onload = function () { res(im); }; im.onerror = rej; im.src = url;
    });
    return imgCache[url];
  }
  // Size the photo layer in px for this header's real size (screen, export clone, view).
  // CSS 'cover' stays as the fallback until this runs.
  function frameHero(hero, url, frame) {
    if (!hero || !url) return Promise.resolve(null);
    return loadImg(url).then(function (im) {
      var W = hero.offsetWidth, H = hero.offsetHeight;
      if (!W || !H) return null;
      var l = photoLayout(im.naturalWidth, im.naturalHeight, W, H, frame || parseFrame(hero.getAttribute('data-frame')));
      hero.style.backgroundSize = '100% 100%, ' + l.w + 'px ' + l.h + 'px';
      hero.style.backgroundPosition = '0 0, ' + l.left + 'px ' + l.top + 'px';
      hero.style.backgroundRepeat = 'no-repeat';
      return l;
    });
  }

  // ---- data builder (pure) ---------------------------------------------
  // Actual play: first game start to last game end, minus idle gaps over an hour.
  // Shared by the recap and the ended-session clocks (app header, view.html) so they
  // always agree. null when no game carries start/end timestamps.
  function playTime(gameHistory) {
    var h = Array.isArray(gameHistory) ? gameHistory : (gameHistory && typeof gameHistory === 'object' ? Object.keys(gameHistory).map(function (k) { return gameHistory[k]; }) : []);
    var iv = h.filter(function (g) {
      return g && typeof g.startedAt === 'number' && typeof g.endedAt === 'number' && g.endedAt >= g.startedAt;
    }).map(function (g) { return [g.startedAt, g.endedAt]; }).sort(function (a, b) { return a[0] - b[0]; });
    if (!iv.length) return null;
    var active = 0, s0 = iv[0][0], e0 = iv[0][1], end = iv[0][1];
    for (var k = 1; k < iv.length; k++) {
      if (iv[k][0] - e0 > 3600000) { active += e0 - s0; s0 = iv[k][0]; e0 = iv[k][1]; }
      else e0 = Math.max(e0, iv[k][1]);
      end = Math.max(end, iv[k][1]);
    }
    return { start: iv[0][0], end: end, ms: active + (e0 - s0) };
  }

  function buildRecapData(state, opts) {
    state = state || {}; opts = opts || {};
    var all = state.players || [];
    var metric = normMetric(state.rankBy);
    var played = all.filter(function (p) { return p && (p.gamesPlayed || 0) > 0; });

    // One board: rank by the organizer's metric, medals to the first three eligible
    // players. Ineligible players keep their real place in the list.
    function board(list) {
      var ranked = rankList(list, metric), medals = medalMap(ranked, all);
      var rows = ranked.map(function (p, i) {
        var key = p.id != null ? p.id : p.name;
        return {
          name: p.name,
          gender: p.gender === 'm' || p.gender === 'f' ? p.gender : null,
          gamesPlayed: p.gamesPlayed || 0,
          wins: p.wins || 0,
          losses: p.losses || 0,
          diff: (p.points || 0) - (p.pointsAgainst || 0),
          value: metricText(p, metric),
          rank: i + 1,
          medal: medals.hasOwnProperty(key) ? medals[key] : -1,
          eligible: podiumEligible(p, all)
        };
      });
      var podium = [];
      rows.forEach(function (r) { if (r.medal >= 0) podium[r.medal] = r; });
      return { rows: rows, podium: podium, notEligible: rows.filter(function (r) { return !r.eligible; }).length };
    }
    var main = board(played);
    var roster = main.rows;

    // Hybrid nights (Men's / Women's / Mixed courts; same rule as app.html hybridOn):
    // a podium + top 5 per gender. Untagged players stay on the full standings only.
    var mmode = (state.mode && state.mode.matchmaking) || 'waittime';
    var hybridNight = state.hybrid === true && (mmode === 'random' || mmode === 'balanced' || mmode === 'waittime');
    var menB = board(played.filter(function (p) { return p.gender === 'm'; }));
    var womenB = board(played.filter(function (p) { return p.gender === 'f'; }));
    var genderSplit = hybridNight && (menB.rows.length || womenB.rows.length)
      ? { men: menB.rows.slice(0, 5), women: womenB.rows.slice(0, 5), menTotal: menB.rows.length, womenTotal: womenB.rows.length,
          menPodium: menB.podium, womenPodium: womenB.podium, menNotEligible: menB.notEligible, womenNotEligible: womenB.notEligible }
      : null;

    // Prefer actual play: first game start to last game end, minus idle gaps over an
    // hour. A session left open for weeks (or reopened next day) otherwise showed the
    // whole span ("1171 HOURS"). Falls back to session start/end without timestamps.
    // The organizer's edited start/end win over both (sessionSpan).
    var span = sessionSpan(state, opts.now || null);
    var playStart = span.start, playEnd = span.end, durationMs = span.ms;
    var hours = Math.max(0, Math.round(durationMs / 3600000));
    var underHour = durationMs > 0 && durationMs < 3600000;
    // Edited times: nearest half hour, so 5:00–9:30 reads 4.5 HOURS, not 5.
    // Otherwise whole hours, as before.
    var halfHours = span.edited ? Math.round(durationMs / 1800000) / 2 : hours;
    var duration = underHour ? Math.max(1, Math.round(durationMs / 60000)) : halfHours;
    var durationUnit = underHour ? 'MIN' : (halfHours === 1 ? 'HOUR' : 'HOURS');

    return {
      brand: 'PADDLE DISTRICT',
      title: 'OPEN PLAY RECAP',
      sessionName: state.sessionName || 'Open Play',
      groupName: String(state.recapGroup || state.sessionName || '').trim(),
      dateLabel: fmtDate(playStart),
      timeLabel: fmtTimeRange(playStart, playEnd),
      courtLabel: fmtCourts(state.courtDefs),
      stats: { games: (state.gameHistory || []).length, players: roster.length, hours: hours, duration: duration, durationUnit: durationUnit },
      // Event photo: only a JPEG data URL (it goes straight into a CSS url()).
      photo: /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(state.recapPhoto || '') ? state.recapPhoto : null,
      frame: (function (f) { return f && [f.z, f.x, f.y].every(function (n) { return typeof n === 'number' && isFinite(n); }) ? [f.z, f.x, f.y].join(',') : ''; })(state.recapPhotoFrame),
      metric: metric,
      metricLabel: METRICS[metric],
      podium: main.podium,
      notEligible: main.notEligible,
      top10: roster.slice(0, 10),
      genderSplit: genderSplit,
      totalPlayers: roster.length,
      viewUrl: opts.viewUrl || ''
    };
  }

  // ---- rendering (browser only) ----------------------------------------
  var CSS = [
    '.pdr{--pdr-forest:#14331e;--pdr-forest2:#1e4a2c;--pdr-cream:#f7f4ea;--pdr-panel:#fff;',
    '--pdr-gold:#F2C230;--pdr-army:#126652;--pdr-ink:#0A3428;--pdr-muted:#5B6F68;--pdr-line:#e8e5d6;',
    "font-family:'Montserrat',-apple-system,Segoe UI,Roboto,sans-serif;color:var(--pdr-ink);",
    'background:var(--pdr-cream);border-radius:16px;overflow:hidden;box-shadow:0 10px 34px rgba(10,30,24,.18);',
    'max-width:680px;margin:0 auto;container-type:inline-size;}',
    '.pdr *{box-sizing:border-box;}',
    '.pdr-hmain{padding-right:104px;}', // reserve room for the QR in wide layout
    // hero
    '.pdr-hero{position:relative;background:linear-gradient(150deg,var(--pdr-forest2),var(--pdr-forest) 62%);color:#fff;padding:22px 22px 20px;}',
    '.pdr-hero-photo{background-size:cover;background-position:center;padding-top:120px;text-shadow:0 1px 3px rgba(0,0,0,.45);}',
    '.pdr-hero::after{content:"";position:absolute;inset:0;background:radial-gradient(120% 90% at 85% -10%,rgba(255,216,77,.18),transparent 55%);pointer-events:none;}',
    '.pdr-eyebrow{font-size:.8rem;font-weight:800;letter-spacing:.22em;opacity:.9;text-transform:uppercase;}',
    '.pdr-meta{font-size:.8rem;font-weight:700;letter-spacing:.13em;color:var(--pdr-gold);margin-top:10px;text-transform:uppercase;}',
    '.pdr-mp{white-space:nowrap;}',
    '.pdr-group{font-size:1.15rem;font-weight:800;letter-spacing:.02em;margin-bottom:6px;overflow-wrap:anywhere;}',
    '.pdr-title{font-size:2.5rem;line-height:.95;font-weight:900;letter-spacing:-.01em;margin-top:6px;text-transform:uppercase;}',
    '.pdr-title span{color:#FFD84D;}',
    '.pdr-statrow{display:flex;gap:20px;margin-top:16px;flex-wrap:wrap;}',
    '.pdr-stat b{font-size:1.8rem;font-weight:900;}',
    '.pdr-stat i{font-style:normal;font-size:.78rem;font-weight:700;letter-spacing:.1em;opacity:.82;text-transform:uppercase;margin-left:5px;}',
    '.pdr-qr{text-shadow:none;position:absolute;bottom:20px;right:20px;background:#fff;border-radius:10px;padding:7px 7px 4px;text-align:center;width:96px;}',
    '.pdr-qr canvas,.pdr-qr img{width:80px!important;height:80px!important;display:block;}',
    '.pdr-qr small{display:block;font-size:.52rem;font-weight:800;letter-spacing:.06em;color:var(--pdr-army);margin-top:3px;line-height:1.15;text-transform:uppercase;}',
    '@container (max-width:520px){.pdr-hmain{padding-right:0;}.pdr-qr{position:static;width:auto;display:inline-flex;gap:9px;align-items:center;text-align:left;margin-top:16px;padding:6px 10px 6px 6px;}.pdr-qr small{margin-top:0;max-width:80px;}.pdr-title{font-size:2rem;}}',
    // podium
    '.pdr-body{padding:18px 20px 8px;}',
    '.pdr-sec{display:flex;align-items:baseline;justify-content:space-between;margin:2px 0 12px;}',
    '.pdr-sec h3{font-size:.95rem;font-weight:900;letter-spacing:.16em;text-transform:uppercase;}',
    '.pdr-sec span{font-size:.72rem;font-weight:700;letter-spacing:.08em;color:var(--pdr-muted);text-transform:uppercase;}',
    // centred heading (hybrid podiums): title over the champion, note stays right
    '.pdr-sec.pdr-c{display:grid;grid-template-columns:1fr auto 1fr;gap:8px;}',
    '.pdr-sec.pdr-c h3{grid-column:2;text-align:center;}',
    '.pdr-sec.pdr-c span{justify-self:end;text-align:right;white-space:nowrap;}',
    '@container (max-width:520px){.pdr-sec.pdr-c span{display:none;}}',
    '.pdr-podium{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.12fr) minmax(0,1fr);gap:10px;align-items:end;}',
    '.pdr-pod{min-width:0;background:var(--pdr-panel);border:1px solid var(--pdr-line);border-radius:13px;padding:14px 8px 13px;text-align:center;}',
    '.pdr-pod.champ{background:linear-gradient(180deg,#fbf3d7,#fff);border-color:#eBd493;box-shadow:0 6px 16px rgba(212,160,23,.16);padding-top:18px;padding-bottom:16px;}',
    '.pdr-medal{font-size:1.5rem;line-height:1;}',
    '.pdr-pod.champ .pdr-medal{font-size:1.8rem;}',
    '.pdr-nm{font-weight:800;font-size:1.1rem;margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.pdr-pod.champ .pdr-nm{font-size:1.22rem;}',
    '.pdr-place{font-size:.66rem;font-weight:800;letter-spacing:.12em;color:var(--pdr-muted);text-transform:uppercase;margin-top:2px;}',
    '.pdr-pod.champ .pdr-place{color:var(--pdr-gold);}',
    '.pdr-wins{font-size:1.9rem;font-weight:900;color:var(--pdr-army);line-height:1;margin-top:8px;}',
    '.pdr-pod.champ .pdr-wins{font-size:2.3rem;}',
    '.pdr-wins i{font-style:normal;font-size:.62rem;font-weight:800;letter-spacing:.14em;color:var(--pdr-muted);display:block;margin-top:3px;}',
    '.pdr-sub{font-size:.76rem;font-weight:700;color:var(--pdr-muted);margin-top:7px;}',
    '.pdr-sub b{color:var(--pdr-army);}',
    // top 10
    '.pdr-top{margin-top:20px;display:grid;grid-template-columns:1fr 1fr;gap:2px 22px;}',
    '@container (max-width:520px){.pdr-top{grid-template-columns:1fr;}}',
    // hybrid nights: Men's | Women's side by side (same 680 card), compact podium, one list each
    '.pdr-cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 20px;}',
    '.pdr-split .pdr-top{grid-template-columns:1fr;margin-top:0;}',
    '.pdr-split .pdr-sec h3{font-size:.8rem;letter-spacing:.12em;margin:4px 0;}',
    '.pdr-split .pdr-sec span{font-size:.6rem;}',
    '.pdr-split .pdr-podium{gap:6px;}',
    '.pdr-split .pdr-pod{padding:9px 4px;border-radius:10px;}',
    '.pdr-split .pdr-pod.champ{padding-top:12px;padding-bottom:11px;}',
    '.pdr-split .pdr-medal{font-size:1.1rem;}',
    '.pdr-split .pdr-pod.champ .pdr-medal{font-size:1.3rem;}',
    '.pdr-split .pdr-nm{font-size:.84rem;margin-top:3px;}',
    '.pdr-split .pdr-pod.champ .pdr-nm{font-size:.92rem;}',
    '.pdr-split .pdr-place{font-size:.5rem;letter-spacing:.08em;}',
    '.pdr-split .pdr-wins{font-size:1.35rem;margin-top:5px;}',
    '.pdr-split .pdr-pod.champ .pdr-wins{font-size:1.6rem;}',
    '.pdr-split .pdr-wins i{font-size:.5rem;margin-top:2px;}',
    '.pdr-split .pdr-sub{font-size:.62rem;margin-top:4px;}',
    '.pdr-split .pdr-row{padding:6px 2px;gap:7px;}',
    '.pdr-split .pdr-rn{font-size:.9rem;}',
    '.pdr-split .pdr-rw{font-size:1rem;}',
    '.pdr-split .pdr-rm{font-size:.64rem;}',
    '@container (max-width:520px){.pdr-cols{grid-template-columns:minmax(0,1fr);}.pdr-cols>.pdr-col+.pdr-col{margin-top:26px;}}',
    '.pdr-row{display:flex;align-items:center;gap:9px;padding:7px 4px;border-bottom:1px solid var(--pdr-line);}',
    '.pdr-rk{font-size:.86rem;font-weight:800;color:var(--pdr-muted);width:20px;text-align:center;flex-shrink:0;}',
    '.pdr-row.medal .pdr-rk{font-size:1.1rem;}',
    '.pdr-rn{font-weight:700;font-size:1.02rem;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.pdr-rw{font-weight:900;color:var(--pdr-army);font-size:1.15rem;}',
    '.pdr-row.pdr-off .pdr-rn,.pdr-row.pdr-off .pdr-rw{color:var(--pdr-muted);}',
    '.pdr-note{margin-top:10px;text-align:center;font-size:.72rem;font-weight:700;color:var(--pdr-muted);letter-spacing:.02em;}',
    '.pdr-rm{font-size:.72rem;font-weight:700;color:var(--pdr-muted);letter-spacing:.03em;white-space:nowrap;}',
    // footer + actions
    '.pdr-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 10px;padding:14px 20px 18px;color:var(--pdr-muted);}',
    '.pdr-foot b{color:var(--pdr-ink);font-weight:900;letter-spacing:.02em;}',
    '.pdr-foot>div{white-space:nowrap;}',
    '.pdr-foot .r{text-align:right;line-height:1.2;margin-left:auto;}',
    '.pdr-foot .r b{display:block;font-size:1rem;letter-spacing:.01em;}',
    '.pdr-foot .r span{display:block;font-size:.66rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;}',
    '.pdr-actions{padding:0 20px 18px;}',
    '.pdr-save{width:100%;border:none;border-radius:9px;background:var(--pdr-army);color:#fff;font-family:inherit;font-weight:800;font-size:.82rem;letter-spacing:.03em;padding:12px;cursor:pointer;transition:filter .15s;}',
    '.pdr-save:hover{filter:brightness(1.08);}',
    '.pdr-save:disabled{opacity:.6;cursor:default;}',
    '.pdr-save.ready{background:#1f7a3a;animation:pdr-pulse 1.1s ease-in-out 3;}',
    '@keyframes pdr-pulse{50%{filter:brightness(1.25);}}',
    // full-screen preview (press-and-hold → Save to Photos)
    '.pdr-ovl{position:fixed;inset:0;z-index:99999;background:rgba(10,16,12,.96);display:flex;flex-direction:column;color:#fff;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-touch-callout:default;}',
    '.pdr-ovl-bar{display:flex;align-items:center;gap:12px;padding:calc(12px + env(safe-area-inset-top)) 14px 10px;}',
    '.pdr-ovl-hint{flex:1;font-size:.9rem;font-weight:600;line-height:1.3;}',
    '.pdr-ovl-hint b{color:#ffd66b;}',
    '.pdr-ovl-close{background:rgba(255,255,255,.14);border:none;color:#fff;font-size:1rem;width:36px;height:36px;border-radius:50%;cursor:pointer;}',
    '.pdr-ovl-scroll{flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding:6px 12px;}',
    '.pdr-ovl-img{display:block;width:100%;max-width:680px;margin:0 auto;border-radius:10px;-webkit-touch-callout:default;-webkit-user-select:auto;user-select:auto;}',
    '.pdr-ovl-foot{display:flex;gap:10px;padding:10px 14px calc(14px + env(safe-area-inset-bottom));}',
    '.pdr-ovl-foot button{flex:1;border:none;border-radius:9px;padding:13px;font-weight:800;font-size:.9rem;cursor:pointer;font-family:inherit;}',
    '.pdr-ovl-share{background:#1f7a3a;color:#fff;}',
    '.pdr-ovl-done{background:rgba(255,255,255,.14);color:#fff;}',
    '.pdr-empty{padding:40px 20px;text-align:center;color:var(--pdr-muted);font-weight:600;}'
  ].join('');

  function injectCSS() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('pd-recap-css')) return;
    var st = document.createElement('style');
    st.id = 'pd-recap-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  var MEDALS = ['🥇', '🥈', '🥉'];
  var PLACES = ['CHAMPION', '2ND PLACE', '3RD PLACE'];

  function podStats(p) {
    var d = p.diff, ds = d > 0 ? '+' + d : d === 0 ? '±0' : '' + d;
    return '<div class="pdr-sub">' + p.gamesPlayed + ' GP · <b>' + ds + '</b></div>';
  }

  function podCard(p, i, unit) {
    if (!p) return '<div></div>';
    return '<div class="pdr-pod' + (i === 0 ? ' champ' : '') + '">' +
      '<div class="pdr-medal">' + MEDALS[i] + '</div>' +
      '<div class="pdr-nm">' + esc(p.name) + '</div>' +
      '<div class="pdr-place">' + PLACES[i] + '</div>' +
      '<div class="pdr-wins">' + esc(p.value != null ? p.value : p.wins) + '<i>' + esc(unit || 'WINS') + '</i></div>' +
      podStats(p) + '</div>';
  }

  // Row in a top list: medal holders show their medal, everyone else their real place.
  function topRow(p) {
    var d = p.diff, ds = d > 0 ? '+' + d : d === 0 ? '±0' : '' + d;
    var med = p.medal >= 0;
    return '<div class="pdr-row' + (med ? ' medal' : '') + (p.eligible === false ? ' pdr-off' : '') + '">' +
      '<span class="pdr-rk">' + (med ? MEDALS[p.medal] : p.rank) + '</span>' +
      '<span class="pdr-rn">' + esc(p.name) + '</span>' +
      '<span class="pdr-rw">' + esc(p.value != null ? p.value : p.wins) + '</span>' +
      '<span class="pdr-rm">' + p.gamesPlayed + ' GP · ' + ds + '</span></div>';
  }

  function notEligibleNote(n) {
    return n > 0 ? '<div class="pdr-note">' + n + (n === 1 ? ' player is' : ' players are') + ' not eligible for the podium</div>' : '';
  }

  // One gender's podium + top 5 (hybrid nights). Empty board -> nothing.
  function genderBoard(label, list, total, podium, notElig, by) {
    if (!list.length) return '';
    var unit = by.replace(/^ranked by /, '').toUpperCase();
    var more = total > 5 ? ('scan for all ' + total) : by;
    podium = podium || [];
    return '<div class="pdr-col">' +
      '<div class="pdr-sec pdr-c"><h3>' + label + ' Podium</h3><span>' + esc(by) + '</span></div>' +
      '<div class="pdr-podium">' + podCard(podium[1], 1, unit) + podCard(podium[0], 0, unit) + podCard(podium[2], 2, unit) + '</div>' +
      notEligibleNote(notElig) +
      '<div class="pdr-sec" style="margin-top:18px"><h3>' + label + ' Top ' + list.length + '</h3><span>' + esc(more) + '</span></div>' +
      '<div class="pdr-top">' + list.map(topRow).join('') + '</div></div>';
  }

  function render(container, state, opts) {
    opts = opts || {};
    injectCSS();
    var r = buildRecapData(state, opts);
    if (!r.totalPlayers) {
      container.innerHTML = '<div class="pdr"><div class="pdr-empty">🏆<br>The recap appears once games have been played.</div></div>';
      return r;
    }
    // Each part stays on one line; the line can only wrap at the separators.
    var meta = [r.timeLabel, r.dateLabel, r.courtLabel].filter(Boolean)
      .map(function (m) { return '<span class="pdr-mp">' + esc(m) + '</span>'; }).join('  ·  ');
    var by = 'ranked by ' + r.metricLabel.toLowerCase();
    var showAll = r.totalPlayers > 10 ? ('scan for all ' + r.totalPlayers + ' players') : by;
    var gs = r.genderSplit, split = !!(gs && gs.men.length && gs.women.length);

    var html = '' +
      '<div class="pdr' + (split ? ' pdr-split' : '') + '" id="pdr-card">' +
        (r.photo ? '<div class="pdr-hero pdr-hero-photo"' + (r.frame ? ' data-frame="' + r.frame + '"' : '') + ' style="background-image:linear-gradient(180deg,rgba(12,30,18,.18) 0%,rgba(12,30,18,.5) 45%,rgba(12,30,18,.86) 100%),url(\'' + r.photo + '\')">' : '<div class="pdr-hero">') +
          '<div class="pdr-hmain">' +
            (r.groupName ? '<div class="pdr-group">' + esc(r.groupName) + '</div>' : '') +
            '<div class="pdr-title">OPEN PLAY <span>RECAP</span></div>' +
            (meta ? '<div class="pdr-meta">' + meta + '</div>' : '') +
            '<div class="pdr-statrow">' +
              '<div class="pdr-stat"><b>' + r.stats.games + '</b><i>' + (r.stats.games === 1 ? 'GAME' : 'GAMES') + '</i></div>' +
              '<div class="pdr-stat"><b>' + r.stats.players + '</b><i>' + (r.stats.players === 1 ? 'PLAYER' : 'PLAYERS') + '</i></div>' +
              '<div class="pdr-stat"><b>' + r.stats.duration + '</b><i>' + r.stats.durationUnit + '</i></div>' +
            '</div>' +
          '</div>' +
          // QR at the bottom of the header, off the faces in an event photo
          (r.viewUrl ? '<div class="pdr-qr"><div class="pdr-qrcode"></div><small>Scan for full results</small></div>' : '') +
        '</div>' +
        '<div class="pdr-body">' +
          (gs
            ? '<div class="pdr-cols">' + genderBoard("Men's", gs.men, gs.menTotal, gs.menPodium, gs.menNotEligible, by) + genderBoard("Women's", gs.women, gs.womenTotal, gs.womenPodium, gs.womenNotEligible, by) + '</div>'
            : '<div class="pdr-sec"><h3>Podium</h3><span>' + esc(by) + '</span></div>' +
              '<div class="pdr-podium">' +
                podCard(r.podium[1], 1, r.metricLabel) + podCard(r.podium[0], 0, r.metricLabel) + podCard(r.podium[2], 2, r.metricLabel) +
              '</div>' + notEligibleNote(r.notEligible) +
              '<div class="pdr-sec" style="margin-top:22px"><h3>Top ' + Math.min(10, r.top10.length) + '</h3><span>' + esc(showAll) + '</span></div>' +
              '<div class="pdr-top">' + r.top10.map(topRow).join('') + '</div>') +
        '</div>' +
        '<div class="pdr-foot"><div>See you next <b>OPEN PLAY</b></div><div class="r"><b>padq.app</b><span>powered by Paddle District</span></div></div>' +
        '<div class="pdr-actions"><button class="pdr-save" type="button">⬇ Save image</button></div>' +
      '</div>';

    container.innerHTML = html;

    // Photo framing for this header's real size (after layout).
    var heroEl = container.querySelector && container.querySelector('.pdr-hero-photo');
    if (heroEl && r.photo) { heroEl.__photo = r.photo; setTimeout(function () { frameHero(heroEl, r.photo).catch(function () {}); }, 0); }

    // QR — reuse the qrcodejs lib the host pages already load.
    if (r.viewUrl) genQR(container.querySelector('.pdr-qrcode'), r.viewUrl);

    // Save-as-image
    var btn = container.querySelector('.pdr-save');
    var card = container.querySelector('#pdr-card');
    if (btn) btn.addEventListener('click', function () { saveImage(card, btn); });
    // Get the PNG ready before the first tap (phones need it in hand at tap time).
    if (card && !opts.noWarmUp) setTimeout(function () { warmUp(card); }, 400);

    return r;
  }

  function genQR(el, url, tries) {
    if (!el) return;
    tries = tries || 0;
    if (!global.QRCode) { if (tries < 12) setTimeout(function () { genQR(el, url, tries + 1); }, 300); return; }
    el.innerHTML = '';
    try {
      new global.QRCode(el, { text: url, width: 80, height: 80, colorDark: '#14331e', colorLight: '#ffffff', correctLevel: global.QRCode.CorrectLevel.M });
    } catch (e) { /* leave blank on failure */ }
  }

  // ---- save as image ------------------------------------------------------
  // Why this is shaped the way it is (phone failures, Sep 2026):
  //  * iOS Safari AND iOS Chrome (every iOS browser is WebKit) ignore or silently
  //    drop a synthetic <a download> click on a data:/blob: URL, and inside the
  //    installed PWA (display:standalone) downloads never work at all. There is
  //    no error to catch — the tap just does nothing.
  //  * The only route to "Save Image → Photos" on iOS is the share sheet
  //    (navigator.share with a File). It must be called synchronously inside the
  //    tap: any await first (CDN script load, html2canvas, toBlob) lets the
  //    transient user activation expire and iOS drops the sheet, again silently.
  //  So the PNG is produced AHEAD of the tap (warmed up when the recap renders,
  //  or on a first tap that then arms the button for a second tap), and the tap
  //  itself only hands the ready File to the share sheet. If sharing is refused
  //  or unavailable, a full-screen preview lets the user press-and-hold the image
  //  → "Save to Photos", which works in every iOS browser.
  var H2C = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
  var FILE_NAME = 'paddle-district-recap';
  function loadH2C() {
    return new Promise(function (resolve, reject) {
      if (global.html2canvas) return resolve(global.html2canvas);
      var s = document.createElement('script');
      s.src = H2C; s.onload = function () { resolve(global.html2canvas); };
      s.onerror = function () { reject(new Error('load failed')); };
      document.head.appendChild(s);
    });
  }
  function fileName() { return FILE_NAME + '-' + new Date().toISOString().slice(0, 10) + '.png'; }

  // Pure: which delivery route to use for this device.
  //   share    — navigator.share({files}) → iOS/Android share sheet ("Save Image")
  //   preview  — full-screen image, press-and-hold → Save to Photos (iOS w/o file share)
  //   download — classic <a download> (desktop browsers)
  function pickSaveStrategy(env) {
    env = env || {};
    if (env.isIOS) return env.canShareFiles ? 'share' : 'preview';
    if (env.coarse && env.canShareFiles) return 'share';
    return 'download';
  }

  function detectEnv() {
    var nav = global.navigator || {};
    var ua = nav.userAgent || '';
    var isIOS = /iP(hone|ad|od)/.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1); // iPadOS masquerades as Mac
    var coarse = false;
    try { coarse = !!(global.matchMedia && global.matchMedia('(pointer:coarse)').matches); } catch (e) {}
    var canShareFiles = false;
    try {
      if (nav.share && nav.canShare && typeof File === 'function') {
        canShareFiles = nav.canShare({ files: [new File([new Uint8Array(1)], 'probe.png', { type: 'image/png' })] });
      }
    } catch (e) { canShareFiles = false; }
    return { isIOS: isIOS, coarse: coarse, canShareFiles: canShareFiles };
  }

  // Render the card to {file, url}. Captures a detached clone rather than the live
  // card: the card uses container-type:inline-size for its @container rules and
  // html2canvas 1.4.1 mishandles containment (QR came out blank); the clone is
  // forced to the fixed 680px layout with containment off, and drops the button
  // row so the PNG never shows it.
  function producePng(card) {
    var clone = card.cloneNode(true);
    clone.style.containerType = 'normal';
    clone.style.width = '680px';
    clone.style.maxWidth = '680px';
    clone.style.margin = '0';
    clone.style.boxShadow = 'none';
    var act = clone.querySelector('.pdr-actions');
    if (act && act.parentNode) act.parentNode.removeChild(act);
    var holder = document.createElement('div');
    holder.style.cssText = 'position:fixed;left:-99999px;top:0;width:680px;pointer-events:none;';
    holder.appendChild(clone);
    document.body.appendChild(holder);
    function cleanup() { if (holder.parentNode) holder.parentNode.removeChild(holder); }

    // Re-frame the photo for the 680px export size (the clone lost the on-screen sizing).
    var srcHero = card.querySelector('.pdr-hero-photo'), cloneHero = clone.querySelector('.pdr-hero-photo');
    var framed = (srcHero && srcHero.__photo) ? frameHero(cloneHero, srcHero.__photo).catch(function () {}) : Promise.resolve();
    return framed.then(loadH2C).then(function (h2c) {
      return h2c(clone, { backgroundColor: '#f7f4ea', scale: Math.min(3, (global.devicePixelRatio || 1) * 2), useCORS: true, width: 680, windowWidth: 720 });
    }).then(function (canvas) {
      return new Promise(function (resolve, reject) {
        var done = function (blob) {
          cleanup();
          if (!blob) return reject(new Error('toBlob failed'));
          var name = fileName();
          var file = (typeof File === 'function') ? new File([blob], name, { type: 'image/png' }) : blob;
          resolve({ file: file, url: URL.createObjectURL(blob), name: name });
        };
        if (canvas.toBlob) canvas.toBlob(done, 'image/png');
        else { // very old WebKit: data URL → blob
          var b = atob(canvas.toDataURL('image/png').split(',')[1]), u8 = new Uint8Array(b.length);
          for (var i = 0; i < b.length; i++) u8[i] = b.charCodeAt(i);
          done(new Blob([u8], { type: 'image/png' }));
        }
      });
    }).catch(function (e) { cleanup(); throw e; });
  }

  // One PNG cache per rendered card (a re-render makes a new card → fresh cache).
  var pngCache = (typeof WeakMap === 'function') ? new WeakMap() : null;
  function cacheFor(card, opts) {
    if (opts && opts.cache) return opts.cache;
    if (!pngCache) return (card._pdrPng = card._pdrPng || {});
    var c = pngCache.get(card); if (!c) { c = {}; pngCache.set(card, c); }
    return c;
  }
  function ensurePng(card, opts) {
    var c = cacheFor(card, opts);
    if (c.png) return Promise.resolve(c.png);
    if (!c.promise) {
      var produce = (opts && opts.producePng) || producePng;
      c.promise = produce(card).then(function (png) { c.png = png; return png; }, function (e) { c.promise = null; throw e; });
    }
    return c.promise;
  }
  // Called right after render: get the PNG ready before the user ever taps, so the
  // tap can go straight to the share sheet. Waits for the QR to appear first.
  function warmUp(card, opts) {
    var tries = 0;
    (function tick() {
      var qr = card.querySelector && card.querySelector('.pdr-qrcode');
      var qrReady = !qr || (qr.children && qr.children.length > 0);
      if (!qrReady && tries++ < 15) return setTimeout(tick, 300);
      ensurePng(card, opts).catch(function () { /* the tap path reports failures */ });
    })();
  }

  // Full-screen preview: works on every iOS browser (press-and-hold → Save to Photos).
  function openPreview(png, opts) {
    var doc = (opts && opts.document) || document;
    var ovl = doc.createElement('div');
    ovl.className = 'pdr-ovl';
    if (ovl.classList) ovl.classList.add('pdr-ovl');
    var share = (opts && opts.share) || (global.navigator && global.navigator.share ? function (d) { return global.navigator.share(d); } : null);
    var env = (opts && opts.env) || detectEnv();
    ovl.innerHTML =
      '<div class="pdr-ovl-bar">' +
        '<div class="pdr-ovl-hint">Press and hold the image, then tap <b>Save to Photos</b></div>' +
        '<button type="button" class="pdr-ovl-close" aria-label="Close">✕</button>' +
      '</div>' +
      '<div class="pdr-ovl-scroll"><img class="pdr-ovl-img" alt="Open Play recap" src="' + esc(png.url) + '"></div>' +
      '<div class="pdr-ovl-foot">' +
        (share && env.canShareFiles ? '<button type="button" class="pdr-ovl-share">Share / Save…</button>' : '') +
        '<button type="button" class="pdr-ovl-done">Done</button>' +
      '</div>';
    doc.body.appendChild(ovl);
    function close() { if (ovl.parentNode) ovl.parentNode.removeChild(ovl); }
    var x = ovl.querySelector && ovl.querySelector('.pdr-ovl-close'); if (x) x.addEventListener('click', close);
    var d = ovl.querySelector && ovl.querySelector('.pdr-ovl-done'); if (d) d.addEventListener('click', close);
    var s = ovl.querySelector && ovl.querySelector('.pdr-ovl-share');
    if (s) s.addEventListener('click', function () { share({ files: [png.file], title: 'Open Play Recap' }).catch(function () {}); });
    return ovl;
  }

  // Deliver a READY png. Must run synchronously inside the tap for the share route.
  function deliver(png, strategy, opts) {
    var doc = (opts && opts.document) || document;
    if (strategy === 'share') {
      var share = (opts && opts.share) || function (d) { return global.navigator.share(d); };
      var p;
      try { p = share({ files: [png.file], title: 'Open Play Recap' }); } catch (e) { p = Promise.reject(e); }
      return Promise.resolve(p).catch(function (e) {
        if (e && e.name === 'AbortError') return; // user closed the sheet — not an error
        openPreview(png, opts);                    // activation lost / share refused → guaranteed route
      });
    }
    if (strategy === 'preview') { openPreview(png, opts); return Promise.resolve(); }
    var a = doc.createElement('a');
    a.href = png.url;
    a.download = png.name || fileName();
    a.click();
    return Promise.resolve();
  }

  // opts (all optional, used by tests): env, document, share, producePng, cache.
  function saveImage(card, btn, opts) {
    if (!card) return;
    opts = opts || {};
    var env = opts.env || detectEnv();
    var strategy = pickSaveStrategy(env);
    var label = btn ? (btn._pdrLabel || btn.textContent) : '';
    if (btn) btn._pdrLabel = label;
    var c = cacheFor(card, opts);

    function restore() { if (btn) { btn.disabled = false; btn.textContent = label; if (btn.classList) btn.classList.remove('ready'); } }

    if (c.png) { // ready → hand it over inside this very tap
      restore();
      deliver(c.png, strategy, opts);
      return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'Preparing image…'; }
    ensurePng(card, opts).then(function (png) {
      if (strategy === 'download') { restore(); deliver(png, strategy, opts); return; } // desktop: async is fine
      // Phone: NEVER fire the share sheet after an await — iOS drops it. Arm a second tap.
      if (btn) { btn.disabled = false; btn.textContent = '✓ Ready: tap to save to Photos'; if (btn.classList) btn.classList.add('ready'); }
    }).catch(function () {
      if (btn) { btn.disabled = false; btn.textContent = 'Save unavailable: use the QR'; setTimeout(function () { restore(); }, 2600); }
    });
  }

  var api = { buildRecapData: buildRecapData, playTime: playTime, sessionSpan: sessionSpan,
    rankList: rankList, medalMap: medalMap, podiumEligible: podiumEligible, isLockedIn: isLockedIn,
    normMetric: normMetric, metricText: metricText, METRICS: METRICS,
    fmtTimeRange: fmtTimeRange, fmtDate: fmtDate, phHHMM: phHHMM, phTimeOn: phTimeOn, render: render, photoLayout: photoLayout, frameHero: frameHero, saveImage: saveImage, pickSaveStrategy: pickSaveStrategy, detectEnv: detectEnv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.PDRecap = api;
  else if (typeof globalThis !== 'undefined') globalThis.PDRecap = api; // Node ESM test hook
})(typeof window !== 'undefined' ? window : globalThis);
