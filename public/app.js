// ACT 304 web client. Renders the player's view and sends actions through a transport
// (online: Socket.IO server; local: in-browser engine with computer players).
import { STR, LOG, RULES_TEXT } from './i18n.js';
import { BOARD, CATS, RULES, parseCard, projectOf } from './shared/rules.js';
import { PROJECTS, QUESTIONS, FACTS } from './shared/content.js';
import { startLocal, hasSavedGame } from './local.js';

{
const $app = document.getElementById('app');
const OFFLINE = !!window.ACT304_OFFLINE; // built without a server: computer opponents only
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function getToken() {
  let tk = LS.get('act304.token', '');
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(tk)) {
    const a = new Uint8Array(18);
    crypto.getRandomValues(a);
    tk = Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'[b & 63]).join('');
    LS.set('act304.token', tk);
  }
  return tk;
}

const freshUi = () => ({ sel: null, mode: null, trade: { to: '', give: '', request: '' }, claim: null, back: null, discard: [], tab: 'log', peek: false, zoom: null, rules: false, endOpen: true });
const S = {
  lang: LS.get('act304.lang', (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'),
  name: LS.get('act304.name', ''),
  level: LS.get('act304.level', 'normal'),
  token: getToken(),
  screen: 'home', tr: null, room: null, view: null, chat: [], unread: 0, offset: 0, online: true,
  joinCode: (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5),
  ui: freshUi(), turnKey: null, lastRoll: null, myTurnSeen: false,
};
const t = (k, p = {}) => String(STR[S.lang][k] ?? STR.en[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => (p[x] ?? ''));

// ---------------------------------------------------------------- card + player helpers
function cardInfo(id) {
  const c = parseCard(id);
  const p = projectOf(c.project);
  const [vn, ds] = c.good ? p.good : p.bad;
  return { ...c, id, pn: p.name, vn, ds, purpose: p.purpose };
}
const catName = (c) => t('cat_' + c);
const seatOf = (v, pid) => v.players.findIndex((p) => p.id === pid);
const pname = (v, pid) => (v.players.find((p) => p.id === pid) || {}).name || '?';
const nameB = (v) => (pid) => `<b>${esc(pname(v, pid))}</b>`;
const cardLabel = (id) => { const i = cardInfo(id); return `${esc(i.vn)} (${i.good ? 'GOOD' : 'BAD'})`; };
const projLabel = (key) => esc((projectOf(key) || {}).name || key);

function cardHtml(id, { cls = '', act = 'sel', note = '' } = {}) {
  const i = cardInfo(id);
  return `<button class="card ${cls}" data-act="${act}" data-card="${id}" aria-label="${esc(i.pn)}: ${esc(i.vn)}">
    <span class="cat" style="color:var(--c${i.cat});border-color:var(--c${i.cat})"><span>${esc(catName(i.cat))}</span><span>T${i.task}</span></span>
    <span class="pn">${esc(i.pn)}</span><span class="vn" style="color:var(--c${i.cat})">${esc(i.vn)}</span>
    ${cls.includes('big') ? `<span class="ds">${esc(i.ds)}</span>` : ''}
    ${note}<span class="st ${i.good ? 'g' : 'b'}">${i.good ? 'GOOD' : 'BAD'}</span></button>`;
}

function slotHtml(v, owner, cat, { mine = false } = {}) {
  const slot = owner.built[cat];
  const short = esc(catName(cat).split(/[ &与]/)[0]);
  const visitable = S.ui.mode === 'visit' && !mine && slot && !slot.revealed && slot.card === null;
  const seen = !mine && v.me.seen.some((x) => x.target === owner.id && x.cat === cat);
  if (!slot) return `<div class="slot"><span class="c" style="color:var(--c${cat})">${short}</span>${esc(t('emptySlot'))}</div>`;
  if (!slot.card) {
    return `<button class="slot built ${visitable ? 'pick' : ''} ${seen ? 'seen' : ''}" ${visitable ? `data-act="visitSlot" data-pid="${esc(owner.id)}" data-cat="${cat}"` : 'disabled'} aria-label="${short} ${esc(t('hidden'))}"><span class="c">${short}</span>${esc(t('hidden'))}</button>`;
  }
  const i = cardInfo(slot.card);
  return `<button class="slot built face" data-act="zoom" data-card="${slot.card}"><span class="c" style="color:var(--c${cat})">${short}${slot.revealed ? ' · ' + esc(t('revealed')) : ''}</span>${esc(i.vn)}<span class="st ${i.good ? 'g' : 'b'}">${i.good ? 'G' : 'B'}</span></button>`;
}

// ---------------------------------------------------------------- board
const ICON = {
  G: '<svg viewBox="0 0 40 40" fill="none" stroke="#1f5d55" stroke-width="2.6"><ellipse cx="20" cy="20" rx="16" ry="6"/><ellipse cx="20" cy="20" rx="16" ry="6" transform="rotate(60 20 20)"/><ellipse cx="20" cy="20" rx="16" ry="6" transform="rotate(120 20 20)"/><circle cx="20" cy="20" r="3" fill="#1f5d55"/></svg>',
  I: '<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="3.6" fill="#111"/><path fill="#111" d="M20 15a5 5 0 0 0-4.3 2.5L8.8 13.5A13 13 0 0 1 20 7zM24.3 17.5A5 5 0 0 0 20 15V7a13 13 0 0 1 11.2 6.5zM15.7 22.5 8.8 26.5A13 13 0 0 1 7 20h8a5 5 0 0 0 .7 2.5zM33 20a13 13 0 0 1-1.8 6.5l-6.9-4A5 5 0 0 0 25 20zM24.3 22.5l6.9 4A13 13 0 0 1 20 33v-8a5 5 0 0 0 4.3-2.5zM20 25v8a13 13 0 0 1-11.2-6.5l6.9-4A5 5 0 0 0 20 25z" transform="rotate(30 20 20)"/></svg>',
  F: '<svg viewBox="0 0 40 40" fill="none" stroke="#9a6a1c" stroke-width="2.6"><path d="M20 6a10 10 0 0 0-6 18v4h12v-4a10 10 0 0 0-6-18z"/><path d="M15 32h10M17 36h6"/></svg>',
  X: '<svg viewBox="0 0 40 40" fill="none" stroke="#1b2405" stroke-width="3.4"><circle cx="17" cy="17" r="10"/><path d="M24.5 24.5 34 34" stroke-linecap="round"/></svg>',
  start: '<svg viewBox="0 0 40 40" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round"><path d="M8 32 32 8M16 8h16v16"/></svg>',
};
const TILE_LBL = { en: { G: 'GENERAL', I: 'INCIDENT', F: 'SUPPORT', X: 'INSPECTION', start: 'START' }, zh: { G: '常识', I: '核事故', F: '支援', X: '核检查', start: '起点' } };
// 44 tiles on a 12x12 grid: 4 corners (0, 11, 22, 33) and 10 tiles per side.
function tileRC(i) {
  if (i <= 11) return [0, i];
  if (i <= 22) return [i - 11, 11];
  if (i <= 33) return [11, 11 - (i - 22)];
  return [11 - (i - 33), 0];
}
const SIDE = (i) => (i > 0 && i < 11 ? 'top' : i > 11 && i < 22 ? 'right' : i > 22 && i < 33 ? 'bottom' : i > 33 ? 'left' : '');
const FR = [0.725, ...Array.from({ length: 10 }, (_, k) => 1.45 + k + 0.5), 1.45 + 10 + 0.725].map((x) => (x / 12.9) * 100);
const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
function dieHtml(n, anim) {
  const pips = (PIPS[n] || []).map((k) => `<i style="left:${25 + ((k - 1) % 3) * 25}%;top:${25 + Math.floor((k - 1) / 3) * 25}%"></i>`).join('');
  return `<div class="die ${anim ? 'roll' : ''}" ${n ? `aria-label="${esc(t('rolled', { n }))}"` : ''}>${pips}</div>`;
}

function boardHtml(v) {
  const curPid = v.turn && !v.winner ? v.players[v.turn.seat].id : null;
  const curPos = curPid ? v.players[v.turn.seat].pos : -1;
  const tiles = BOARD.map((tile, i) => {
    const [r, c] = tileRC(i);
    return `<div class="tile ${tile.kind} ${SIDE(i)} ${i === curPos ? 'here' : ''}" style="grid-row:${r + 1};grid-column:${c + 1}" title="${esc(t('tile_' + tile.kind))}">${ICON[tile.kind]}<span class="lbl">${TILE_LBL[S.lang][tile.kind]}</span></div>`;
  }).join('');
  const pawns = v.players.map((p, k) => {
    const [r, c] = tileRC(p.pos);
    const dx = [-1.6, 1.6, -1.6, 1.6][k], dy = [-1.6, -1.6, 1.6, 1.6][k];
    return `<span class="pawn ${p.id === curPid ? 'cur' : ''} ${p.out ? 'out' : ''}" style="left:${FR[c] + dx}%;top:${FR[r] + dy}%;background:var(--p${k})" title="${esc(p.name)}">${esc(p.name.replace(/^Dr\.\s*/, '').slice(0, 1).toUpperCase())}</span>`;
  }).join('');
  const roll = v.turn && v.turn.roll;
  const anim = roll && S.lastRoll !== `${v.round}-${v.turn.seat}-${roll}`;
  if (anim) S.lastRoll = `${v.round}-${v.turn.seat}-${roll}`;
  const low = v.trust < RULES.trustFloor;
  return `<div class="board" role="img" aria-label="ACT 304 board">${tiles}
    <div class="centre">
      <div style="text-align:center"><div class="mark">ACT304</div><div class="motto">BUILD SAFELY. PROTECT PUBLIC TRUST. FIND THE TRAITOR.</div></div>
      <div class="dial"><div><div class="big ${low ? 'low' : ''}">${v.trust}%</div><div class="cap">${esc(t('trust'))}</div></div>${dieHtml(roll, anim)}</div>
      <div class="decks"><div class="deck g">NUCLEAR GENERAL<b>30</b></div><div class="deck c">CONSTRUCTION<b>${v.deckCount}</b></div><div class="deck i">NUCLEAR INCIDENT<b>30</b></div></div>
    </div>
    <div class="pawns">${pawns}</div></div>`;
}

// ---------------------------------------------------------------- top bar + players
function topHtml(v) {
  const low = v.trust < RULES.trustFloor;
  const left = RULES.maxMeetings - v.meetingsUsed;
  return `<header class="top">
    <div class="mark">ACT304</div>
    <div class="stat"><b>${esc(t('round', { r: v.round }))}</b><span>${esc(t('meetingsLeft', { n: left }))}</span></div>
    <div class="stat"><b>${esc(t('trust'))} ${v.trust}%</b><div class="trustbar ${low ? 'low' : ''}"><i style="width:${v.trust}%"></i><u></u></div></div>
    ${low ? `<div class="banner">${esc(t('floorWarn'))}</div>` : ''}
    <span class="spacer"></span>
    ${S.room ? `<span class="chip">${esc(t('roomCode'))} ${esc(S.room.code)}</span>` : ''}
    ${!S.online && S.tr && S.tr.kind === 'online' ? `<span class="chip" style="background:var(--red)">${esc(t('disconnected'))}</span>` : ''}
    <button class="chip" data-act="rules">${esc(t('rules'))}</button>
    <button class="chip" data-act="lang">${esc(t('lang'))}</button>
    <button class="chip" data-act="home">${esc(t('home'))}</button>
  </header>`;
}

function oppsHtml(v) {
  const curPid = v.turn && !v.winner ? v.players[v.turn.seat].id : null;
  return `<section class="opps" aria-label="Players">${v.players.map((p, k) => {
    if (p.id === v.me.id) return '';
    const member = S.room && S.room.members.find((m) => m.id === p.id);
    const badges = [
      p.bot ? `<span class="badge">${esc(t('bot'))}</span>` : '',
      member && !member.online ? `<span class="badge">${esc(t('offline'))}</span>` : '',
      p.out ? `<span class="badge red">${esc(t('outBadge'))} · ${esc(t('traitor'))}</span>` : '',
      !p.canVote && !p.out ? `<span class="badge blue">${esc(t('noVoteBadge'))}</span>` : '',
    ].join('');
    return `<div class="opp ${p.id === curPid ? 'cur' : ''}">
      <span class="dot" style="background:var(--p${k})"></span>
      <span class="nm">${esc(p.name)}${badges}</span>
      <span class="meta">${esc(t('cards', { n: p.handCount }))}</span>
      <div class="slots">${CATS.map((c) => slotHtml(v, p, c)).join('')}</div>
    </div>`;
  }).join('')}</section>`;
}

// ---------------------------------------------------------------- action panel
const timerHtml = (deadline) => (deadline ? ` <span class="timer" data-deadline="${deadline}"></span>` : '');

function questionHtml(v, mine) {
  const q = v.turn.question;
  const data = QUESTIONS[q.deck][q.idx];
  const answered = v.turn.step === 'qresult';
  const opts = data.options.map((o, i) => {
    let cls = '';
    if (answered && i === q.answer) cls = 'right';
    else if (answered && i === q.picked) cls = 'wrongpick';
    return `<button class="opt ${cls}" data-act="answer" data-i="${i}" ${mine && !answered ? '' : 'disabled'}><b>${'ABCD'[i]}</b><span>${esc(o)}</span></button>`;
  }).join('');
  return `<div class="qcard ${q.deck}"><div class="hd"><span>${q.deck === 'general' ? 'NUCLEAR GENERAL' : 'NUCLEAR INCIDENT'}</span><span>No. ${q.idx + 1}</span></div>
    <div class="q">${esc(data.q)}</div><div class="opts">${opts}</div>
    ${answered ? `<div class="explain"><span class="verdict ${q.correct ? 'ok' : 'no'}">${esc(q.picked < 0 ? t('timeUp') : q.correct ? t('correct') : t('wrong'))}</span> · ${esc(data.explain)}</div>` : ''}</div>`;
}

function claimHtml(v) {
  if (v.me.out) return '';
  const others = v.players.filter((p) => p.id !== v.me.id && !p.out);
  const last = v.me.seen[v.me.seen.length - 1];
  const c = S.ui.claim || { target: last ? last.target : others[0]?.id, cat: last ? last.cat : 'S', good: last ? parseCard(last.card).good : true };
  S.ui.claim = c;
  return `<details class="notice"><summary><b>${esc(t('claim'))}</b></summary>
    <p style="margin:6px 0">${esc(t('claimHelp'))}</p>
    <div class="row">
      <select id="claimTarget" data-field="claim.target">${others.map((p) => `<option value="${esc(p.id)}" ${p.id === c.target ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <select id="claimCat" data-field="claim.cat">${CATS.map((k) => `<option value="${k}" ${k === c.cat ? 'selected' : ''}>${esc(catName(k))}</option>`).join('')}</select>
      <select id="claimGood" data-field="claim.good"><option value="1" ${c.good ? 'selected' : ''}>GOOD</option><option value="0" ${c.good ? '' : 'selected'}>BAD</option></select>
      <button class="btn small" data-act="claim">${esc(t('claimSay'))}</button>
    </div>
    ${v.me.seen.length ? `<p style="margin:8px 0 0;font-size:13px"><b>${esc(t('seenTitle'))}:</b> ${v.me.seen.slice(-6).map((x) => `${esc(pname(v, x.target))} · ${esc(catName(x.cat))}: ${cardLabel(x.card)}`).join(' · ')}</p>` : ''}
  </details>`;
}

function meetingHtml(v) {
  const m = v.meeting;
  const title = m.final ? t('finalVerdict') : t('meeting');
  const active = v.players.filter((p) => !p.out);
  const voters = active.filter((p) => p.canVote);
  const need = Math.floor(voters.length / 2) + 1;
  let body = '';
  if (m.phase === 'discuss') {
    const ready = m.ready.includes(v.me.id);
    body = `<p>${esc(t('discuss'))}</p><p><b>${esc(t('readyN', { n: m.ready.length, m: active.length }))}</b>${timerHtml(m.deadline)}</p>
      ${v.me.out ? '' : `<button class="btn red" data-act="ready" ${ready ? 'disabled' : ''}>${esc(t('ready'))}</button>`}`;
  } else if (m.phase === 'vote') {
    const can = v.me.canVote && !v.me.out;
    const done = m.myVote !== undefined;
    body = `<p>${esc(t('votePrompt', { need }))}${timerHtml(m.deadline)}</p>`;
    if (!can) body += `<p class="notice">${esc(t('cannotVote'))}</p>`;
    else if (done) body += `<p class="notice">${esc(t('voted'))}: ${m.myVote ? esc(pname(v, m.myVote)) : esc(t('abstain'))}</p>`;
    else body += `<div class="voters">${active.filter((p) => p.id !== v.me.id).map((p) => `<button class="btn alt on-paper" data-act="vote" data-pid="${esc(p.id)}"><span class="dot" style="display:inline-block;width:12px;height:12px;border-radius:50%;background:var(--p${seatOf(v, p.id)})"></span>${esc(p.name)}</button>`).join('')}<button class="btn alt on-paper" data-act="vote" data-pid="">${esc(t('abstain'))}</button></div>`;
    body += `<p>${esc(t('votesIn', { n: m.voted.length, m: voters.length }))}</p>`;
  } else {
    const r = m.result;
    const rows = Object.entries(r.counts).sort((a, b) => b[1] - a[1]).map(([pid, n]) => `<div><span>${esc(pname(v, pid))}</span><b>${n}</b></div>`).join('');
    body = `<div class="tally">${rows || '<div>—</div>'}</div>
      <p class="notice"><b>${r.target ? esc(t('resultOut', { name: pname(v, r.target) })) : esc(t('resultNone'))}</b><br>${r.target ? esc(t(r.traitor ? 'wasTraitor' : 'wasGood', { name: pname(v, r.target) })) : ''}</p>
      <button class="btn" data-act="continue">${esc(t('continue'))}</button>${timerHtml(m.deadline)}`;
  }
  return `<div class="banner">${esc(title)}</div>${m.by ? `<p>${esc(t('calledBy', { name: pname(v, m.by) }))}</p>` : ''}${body}`;
}

function actionHtml(v) {
  if (v.winner) return `<h3>${esc(t(v.winner.side === 'good' ? 'winGood' : v.winner.side === 'bad' ? 'winBad' : 'winNone'))}</h3><button class="btn" data-act="openEnd">${esc(t('reveal'))}</button>`;
  if (v.meeting) return meetingHtml(v);
  const tt = v.turn;
  const curP = v.players[tt.seat];
  const mine = curP.id === v.me.id;
  const who = esc(curP.name);
  const head = `<h3>${mine ? esc(t('yourTurn')) : esc(t('turnOf', { name: curP.name }))}${timerHtml(tt.deadline)}</h3>`;
  const anyOut = v.players.some((p) => p.out);
  const canCall = !v.me.out && v.meetingsUsed < RULES.maxMeetings && !anyOut;
  const meetBtn = canCall ? `<button class="btn red" data-act="callMeeting">${esc(t('callMeeting', { n: RULES.maxMeetings - v.meetingsUsed }))}</button>` : '';
  const inspection = tt.inspection && !tt.inspection.none
    ? `<p class="notice">${LOG[S.lang].inspect({ owner: tt.inspection.owner, cat: tt.inspection.cat, card: tt.inspection.card }, nameB(v), logX)}</p>` : '';
  switch (tt.step) {
    case 'roll':
      return `${head}<div class="row">${mine ? `<button class="btn" data-act="roll">${esc(t('roll'))}</button>` : `<p>${esc(t('waitingFor', { name: curP.name }))}</p>`}${meetBtn}</div>`;
    case 'question':
    case 'qresult':
      return `${head}${tt.step === 'question' && !mine ? `<p>${esc(t('answering', { name: curP.name }))}</p>` : ''}${questionHtml(v, mine)}
        ${tt.step === 'qresult' && mine ? `<button class="btn" data-act="continue">${esc(t('continue'))}</button>` : ''}`;
    case 'support': {
      const fact = `<div class="fact"><b>${esc(t('supportTitle'))}.</b> ${esc(FACTS[tt.support.fact])}</div>`;
      if (!mine) return `${head}${fact}`;
      return `${head}${fact}<p>${esc(t('supportPick'))}</p><div class="choices">${tt.support.cards.map((c) => `<div>${cardHtml(c, { act: 'zoom', cls: 'big' })}<button class="btn wide" data-act="keep" data-card="${c}">${esc(t('keep'))}</button></div>`).join('')}</div>`;
    }
    case 'main': {
      if (!mine) return `${head}${inspection}<p>${esc(t('waitingFor', { name: curP.name }))}</p>${claimHtml(v)}`;
      if (S.ui.mode === 'visit') return `${head}<p>${esc(t('visitHelp'))}</p><button class="btn alt on-paper" data-act="cancelMode">${esc(t('cancel'))}</button>`;
      if (S.ui.mode === 'trade') {
        const others = v.players.filter((p) => p.id !== v.me.id && !p.out && p.handCount > 0);
        const tr = S.ui.trade;
        if (!tr.to && others[0]) tr.to = others[0].id;
        return `${head}
          <label>${esc(t('tradeTo'))}<select id="tradeTo" data-field="trade.to">${others.map((p) => `<option value="${esc(p.id)}" ${p.id === tr.to ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
          <label>${esc(t('tradeGive'))}<select id="tradeGive" data-field="trade.give"><option value="">—</option>${v.me.hand.map((c) => `<option value="${c}" ${c === tr.give ? 'selected' : ''}>${esc(cardInfo(c).pn)} · ${esc(cardInfo(c).vn)}</option>`).join('')}</select></label>
          <label>${esc(t('tradeAsk'))}<select id="tradeAsk" data-field="trade.request"><option value="">${esc(t('tradeAny'))}</option>${PROJECTS.map((p) => `<option value="${p.task}${p.cat}" ${`${p.task}${p.cat}` === tr.request ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
          <div class="row"><button class="btn" data-act="offer" ${tr.give && tr.to ? '' : 'disabled'}>${esc(t('offer'))}</button><button class="btn alt on-paper" data-act="cancelMode">${esc(t('cancel'))}</button></div>`;
      }
      const used = tt.actionUsed;
      const canVisit = !used && v.players.some((p) => p.id !== v.me.id && !p.out && CATS.some((c) => p.built[c] && !p.built[c].revealed));
      const canTrade = !used && !tt.tradeTried && v.me.hand.length > 0;
      return `${head}${inspection}<p>${esc(t('mainHelp'))}</p>${used ? `<p class="notice">${esc(t('actionDone'))}</p>` : ''}
        <div class="row"><button class="btn alt on-paper" data-act="mode" data-mode="visit" ${canVisit ? '' : 'disabled'}>${esc(t('visit'))}</button>
        <button class="btn alt on-paper" data-act="mode" data-mode="trade" ${canTrade ? '' : 'disabled'}>${esc(t('trade'))}</button>
        <button class="btn" data-act="endTurn">${esc(t('endTurn'))}</button></div>${claimHtml(v)}`;
    }
    case 'trade': {
      const tr = tt.trade;
      if (tr.to === v.me.id) {
        return `${head}<p class="notice"><b>${esc(t('tradeIncoming', { name: curP.name }))}</b>${tr.request ? `<br>${esc(t('tradeAsks', { p: (projectOf(tr.request) || {}).name }))}` : ''}</p>
          <p>${esc(t('tradeChoose'))}</p>
          <div class="row"><button class="btn" data-act="tradeAccept" ${S.ui.back ? '' : 'disabled'}>${esc(t('accept'))}${S.ui.back ? ': ' + esc(cardInfo(S.ui.back).vn) : ''}</button><button class="btn alt on-paper" data-act="tradeDecline">${esc(t('decline'))}</button></div>`;
      }
      return `${head}<p>${mine ? esc(t('tradeWait', { name: pname(v, tr.to) })) : LOG[S.lang].tradeOffer({ from: curP.id, to: tr.to, request: tr.request }, nameB(v), logX)}</p>`;
    }
    case 'discard': {
      if (!mine) return `${head}<p>${esc(t('waitingFor', { name: curP.name }))}</p>`;
      const n = v.me.hand.length - RULES.handLimit;
      return `${head}<p>${esc(t('discardHelp', { n }))}</p><button class="btn" data-act="discard" ${S.ui.discard.length === n ? '' : 'disabled'}>${esc(t('discard'))} (${S.ui.discard.length}/${n})</button>`;
    }
  }
  return head + `<p>${who}</p>`;
}

// ---------------------------------------------------------------- dock: you
function dockHtml(v) {
  const me = v.me;
  const mineP = v.players.find((p) => p.id === me.id);
  const k = seatOf(v, me.id);
  const peek = S.ui.peek;
  const task = PROJECTS.filter((p) => p.task === me.task);
  const tt = v.turn;
  const myMain = tt && !v.meeting && !v.winner && tt.step === 'main' && v.players[tt.seat].id === me.id && !S.ui.mode;
  const mode = tt && tt.step === 'trade' && tt.trade.to === me.id ? 'back' : tt && tt.step === 'discard' && v.players[tt.seat].id === me.id ? 'discard' : 'sel';
  const sel = S.ui.sel;
  let selBar = '';
  if (sel && mode === 'sel' && me.hand.includes(sel)) {
    const i = cardInfo(sel);
    const mineProj = i.task === me.task;
    const slot = mineP.built[i.cat];
    const locked = me.locked.includes(sel);
    const can = myMain && mineProj && !locked && (!slot || slot.card !== sel);
    selBar = `<div class="row" style="margin-top:4px">${cardHtml(sel, { cls: 'big', act: 'zoom' })}
      <div style="display:flex;flex-direction:column;gap:8px">
        ${myMain ? `<button class="btn lime" data-act="implement" data-card="${sel}" ${can ? '' : 'disabled'}>${esc(slot ? t('replace') : t('implement'))}</button>` : ''}
        <span style="font-size:13px;color:var(--muted)">${!mineProj ? esc(t('notYours')) : locked ? esc(t('lockedHint')) : esc(i.purpose)}</span>
      </div></div>`;
  }
  const handCards = me.hand.map((c) => {
    const i = cardInfo(c);
    const isSel = mode === 'sel' ? sel === c : mode === 'back' ? S.ui.back === c : S.ui.discard.includes(c);
    const note = me.locked.includes(c) ? `<span class="lock">${esc(t('lockedHint').split(':')[0].split('：')[0])}</span>` : i.task === me.task ? `<span class="mine">★ ${esc(t('task', { n: me.task }))}</span>` : '';
    return cardHtml(c, { cls: `${isSel ? 'sel' : ''} ${i.task === me.task || mode !== 'sel' ? '' : 'dim'}`, act: mode === 'sel' ? 'sel' : mode, note });
  }).join('');
  return `<section class="dock"><div class="you">
    <button class="idcard" data-act="peek" aria-pressed="${peek}">
      <div class="bk">${esc(t('identity').toUpperCase())}</div>
      <div class="bd">${peek ? `<span class="stamp ${me.identity}">${me.identity === 'bad' ? 'BAD' : 'GOOD'}</span><br>${me.identity === 'bad' ? esc(t('traitor')) : ''}` : `<span style="color:var(--ink2)">${esc(t('tapToPeek'))}</span>`}</div>
    </button>
    <button class="taskcard" data-act="peek">
      <div class="bk">TASK${peek ? ' ' + me.task : ''}</div>
      <div class="bd">${peek ? `<ol>${task.map((p) => `<li style="border-color:var(--c${p.cat})">${esc(p.name)}</li>`).join('')}</ol>` : `<span style="color:var(--ink2)">${esc(t('tapToPeek'))}</span>`}</div>
    </button>
    <div class="mysite">
      <h4><span class="dot" style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--p${k})"></span> ${esc(mineP.name)} · ${esc(t('yourSite'))}${mineP.complete ? ` <span class="badge lime">${esc(t('complete'))}</span>` : ''}</h4>
      <div class="siteslots">${CATS.map((c) => slotHtml(v, mineP, c, { mine: true })).join('')}</div>
    </div>
  </div>
  <div class="hand"><h4>${esc(t('yourHand', { n: me.hand.length }))}</h4><div class="cards">${handCards}</div>${selBar}</div></section>`;
}

// ---------------------------------------------------------------- feed: log + chat
const logX = { tile: (k) => esc(t('tile_' + k)), cat: (c) => esc(catName(c)), card: cardLabel, project: projLabel };
function logLines(v) {
  const L = LOG[S.lang];
  const n = nameB(v);
  return v.log.filter((e) => L[e.k] && e.k !== 'draw').map((e) => {
    const cls = e.k === 'turn' ? 'turn' : e.to ? 'priv' : ['meeting', 'voteResult', 'gameOver', 'inspect', 'finalVerdict', 'claim'].includes(e.k) ? 'big' : '';
    return `<div class="ln ${cls}">${L[e.k](e.p, n, logX)}</div>`;
  }).join('');
}
function feedHtml(v) {
  const online = S.tr && S.tr.kind === 'online';
  const tab = online ? S.ui.tab : 'log';
  const chat = S.chat.map((m) => `<div class="ln"><b style="color:var(--p${Math.max(0, seatOf(v, m.from))})">${esc(m.name)}:</b> ${esc(m.text)}</div>`).join('');
  return `<section class="feed">
    <div class="tabs"><button class="${tab === 'log' ? 'on' : ''}" data-act="tab" data-tab="log">${esc(t('log'))}</button>${online ? `<button class="${tab === 'chat' ? 'on' : ''}" data-act="tab" data-tab="chat">${esc(t('chat'))}${S.unread && tab !== 'chat' ? `<span class="n">${S.unread}</span>` : ''}</button>` : ''}</div>
    <div class="lines" id="lines">${tab === 'log' ? logLines(v) : chat}</div>
    ${tab === 'chat' ? `<form class="chatform" data-form="chat"><input id="chatInput" maxlength="200" autocomplete="off" placeholder="${esc(t('chatPh'))}"><button class="btn small">${esc(t('send'))}</button></form>` : ''}
  </section>`;
}

// ---------------------------------------------------------------- modals
function rulesModal() {
  return `<div class="modal" data-act="closeModal"><div class="sheet" data-stop="1"><h2>${esc(t('rules'))}</h2><dl>${RULES_TEXT[S.lang].map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join('')}</dl>
    <p style="margin-top:16px"><button class="btn" data-act="closeModal">OK</button></p></div></div>`;
}
function zoomModal(id) {
  const i = cardInfo(id);
  return `<div class="modal" data-act="closeModal"><div class="sheet" data-stop="1" style="width:min(400px,100%)">${cardHtml(id, { cls: 'big', act: 'closeModal' })}<p style="font-size:13px;color:var(--ink2)">${esc(i.purpose)}</p><button class="btn" data-act="closeModal">OK</button></div></div>`;
}
function endModal(v) {
  const w = v.winner;
  const head = w.side === 'good' ? 'winGood' : w.side === 'bad' ? 'winBad' : 'winNone';
  const rows = v.players.map((p, k) => `<tr><td><span class="dot" style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--p${k})"></span> ${esc(p.name)}</td>
    <td><span class="stamp ${p.identity}" style="font-size:12px">${p.identity === 'bad' ? 'BAD' : 'GOOD'}</span></td><td>${p.task ? `Task ${p.task}` : ''}</td>
    <td>${CATS.map((c) => (p.built[c] && p.built[c].card ? cardLabel(p.built[c].card) : '—')).join('<br>')}</td></tr>`).join('');
  const online = S.tr && S.tr.kind === 'online';
  const isHost = online && S.room && S.room.host === S.room.you;
  return `<div class="modal"><div class="sheet"><p class="endhero ${w.side}">${esc(t(head))}</p><p>${esc(t('reason_' + w.reason))}</p>
    <h2 style="font-size:18px;margin-top:14px">${esc(t('reveal'))}</h2>
    <div class="scroll"><table class="revealtbl"><thead><tr><th></th><th>${esc(t('identity'))}</th><th>Task</th><th>${esc(t('siteCol'))}</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="row">${online ? (isHost ? `<button class="btn" data-act="rematch">${esc(t('rematch'))}</button>` : '') : `<button class="btn" data-act="playAgain">${esc(t('playAgain'))}</button>`}
    <button class="btn alt on-paper" data-act="closeEnd">OK</button><button class="btn alt on-paper" data-act="home">${esc(t('home'))}</button></div></div></div>`;
}

// ---------------------------------------------------------------- screens
function homeHtml() {
  const saved = hasSavedGame();
  return `<main class="home">
    <div class="art">${previewBoard()}</div>
    <div>
      <div class="toplinks"><button class="chip" data-act="rules">${esc(t('rules'))}</button><button class="chip" data-act="lang">${esc(t('lang'))}</button></div>
      <h1 class="mark">ACT 304</h1>
      <p class="tag">${esc(t('tagline'))}</p>
      <div class="panel">
        <label class="field">${esc(t('yourName'))}<input id="nameInput" maxlength="20" value="${esc(S.name)}" autocomplete="nickname"></label>
        ${OFFLINE ? '' : `<h2>${esc(t('playOnline'))}</h2><p class="hint">${esc(t('onlineHint'))}</p>
        <div class="row" style="margin-bottom:10px"><button class="btn" data-act="create">${esc(t('createRoom'))}</button></div>
        <form class="joinrow" data-form="join"><input id="codeInput" maxlength="5" placeholder="${esc(t('roomCode'))}" value="${esc(S.joinCode)}" aria-label="${esc(t('roomCode'))}"><button class="btn alt on-paper">${esc(t('joinRoom'))}</button></form>
      </div>
      <div class="panel">`}
        <h2>${esc(t('playAI'))}</h2><p class="hint">${esc(t('aiHint'))}</p>
        <label class="field">${esc(t('difficulty'))}<select id="levelSel">${['easy', 'normal', 'hard'].map((l) => `<option value="${l}" ${S.level === l ? 'selected' : ''}>${esc(t(l))}</option>`).join('')}</select></label>
        <div class="row"><button class="btn lime" data-act="local">${esc(t('start'))}</button>${saved ? `<button class="btn alt on-paper" data-act="resume">${esc(t('resume'))}</button>` : ''}</div>
      </div>
    </div>
    <p class="foot">Universiti Malaya Group · Nuclear Youth Competition 2026</p>
  </main>`;
}

// A still board for the home screen: the posed opening moment of a game.
function previewBoard() {
  const fake = {
    round: 3, trust: 74, deckCount: 14, winner: null, meeting: null,
    turn: { seat: 1, roll: 4, step: 'main' },
    players: [{ id: 'a', name: 'A', pos: 7 }, { id: 'b', name: 'B', pos: 11 }, { id: 'c', name: 'C', pos: 26 }, { id: 'd', name: 'D', pos: 38 }],
  };
  S.lastRoll = 'preview';
  return boardHtml(fake);
}

function lobbyHtml() {
  const r = S.room;
  const isHost = r.host === r.you;
  const link = `${location.origin}${location.pathname}?room=${r.code}`;
  const seats = [0, 1, 2, 3].map((i) => {
    const m = r.members[i];
    if (!m) return `<li class="empty">${esc(t('seat'))} ${i + 1}</li>`;
    return `<li><span class="dot" style="display:inline-block;width:14px;height:14px;border-radius:50%;background:var(--p${i})"></span>
      <span class="who">${esc(m.name)}${m.id === r.host ? `<span class="tag2">${esc(t('host'))}</span>` : ''}${m.id === r.you ? `<span class="tag2">${esc(t('you'))}</span>` : ''}${m.bot ? `<span class="tag2">${esc(t('bot'))} · ${esc(t(m.level || 'normal'))}</span>` : ''}${!m.online ? `<span class="tag2">${esc(t('offline'))}</span>` : ''}</span>
      ${isHost && m.id !== r.you ? `<button class="btn small alt on-paper" data-act="remove" data-pid="${esc(m.id)}">${esc(t('remove'))}</button>` : ''}</li>`;
  }).join('');
  return `<main class="lobby"><div class="toplinks"><button class="chip" data-act="rules">${esc(t('rules'))}</button><button class="chip" data-act="lang">${esc(t('lang'))}</button></div>
    <div class="panel">
      <p class="hint">${esc(t('roomCode'))}</p><div class="code">${esc(r.code)}</div>
      <div class="row" style="margin-top:10px"><button class="btn small alt on-paper" data-act="copy" data-link="${esc(link)}">${esc(t('shareLink'))}</button></div>
      <h2 style="margin-top:18px">${esc(t('waitingPlayers', { n: r.members.length }))}</h2>
      <ul class="seats">${seats}</ul>
      ${isHost ? `<div class="row"><select id="botLevel" aria-label="${esc(t('difficulty'))}">${['easy', 'normal', 'hard'].map((l) => `<option value="${l}" ${S.level === l ? 'selected' : ''}>${esc(t(l))}</option>`).join('')}</select>
        <button class="btn small alt on-paper" data-act="addBot" ${r.members.length >= 4 ? 'disabled' : ''}>${esc(t('addBot'))}</button></div>
        <p class="hint" style="margin-top:12px">${r.members.length < 4 ? esc(t('needFour')) : ''}</p>
        <button class="btn wide" data-act="start" ${r.members.length === 4 ? '' : 'disabled'}>${esc(t('start'))}</button>`
      : `<p class="hint">${esc(t('onlyHost'))}</p>`}
      <p style="margin-top:12px"><button class="btn small alt on-paper" data-act="leave">${esc(t('leave'))}</button></p>
    </div></main>`;
}

function gameHtml(v) {
  return `<div class="game">${topHtml(v)}
    <section class="boardwrap">${boardHtml(v)}</section>
    <aside class="side">${oppsHtml(v)}<section class="action" aria-live="polite">${actionHtml(v)}</section>${feedHtml(v)}</aside>
    ${dockHtml(v)}</div>
    ${v.winner && S.ui.endOpen ? endModal(v) : ''}`;
}

// ---------------------------------------------------------------- render
function render() {
  document.documentElement.lang = S.lang === 'zh' ? 'zh-CN' : 'en';
  // keep focus, typing and scroll across re-renders
  const ae = document.activeElement;
  const focus = ae && ae.id ? { id: ae.id, val: ae.value, s: ae.selectionStart, e: ae.selectionEnd } : null;
  const lines = document.getElementById('lines');
  const atBottom = !lines || lines.scrollTop + lines.clientHeight >= lines.scrollHeight - 30;
  const winY = window.scrollY;
  let html = '';
  if (S.screen === 'home') html = homeHtml();
  else if (S.screen === 'lobby' && S.room) html = lobbyHtml();
  else if (S.screen === 'game' && S.view) html = gameHtml(S.view);
  else html = `<p class="boot">…</p>`;
  if (S.ui.rules) html += rulesModal();
  else if (S.ui.zoom) html += zoomModal(S.ui.zoom);
  $app.innerHTML = html;
  if (focus) {
    const el = document.getElementById(focus.id);
    if (el) {
      if (el.tagName === 'INPUT') el.value = focus.val;
      el.focus({ preventScroll: true });
      try { if (focus.s != null) el.setSelectionRange(focus.s, focus.e); } catch { /* selects */ }
    }
  }
  const nl = document.getElementById('lines');
  if (nl && atBottom) nl.scrollTop = nl.scrollHeight;
  window.scrollTo(0, winY);
  updateTimers();
}

function updateTimers() {
  const now = Date.now() + S.offset;
  for (const el of document.querySelectorAll('[data-deadline]')) {
    const s = Math.max(0, Math.ceil((Number(el.dataset.deadline) - now) / 1000));
    el.textContent = `${s}s`;
  }
}
setInterval(updateTimers, 250);

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
const errMsg = (e) => (STR[S.lang]['err_' + e] ? t('err_' + e) : t('err_generic'));

// ---------------------------------------------------------------- state from transports
function onView(v) {
  if (S.view && v.seq < S.view.seq && v.round === S.view.round) return;
  if (typeof v.now === 'number') S.offset = v.now - Date.now();
  const key = v.turn ? `${v.round}-${v.turn.seat}` : '';
  if (key !== S.turnKey) { // new turn: clear per-turn UI
    S.turnKey = key;
    const keep = { tab: S.ui.tab, peek: S.ui.peek, rules: S.ui.rules, zoom: S.ui.zoom, endOpen: S.ui.endOpen };
    S.ui = { ...freshUi(), ...keep };
  }
  if (v.turn && v.turn.step !== 'main' && S.ui.mode) S.ui.mode = null;
  if (!(v.turn && v.turn.step === 'trade')) S.ui.back = null;
  if (!(v.turn && v.turn.step === 'discard')) S.ui.discard = [];
  if (S.ui.sel && !v.me.hand.includes(S.ui.sel)) S.ui.sel = null;
  if (v.meeting && S.tr && S.tr.kind === 'online' && (!S.view || !S.view.meeting)) { S.ui.tab = 'chat'; S.unread = 0; }
  if (!v.meeting && S.view && S.view.meeting && S.ui.tab === 'chat') S.ui.tab = 'log';
  if (v.winner && (!S.view || !S.view.winner)) S.ui.endOpen = true;
  const myMove = v.waitingOn.includes(v.me.id);
  document.title = myMove && !v.winner ? `● ${t('yourTurn')} — ACT 304` : 'ACT 304';
  if (myMove && !S.myTurnSeen && navigator.vibrate) navigator.vibrate(60);
  S.myTurnSeen = myMove;
  S.view = v;
  if (S.screen !== 'game') S.screen = 'game';
  render();
}

async function goOnline(kind, code) {
  const name = readName();
  if (!name) { toast(t('yourName')); document.getElementById('nameInput')?.focus(); return; }
  if (!S.tr || S.tr.kind !== 'online') {
    try {
      const { connectOnline } = await import('./net.js');
      S.tr = await connectOnline({
        token: S.token,
        onRoom: (r) => {
          S.room = r;
          if (!r.started) { S.view = null; S.turnKey = null; S.screen = 'lobby'; }
          render();
        },
        onView,
        onChat: (m) => { S.chat.push(m); if (S.ui.tab !== 'chat') S.unread++; if (S.screen === 'game') render(); },
        onChatHistory: (h) => { S.chat = Array.isArray(h) ? h : []; },
        onKicked: (pid) => { if (S.room && pid === S.room.you) { toast('—'); goHome(); } },
        onStatus: (ok) => { S.online = ok; if (S.screen === 'game') render(); },
      });
    } catch {
      toast(t('err_noRoom'));
      return;
    }
  }
  const r = kind === 'create' ? await S.tr.create(name) : await S.tr.join(code, name);
  if (!r.ok) return toast(errMsg(r.error));
  history.replaceState(null, '', `?room=${r.code}`);
}

function readName() {
  const el = document.getElementById('nameInput');
  if (el) S.name = el.value.trim().slice(0, 20);
  LS.set('act304.name', S.name);
  return S.name;
}

function goLocal(resume) {
  const name = readName() || (S.lang === 'zh' ? '你' : 'You');
  const lv = document.getElementById('levelSel');
  if (lv) { S.level = lv.value; LS.set('act304.level', S.level); }
  if (S.tr) S.tr.close();
  S.room = null; S.chat = []; S.view = null; S.turnKey = null;
  S.tr = startLocal({ name, level: S.level, resume, onView });
  S.screen = 'game';
  render();
}

function goHome() {
  if (S.tr) { if (S.tr.kind === 'online') S.tr.leave(); S.tr.close(); }
  S.tr = null; S.room = null; S.view = null; S.chat = []; S.screen = 'home'; S.ui = freshUi();
  history.replaceState(null, '', location.pathname);
  render();
}

async function send(action) {
  if (!S.tr) return;
  const r = await S.tr.act(action);
  if (r && !r.ok) toast(errMsg(r.error));
  return r;
}

// ---------------------------------------------------------------- events
const H = {
  lang() { S.lang = S.lang === 'zh' ? 'en' : 'zh'; LS.set('act304.lang', S.lang); if (S.screen === 'home') readName(); render(); },
  rules() { S.ui.rules = true; render(); },
  closeModal() { S.ui.rules = false; S.ui.zoom = null; render(); },
  home() {
    if (S.screen === 'game' && S.view && !S.view.winner && !(S.leaveAsk > Date.now())) {
      S.leaveAsk = Date.now() + 3000;
      return toast(S.lang === 'zh' ? '再点一次「主页」离开（单机对局已自动保存）' : 'Tap Home again to leave (games vs computer are saved)');
    }
    goHome();
  },
  create() { goOnline('create'); },
  local() { goLocal(false); },
  resume() { goLocal(true); },
  playAgain() { S.tr && S.tr.clearSave && S.tr.clearSave(); goLocal(false); },
  async copy(d) {
    try { await navigator.clipboard.writeText(d.link); toast(t('copied')); } catch { toast(d.link); }
  },
  addBot() { const l = document.getElementById('botLevel'); S.tr.addBot(l ? l.value : 'normal').then((r) => r.ok || toast(errMsg(r.error))); },
  remove(d) { S.tr.remove(d.pid); },
  start() { S.tr.start().then((r) => r.ok || toast(errMsg(r.error))); },
  leave() { goHome(); },
  rematch() { S.tr.rematch(); },
  openEnd() { S.ui.endOpen = true; render(); },
  closeEnd() { S.ui.endOpen = false; render(); },
  tab(d) { S.ui.tab = d.tab; if (d.tab === 'chat') S.unread = 0; render(); },
  peek() { S.ui.peek = !S.ui.peek; render(); },
  zoom(d) { S.ui.zoom = d.card; render(); },
  sel(d) { S.ui.sel = S.ui.sel === d.card ? null : d.card; render(); },
  back(d) { S.ui.back = d.card; render(); },
  discard(d) {
    if (d.card) {
      const i = S.ui.discard.indexOf(d.card);
      if (i >= 0) S.ui.discard.splice(i, 1); else S.ui.discard.push(d.card);
      return render();
    }
    send({ type: 'discard', cards: S.ui.discard });
  },
  roll() { send({ type: 'roll' }); },
  callMeeting() { send({ type: 'callMeeting' }); },
  answer(d) { send({ type: 'answer', choice: Number(d.i) }); },
  continue() { send({ type: 'continue' }); },
  keep(d) { send({ type: 'keep', card: d.card }); },
  implement(d) { send({ type: 'implement', card: d.card }).then((r) => { if (r && r.ok) S.ui.sel = null; }); },
  mode(d) { S.ui.mode = d.mode; S.ui.sel = null; render(); },
  cancelMode() { S.ui.mode = null; render(); },
  visitSlot(d) { S.ui.mode = null; send({ type: 'visit', target: d.pid, cat: d.cat }); },
  offer() { const tr = S.ui.trade; S.ui.mode = null; send({ type: 'trade', to: tr.to, give: tr.give, request: tr.request || null }); },
  tradeAccept() { send({ type: 'tradeRespond', accept: true, give: S.ui.back }); },
  tradeDecline() { send({ type: 'tradeRespond', accept: false }); },
  endTurn() { send({ type: 'endTurn' }); },
  ready() { send({ type: 'ready' }); },
  vote(d) { send({ type: 'vote', target: d.pid || null }); },
  claim() { const c = S.ui.claim; send({ type: 'claim', target: c.target, cat: c.cat, good: !!c.good }); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  if (el.dataset.act === 'closeModal' && e.target.closest('[data-stop]') && el.classList.contains('modal')) return;
  const fn = H[el.dataset.act];
  if (!fn || el.disabled) return;
  e.preventDefault();
  fn({ ...el.dataset });
});
document.addEventListener('change', (e) => {
  const f = e.target.dataset && e.target.dataset.field;
  if (!f) return;
  const [grp, key] = f.split('.');
  let val = e.target.value;
  if (f === 'claim.good') val = val === '1';
  S.ui[grp] = { ...(S.ui[grp] || {}), [key]: val };
  render();
});
document.addEventListener('submit', (e) => {
  const f = e.target.dataset.form;
  if (!f) return;
  e.preventDefault();
  if (f === 'join') {
    const code = (document.getElementById('codeInput').value || '').toUpperCase().trim();
    if (code) goOnline('join', code);
  } else if (f === 'chat') {
    const inp = document.getElementById('chatInput');
    const text = inp.value.trim();
    if (text && S.tr) { S.tr.chat(text); inp.value = ''; }
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (S.ui.rules || S.ui.zoom)) H.closeModal(); });

render();
}
