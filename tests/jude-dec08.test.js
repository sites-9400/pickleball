// Jude's Dec 2026 list (PADQ_Update + PADQ_answers):
//  1. Max games: under-max players go first; top up with fewest-games at-max players;
//     checked-in only; back to normal once everyone reached it; locked partners stay
//     together; scope everyone / per group; organizer only.
//  2. No podium: per-player switch, locked-in off by default, real place kept, next
//     eligible moves up, "N players not eligible" note.
//  3. Rank by: organizer metric decides the medals; ties by point difference.
//  4. Recap times: always Philippine time; organizer can edit start/end; length follows.
//  5. End live view: players' page hides the rankings until the recap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildRules, SESSION_KEYS } from '../scripts/gen-firebase-rules.mjs';
import { loadApp, snap } from './apphtml-harness.mjs';
import '../recap.js';

const R = globalThis.PDRecap;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIN = 60000, H = 60 * MIN;
const pl = (id, name, gp, w, pf, pa, over = {}) => ({ id, name, gamesPlayed: gp, wins: w, losses: gp - w, points: pf, pointsAgainst: pa, ...over });

// ---------- 3. Rank by ----------
const ROSTER = [
  pl(1, 'Ana', 6, 5, 60, 40),   // wins 5, pts 60, win% 83, pt% 60, +20
  pl(2, 'Bea', 6, 4, 70, 45),   // wins 4, pts 70, win% 67, pt% 61, +25
  pl(3, 'Cat', 2, 2, 22, 8),    // wins 2, pts 22, win% 100, pt% 73, +14
  pl(4, 'Dee', 6, 5, 58, 40),   // wins 5, pts 58, +18 (ties Ana on wins, lower diff)
];
test('rank by wins / points / win % / point %, ties by point difference', () => {
  const names = m => R.rankList(ROSTER, m).map(p => p.name);
  assert.deepEqual(names('wins'), ['Ana', 'Dee', 'Bea', 'Cat']);
  assert.deepEqual(names('points'), ['Bea', 'Ana', 'Dee', 'Cat']);
  assert.deepEqual(names('winpct'), ['Cat', 'Ana', 'Dee', 'Bea']);
  assert.deepEqual(names('ptpct'), ['Cat', 'Bea', 'Ana', 'Dee']);
  assert.equal(R.normMetric('nonsense'), 'wins');
});

test('recap podium and labels follow the organizer metric', () => {
  const r = R.buildRecapData({ players: ROSTER, rankBy: 'points', gameHistory: [{}] }, {});
  assert.deepEqual(r.podium.map(p => p.name), ['Bea', 'Ana', 'Dee']);
  assert.equal(r.podium[0].value, '70');
  assert.equal(r.metricLabel, 'POINTS');
  const pct = R.buildRecapData({ players: ROSTER, rankBy: 'winpct', gameHistory: [{}] }, {});
  assert.equal(pct.podium[0].value, '100%');
});

// ---------- 2. No podium ----------
test('locked-in players are off the podium by default but keep their place', () => {
  const ps = [
    pl(1, 'Chrisly', 5, 5, 55, 23, { partnerId: 2 }),
    pl(2, 'Christy', 5, 5, 55, 23, { partnerId: 1 }),
    pl(3, 'Isay', 6, 5, 59, 33), pl(4, 'Azenith', 6, 5, 58, 38), pl(5, 'Abby', 6, 4, 56, 36), pl(6, 'Che', 6, 4, 56, 38),
  ];
  const r = R.buildRecapData({ players: ps, gameHistory: [{}] }, {});
  assert.deepEqual(r.podium.map(p => p.name), ['Isay', 'Azenith', 'Abby'], 'next eligible move up');
  assert.deepEqual(r.top10.slice(0, 2).map(p => [p.name, p.rank, p.medal, p.eligible]),
    [['Chrisly', 1, -1, false], ['Christy', 2, -1, false]], 'still ranked 1 and 2');
  assert.equal(r.notEligible, 2);
});

test('host can put a locked-in player back on, and take anyone off', () => {
  const ps = [
    pl(1, 'Lock', 5, 5, 55, 20, { partnerId: 2, podium: true }),
    pl(2, 'Mate', 5, 5, 55, 23, { partnerId: 1 }),
    pl(3, 'Host', 6, 5, 59, 33, { podium: false }),
    pl(4, 'Early', 3, 3, 33, 10, { podium: false }),
    pl(5, 'Ok', 6, 4, 56, 36),
  ];
  const r = R.buildRecapData({ players: ps, gameHistory: [{}] }, {});
  assert.deepEqual(r.podium.map(p => p.name), ['Lock', 'Ok']);
  assert.equal(r.notEligible, 3);
  // an unlocked pair (one-sided partnerId) is not "locked-in"
  assert.equal(R.podiumEligible({ id: 9, partnerId: 1 }, ps), true);
});

test('recap shows the not-eligible note; hybrid podiums skip ineligible players too', () => {
  globalThis.document ??= { getElementById: () => null, head: { appendChild() {} }, createElement: () => ({}) };
  const c = { innerHTML: '', querySelector: () => null };
  const ps = [pl(1, 'M1', 4, 4, 44, 10, { gender: 'm', podium: false }), pl(2, 'M2', 4, 3, 40, 20, { gender: 'm' }),
    pl(3, 'W1', 4, 4, 44, 12, { gender: 'f' }), pl(4, 'W2', 4, 2, 30, 30, { gender: 'f' })];
  R.render(c, { players: ps, gameHistory: [{}], rankBy: 'points' }, {});
  assert.match(c.innerHTML, /1 player is not eligible for the podium/);
  assert.match(c.innerHTML, /ranked by points/);
  const r = R.buildRecapData({ players: ps, gameHistory: [{}], hybrid: true, mode: { matchmaking: 'waittime' } }, {});
  assert.deepEqual(r.genderSplit.menPodium.filter(Boolean).map(p => p.name), ['M2']);
  assert.equal(r.genderSplit.menNotEligible, 1);
});

// ---------- 4. Recap times ----------
test('recap times are Philippine time on a laptop set to New York time', () => {
  const code = `import(${JSON.stringify(join(ROOT, 'recap.js'))}).then(()=>{const R=globalThis.PDRecap;` +
    `const s=Date.UTC(2026,11,5,10,0), e=Date.UTC(2026,11,5,14,30);` + // 6:00 PM - 10:30 PM Manila
    `const r=R.buildRecapData({players:[{id:1,name:'A',gamesPlayed:1,wins:1,points:11,pointsAgainst:3}],gameHistory:[{startedAt:s,endedAt:e}]},{});` +
    `process.stdout.write(JSON.stringify([r.timeLabel,r.dateLabel]));})`;
  for (const tz of ['America/New_York', 'UTC', 'Asia/Manila']) {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TZ: tz } }).toString();
    assert.deepEqual(JSON.parse(out), ['6–10:30 PM', 'SATURDAY · DECEMBER 5'], tz);
  }
});

test('edited start/end win, and the hours follow them', () => {
  const s = Date.UTC(2026, 11, 5, 10, 0), e = Date.UTC(2026, 11, 5, 11, 0);
  const st = { players: ROSTER, gameHistory: [{ startedAt: s, endedAt: e }] };
  assert.equal(R.buildRecapData(st, {}).timeLabel, '6–7 PM');
  const ed = { ...st, recapStart: R.phTimeOn(s, '17:00'), recapEnd: R.phTimeOn(s, '21:00') };
  const r = R.buildRecapData(ed, {});
  assert.equal(r.timeLabel, '5–9 PM');
  assert.deepEqual([r.stats.duration, r.stats.durationUnit], [4, 'HOURS']);
  assert.equal(R.sessionSpan(ed).ms, 4 * H);
  const half = R.buildRecapData({ ...st, recapStart: R.phTimeOn(s, '17:00'), recapEnd: R.phTimeOn(s, '21:30') }, {});
  assert.deepEqual([half.stats.duration, half.stats.durationUnit], [4.5, 'HOURS']);
  assert.equal(R.phHHMM(ed.recapStart), '17:00');
});

// ---------- app.html (harness) ----------
const NOW = 1_800_000_000_000;
function app(players, over = {}) {
  const a = loadApp({ recap: true });
  const writes = [];
  a.windowMock._fbWrite = d => writes.push(JSON.parse(JSON.stringify(d)));
  a.run(`window._uid = 'owner1';`);
  a.run(`window._fbApplyRemote(${JSON.stringify(snap({
    mode: { matchmaking: 'waittime', format: 'doubles' }, sessionStartTime: NOW - 2 * H,
    players, queueOrder: players.map(p => p.id),
    courtDefs: [{ id: 1, name: 'Court 1' }, { id: 2, name: 'Court 2' }], ...over,
  }))});`);
  a.writes = writes;
  return a;
}
const P = (id, gp, over = {}) => ({ id, name: 'P' + id, present: true, gamesPlayed: gp, wins: 0, losses: gp, points: 0, pointsAgainst: 0,
  lastPlayedRound: gp, skill: 'intermediate', ...over });
const ids = (a, js) => JSON.parse(a.run(`JSON.stringify((${js}).map(p=>p.id).sort((x,y)=>x-y))`));
// The Up Next match the app reserved when the session loaded.
const upNext = (a) => { const m = JSON.parse(a.run('JSON.stringify(matchQueue[0])')); return [...m.team1, ...m.team2].sort((x, y) => x - y); };
const freePool = (a, need = 4) => { a.run('matchQueue=[]'); return ids(a, `maxGamesPool(getFreeWaiting(), ${need})`); };

test('max games: under-max players are picked first, in every queue mode', () => {
  // 8 regulars at 7 games have waited longest; 4 late arrivals at 2 games
  const ps = [...[1, 2, 3, 4, 5, 6, 7, 8].map(i => P(i, 7, { lastPlayedRound: 0 })), ...[9, 10, 11, 12].map(i => P(i, 2, { lastPlayedRound: 5 }))];
  for (const mode of ['waittime', 'random', 'balanced']) {
    const a = app(ps, { maxGames: 7, mode: { matchmaking: mode, format: 'doubles' } });
    assert.deepEqual(upNext(a), [9, 10, 11, 12], mode);
    const off = app(ps, { mode: { matchmaking: mode, format: 'doubles' } });
    assert.equal(off.run('maxGamesActive()'), false);
    // By wait time alone sends the longest waiters (the regulars); Numbering/Balanced
    // already lean to fewer games, so only the wait-time baseline is checked.
    if (mode === 'waittime') assert.notDeepEqual(upNext(off), [9, 10, 11, 12], 'without max games the longest waiters go');
  }
});

test('max games: too few under the max: fill with at-max players who have the fewest games', () => {
  const ps = [P(1, 9, { lastPlayedRound: 0 }), P(2, 9, { lastPlayedRound: 0 }), P(3, 7, { lastPlayedRound: 1 }), P(4, 8, { lastPlayedRound: 0 }),
    P(5, 7, { lastPlayedRound: 2 }), P(6, 3), P(7, 4)];
  const a = app(ps, { maxGames: 7 });
  assert.deepEqual(freePool(a), [3, 5, 6, 7]);
});

test('max games: players can pass the max; off-site players do not hold the queue', () => {
  // everyone here has reached 7 (one is at 9): normal queue. The absent late arrival is ignored.
  const ps = [P(1, 7), P(2, 9), P(3, 7), P(4, 8), P(5, 1, { present: false })];
  const a = app(ps, { maxGames: 7 });
  assert.equal(a.run('maxGamesActive()'), false);
  assert.match(a.run('maxGamesStatus()'), /all reached it/);
});

test('max games: locked partners stay together if either is under', () => {
  const ps = [P(1, 7, { partnerId: 2, lastPlayedRound: 0 }), P(2, 3, { partnerId: 1 }), P(3, 2), P(4, 2), P(5, 7, { lastPlayedRound: 0 }), P(6, 7, { lastPlayedRound: 0 })];
  const a = app(ps, { maxGames: 7 });
  assert.deepEqual(freePool(a), [1, 2, 3, 4]);
});

test('max games: per group on hybrid nights, or everyone together', () => {
  // men all at max, women still under: group scope -> men play normally; 'all' -> men still prioritised by games
  const ps = [...[1, 2, 3, 4, 5].map(i => P(i, i === 5 ? 8 : 7, { gender: 'm' })), ...[6, 7, 8, 9].map(i => P(i, 2, { gender: 'f' }))];
  const hyb = { hybrid: true, courtDefs: [{ id: 1, name: 'Court 1', group: 'men' }, { id: 2, name: 'Court 2', group: 'women' }] };
  const grp = app(ps, { maxGames: 7, maxGamesScope: 'group', ...hyb });
  assert.equal(grp.run(`(()=>{const sv=players; players=players.filter(p=>p.gender==='m'); const r=maxGamesActive(); players=sv; return r;})()`), false);
  const all = app(ps, { maxGames: 7, maxGamesScope: 'all', ...hyb });
  assert.equal(all.run(`(()=>{_mgEveryone=presentPlayers(); const sv=players; players=players.filter(p=>p.gender==='m'); const r=maxGamesActive(); players=sv; _mgEveryone=null; return r;})()`), true);
});

test('max games: organizer turns it on, changes it, turns it off (saved, admin-only bar)', () => {
  const a = app([P(1, 7), P(2, 2), P(3, 2), P(4, 2), P(5, 2)]);
  a.run('setMaxGames(7, "all")');
  assert.equal(a.writes.at(-1).maxGames, 7);
  assert.match(a.captured['hybridBar'], /Max 7 · 4 still under/);
  a.run('setMaxGames(9)');
  assert.equal(a.writes.at(-1).maxGames, 9);
  a.run('setMaxGames(0)');
  assert.equal(a.writes.at(-1).maxGames, null, 'off clears the key');
  assert.doesNotMatch(a.captured['hybridBar'], /still under/);
});

test('rankings tab: medals follow Rank by and skip no-podium players; table keeps real places', () => {
  const ps = [P(1, 6, { wins: 6, points: 66, pointsAgainst: 20, podium: false }), P(2, 6, { wins: 5, points: 70, pointsAgainst: 40 }),
    P(3, 6, { wins: 4, points: 60, pointsAgainst: 50 }), P(4, 6, { wins: 3, points: 50, pointsAgainst: 55 })];
  const a = app(ps, { rankBy: 'wins' });
  a.run('renderRankings()');
  const h = a.captured['rankTable'];
  assert.match(h, /rank-off"><td><span class="rank-num">1<\/span>/, 'host keeps #1, no medal');
  assert.match(h, /no podium/);
  assert.ok(h.indexOf('🥇') > h.indexOf('P1') && h.indexOf('🥇') < h.indexOf('P3'), 'gold to P2');
  a.run('renderStandingsStrip()');
  assert.match(a.captured['liveStandings'], /6W · \+46/);
});

test('rank by is saved; the no-podium switch toggles and returns to the default', () => {
  const a = app([P(1, 2, { partnerId: 2 }), P(2, 2, { partnerId: 1 }), P(3, 2)]);
  a.run('setRankBy("ptpct")');
  assert.equal(a.writes.at(-1).rankBy, 'ptpct');
  assert.equal(a.run('rankSort'), 'ptpct', 'table opens on the organizer metric');
  // locked-in: off by default -> tap puts back on (podium:true) -> tap again returns to default (key removed)
  assert.equal(a.run('podiumOk(getPlayer(1))'), false);
  a.run('togglePodium(1)'); assert.equal(a.run('getPlayer(1).podium'), true);
  a.run('togglePodium(1)'); assert.equal(a.run('"podium" in getPlayer(1)'), false);
  a.run('togglePodium(3)'); assert.equal(a.run('getPlayer(3).podium'), false);
  a.run('renderPlayers()');
  assert.match(a.captured['playerList'], /No podium \(locked-in\)/);
});

test('End live view is saved, shown in the bar, and the organizer can undo it', () => {
  const a = app([P(1, 2)]);
  a.run('toggleLiveHidden()');
  assert.equal(a.writes.at(-1).liveHidden, true);
  assert.match(a.captured['hybridBar'], /Rankings hidden from players/);
  a.run('toggleLiveHidden()');
  assert.equal(a.writes.at(-1).liveHidden, false);
});

test('a session that never used these settings writes none of the new keys', () => {
  const a = app([P(1, 2), P(2, 2), P(3, 2), P(4, 2)]);
  a.run('saveState()');
  const w = a.writes.at(-1);
  for (const k of ['rankBy', 'recapStart', 'recapEnd', 'liveHidden', 'maxGames', 'maxGamesScope']) assert.ok(!(k in w), k);
});

test('rules accept the new keys and reject junk', () => {
  const r = buildRules().rules.sessions.$sid;
  for (const k of ['rankBy', 'recapStart', 'recapEnd', 'liveHidden', 'maxGames', 'maxGamesScope']) {
    assert.ok(SESSION_KEYS.includes(k), k);
    assert.ok(r[k]['.write'] && r[k]['.validate'], k);
  }
  assert.match(r.rankBy['.validate'], /wins\|points\|winpct\|ptpct/);
  assert.match(r.maxGames['.validate'], />= 1 && .* <= 50/);
});
