'use strict';
/* CountryWars — клиент. Все исходы игр приходят с сервера. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MIN_BET = 10;
const MAX_BET = 500000;

/* ------------------------- векторные иконки и монеты ---------------------- */
function icon(name, cls) {
  return `<svg class="ic ${cls || ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

const SYM_SVG = {
  CH: '<circle cx="9" cy="16" r="3.4"/><circle cx="16" cy="16" r="3.4"/>' +
      '<path d="M9.5 12.6C9.5 8.4 12 5.4 15.5 4.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  LM: '<ellipse cx="12" cy="12" rx="6.4" ry="8.4" transform="rotate(-18 12 12)"/>' +
      '<path d="M12 3.6c2.6 3.4 3.4 9 0 16.8" fill="none" stroke="#0a1220" stroke-width="1.1" opacity=".3"/>',
  BL: '<path d="M12 3.2a4 4 0 00-2.2 7.3V14h4.4v-3.5A4 4 0 0012 3.2z"/><path d="M6.8 14h10.4l-1.6 4.4H8.4z"/>',
  ST: '<path d="M12 2.8l2.7 6.3 6.6.6-5 4.4 1.5 6.5L12 17l-5.8 3.6 1.5-6.5-5-4.4 6.6-.6z"/>',
  DM: '<path d="M12 2.5l7.2 9.5L12 21.5 4.8 12z"/>',
  SV: '<path d="M6 4.5h11l-6.4 15H7.4l5.4-12.2H6z"/>',
};

function symSvg(code) {
  return `<svg class="sym sym-${code}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${SYM_SVG[code] || ''}</svg>`;
}

const SVG_BOMB = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.4" cy="14" r="6.2" fill="currentColor"/>' +
  '<path d="M15.2 8.9l1.7-1.7M18.6 4.6c1.3.7 2 1.9 2 3.3M19.8 5.6l2-1" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const SVG_DIAMOND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l7.2 9.5L12 21.5 4.8 12z" fill="currentColor"/></svg>';

function plural(n) {
  const a = Math.abs(Math.floor(n)) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return 'монет';
  if (b === 1) return 'монета';
  if (b >= 2 && b <= 4) return 'монеты';
  return 'монет';
}

function coins(n) { return fmt(n) + ' ' + plural(n); }

const store = {
  token: localStorage.getItem('cw_token') || '',
  user: null,
  ws: null,
  game: 'crash',
  crash: { phase: 'betting', mult: 1, history: [], bets: [] },
  rooms: [],
  online: 0,
  lbType: 'balance',
  lastFeedId: '',
};

/* --------------------------------- API ----------------------------------- */
async function api(path, body) {
  const res = await fetch('/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: Object.assign({ 'Content-Type': 'application/json' }, store.token ? { Authorization: 'Bearer ' + store.token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Ошибка запроса');
  return data;
}

function toast(text, kind) {
  const box = $('#toasts');
  const d = document.createElement('div');
  d.className = 'card';
  d.style.cssText = 'padding:10px 16px;font-weight:700;font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.5);' +
    (kind === 'err' ? 'border-color:#5d1c30;color:#ffb3c2' : kind === 'win' ? 'border-color:#2d5c3f;color:#9fe0b6' : '');
  d.textContent = text;
  box.appendChild(d);
  setTimeout(() => { d.style.opacity = '0'; d.style.transition = '.4s'; setTimeout(() => d.remove(), 400); }, 2600);
}

/* --------------------------------- вход ---------------------------------- */
let authMode = 'login';

function bindAuth() {
  $$('#auth .tabs button').forEach((b) => b.addEventListener('click', () => {
    authMode = b.dataset.mode;
    $$('#auth .tabs button').forEach((x) => x.classList.toggle('on', x === b));
    $('#authGo').textContent = authMode === 'login' ? 'Войти' : 'Создать аккаунт';
    $('#authErr').textContent = '';
  }));

  const go = async () => {
    const nick = $('#nick').value.trim();
    const pass = $('#pass').value;
    $('#authErr').textContent = '';
    try {
      const data = await api('/' + authMode, { nick, pass });
      store.token = data.token;
      localStorage.setItem('cw_token', data.token);
      store.user = data.user;
      showApp();
    } catch (e) { $('#authErr').textContent = e.message; }
  };
  $('#authGo').addEventListener('click', go);
  $('#pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

function showAuth() {
  $('#auth').classList.remove('hide');
  $('#app').classList.add('hide');
}

function logout() {
  localStorage.removeItem('cw_token');
  store.token = '';
  store.user = null;
  if (store.ws) { store.ws.close(); store.ws = null; }
  showAuth();
}

/* ------------------------------- приложение ------------------------------- */
function setBal(coins) {
  const prev = store.user ? store.user.coins : 0;
  if (store.user) store.user.coins = coins;
  const el = $('#bal span');
  if (el) el.textContent = fmt(coins);
  const chip = $('#bal');
  if (chip && coins > prev) {
    chip.classList.remove('up');
    void chip.offsetWidth;
    chip.classList.add('up');
  }
}

function updateUser(data) {
  if (data.user) {
    store.user = data.user;
    setBal(data.user.coins);
    $('#who').textContent = data.user.nick;
  }
}

function showApp() {
  $('#auth').classList.add('hide');
  $('#app').classList.remove('hide');
  $('#who').textContent = store.user.nick;
  setBal(store.user.coins);
  $('#logout').onclick = logout;
  $('#bonusBtn').onclick = claimBonus;
  $$('#nav button[data-g]').forEach((b) => b.addEventListener('click', () => open(b.dataset.g)));
  $('#navMore').addEventListener('click', () => $('#nav').classList.toggle('open'));
  $('#navClose').addEventListener('click', () => $('#nav').classList.remove('open'));
  $$('#lbTabs button').forEach((b) => b.addEventListener('click', () => {
    store.lbType = b.dataset.t;
    $$('#lbTabs button').forEach((x) => x.classList.toggle('on', x === b));
    loadLB();
  }));
  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = $('#chatInput');
    const text = inp.value.trim();
    if (!text || !store.ws || store.ws.readyState !== 1) return;
    store.ws.send(JSON.stringify({ t: 'chat', text }));
    inp.value = '';
  });
  connectWS();
  open('crash');
  loadLB();
  loadFeed();
}

async function claimBonus() {
  try {
    const d = await api('/bonus', {});
    setBal(d.coins);
    toast('Бонус +' + coins(d.added), 'win');
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------------------------------- WS ----------------------------------- */
function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(store.token)}`);
  store.ws = ws;

  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    switch (m.t) {
      case 'hello':
        store.online = m.online;
        store.crash = m.crash || store.crash;
        store.rooms = m.rooms || [];
        $('#online').textContent = m.online;
        (m.chat || []).forEach((msg) => addChat(msg, true));
        renderRooms();
        if (store.game === 'crash') paintCrashStatic();
        break;
      case 'presence':
        store.online = m.online;
        $('#online').textContent = m.online;
        break;
      case 'chat': addChat(m.msg); break;
      case 'balance': setBal(m.coins); break;
      case 'toast': toast(m.message, 'err'); break;
      case 'crash_state':
        store.crash = Object.assign({}, store.crash, m);
        paintCrashStatic();
        break;
      case 'crash_tick':
        store.crash.mult = m.mult;
        paintCrashTick(m.mult);
        break;
      case 'crash_bust':
        store.crash.phase = 'busted';
        store.crash.history = m.history || [];
        paintCrashBust(m.crashAt);
        break;
      case 'crash_bets':
        store.crash.bets = m.bets || [];
        paintCrashBets();
        break;
      case 'crash_cashed':
        toast(`Забрал на ${m.mult.toFixed(2)}x — +${coins(m.payout)}`, 'win');
        break;
      case 'pvp_list':
        store.rooms = m.rooms || [];
        renderRooms();
        break;
      case 'pvp_result':
        if (store.user && m.winner.nick === store.user.nick) {
          setBal((store.user.coins || 0) + 0);
          api('/me').then((d) => updateUser(d)).catch(() => {});
          toast(`Победа в дуэли! +${coins(m.pot)}`, 'win');
        } else {
          api('/me').then((d) => updateUser(d)).catch(() => {});
          toast(`${m.winner.nick} забрал ${coins(m.pot)}`, 'err');
        }
        break;
      default: break;
    }
  };
  ws.onclose = () => { if (store.token) setTimeout(connectWS, 2500); };
}

/* ------------------------------ боковые блоки ----------------------------- */
function addChat(msg, silent) {
  const box = $('#chat');
  if (!box) return;
  if (silent && msg.id && $(`[data-cid="${msg.id}"]`)) return;
  const d = document.createElement('div');
  d.className = 'm' + (msg.kind === 'system' ? ' sys' : msg.kind === 'win' ? ' win' : '');
  d.dataset.cid = msg.id || '';
  d.innerHTML = msg.kind === 'user'
    ? `<b>${esc(msg.nick)}:</b> ${esc(msg.text)}`
    : esc(msg.text);
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
  while (box.children.length > 70) box.firstChild.remove();
}

async function loadLB() {
  try {
    const d = await api('/leaderboard?type=' + store.lbType);
    const rows = d.rows.map((r) => `<tr class="${store.user && r.nick === store.user.nick ? 'me' : ''}">
        <td>${r.rank}</td><td>${esc(r.nick)}</td><td class="num">${fmt(r.value)}</td></tr>`).join('');
    $('#lb').innerHTML = `<table><thead><tr><th>#</th><th>Игрок</th><th style="text-align:right">Монеты</th></tr></thead><tbody>${rows || '<tr><td colspan="3" style="color:#8fa3bf">Пока пусто</td></tr>'}</tbody></table>`;
  } catch (e) { /* игнор */ }
}

async function loadFeed() {
  try {
    const d = await api('/feed');
    renderFeed(d.feed || []);
  } catch (e) { /* игнор */ }
}

function renderFeed(feed) {
  const box = $('#feed');
  if (!box) return;
  box.innerHTML = feed.map((f) => `<div class="f"><span>${esc(f.nick)} · ${esc(f.game)}</span><b>+${fmt(f.payout)}</b></div>`).join('')
    || '<div style="color:#8fa3bf">Крупных выигрышей ещё не было</div>';
}

/* -------------------------------- роутер --------------------------------- */
const RENDERERS = {};

function open(game) {
  store.game = game;
  $('#nav').classList.remove('open');
  $$('#nav button[data-g]').forEach((b) => b.classList.toggle('on', b.dataset.g === game));
  const stage = $('#stage');
  stage.innerHTML = '';
  const fn = RENDERERS[game];
  if (fn) fn(stage);
  else stage.innerHTML = '<div class="ghead"><h2>Скоро</h2></div>';
}

/* ---------------------------- общие компоненты ---------------------------- */
function moneyInput(id, value = 100) {
  return `<div class="betbox">
    <label>Ставка</label>
    <div class="row">
      <input id="${id}" type="number" min="${MIN_BET}" step="10" value="${value}">
      <div class="quick">
        <button data-mult="0.5" type="button">½</button>
        <button data-mult="2" type="button">×2</button>
        <button data-max="1" type="button">max</button>
      </div>
    </div>
  </div>`;
}

function bindQuick(root) {
  $$('[data-mult]', root).forEach((b) => b.addEventListener('click', () => {
    const inp = $('input[type=number]', b.closest('.betbox'));
    if (!inp) return;
    inp.value = Math.max(MIN_BET, Math.floor(Number(inp.value || 0) * Number(b.dataset.mult)));
  }));
  $$('[data-max]', root).forEach((b) => b.addEventListener('click', () => {
    const inp = $('input[type=number]', b.closest('.betbox'));
    if (!inp || !store.user) return;
    inp.value = Math.max(MIN_BET, Math.min(MAX_BET, store.user.coins));
  }));
}

function getBet(root, id) {
  const inp = $('#' + id, root);
  let v = Math.floor(Number(inp && inp.value || 0));
  if (!Number.isFinite(v) || v < MIN_BET) v = MIN_BET;
  if (store.user) v = Math.min(v, Math.min(MAX_BET, store.user.coins));
  if (inp) inp.value = v;
  return v;
}

function showResult(root, text, cls) {
  const el = $('.result', root);
  if (!el) return;
  el.className = 'result ' + (cls || '');
  el.textContent = text;
}

const SUIT_SVG = {
  '♠': '<path d="M12 2c3.2 4 7 5.6 7 9a4 4 0 01-6.4 3.2c.3 2 1.3 3.6 2.8 4.8H8.6c1.5-1.2 2.5-2.8 2.8-4.8A4 4 0 015 11c0-3.4 3.8-5 7-9z"/>',
  '♥': '<path d="M12 21.2S3.6 15.8 3.6 10.6A4.9 4.9 0 0112 7a4.9 4.9 0 018.4 3.6c0 5.2-8.4 10.6-8.4 10.6z"/>',
  '♦': '<path d="M12 2.2l7.2 9.8L12 21.8 4.8 12z"/>',
  '♣': '<path d="M12 2a4 4 0 013.3 6.3A3.7 3.7 0 1119 14.2a3.7 3.7 0 01-5.1-.3c.3 2 1.2 3.6 2.7 4.7H7.4c1.5-1.1 2.4-2.7 2.7-4.7a3.7 3.7 0 01-5.1.3A3.7 3.7 0 018.7 8.3 4 4 0 0112 2z"/>',
};

function card(v, suit) {
  const red = suit === '♥' || suit === '♦';
  return `<div class="pcard ${red ? 'red' : ''}"><span class="rank">${v}</span>` +
    `<svg class="suit" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${SUIT_SVG[suit] || ''}</svg></div>`;
}

/* ================================= CRASH ================================= */
store.crashPts = [];

RENDERERS.crash = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('crash')}Crash</h2><span class="tag">онлайн · раунды идут постоянно</span></div>
    <div class="crash">
      <div class="graph"><canvas id="crashCanvas" width="900" height="300"></canvas></div>
      <div class="disp" id="crashMult">1.00x</div>
      <div id="crashMeta" style="text-align:center;color:#8fa3bf;font-size:12.5px"></div>
      <div class="players" id="crashPlayers"></div>
      <div class="barbar">
        ${moneyInput('cbet', 100)}
        <button class="btn primary" id="cBet">Поставить</button>
        <button class="btn" id="cCash" disabled>Забрать</button>
      </div>
      <div class="result" id="cRes"></div>
      <div id="crashHist" style="display:flex;gap:5px;flex-wrap:wrap"></div>
    </div>`;
  bindQuick(stage);

  $('#cBet', stage).addEventListener('click', () => {
    if (!store.ws || store.ws.readyState !== 1) return toast('Нет соединения с сервером', 'err');
    if (store.crash.phase !== 'betting') return toast('Ставки закрыты, ждём следующий раунд', 'err');
    const amount = getBet(stage, 'cbet');
    store.ws.send(JSON.stringify({ t: 'crash_bet', amount }));
    store.crashBet = amount;
    toast('Ставка ' + coins(amount) + ' принята');
    paintCrashStatic();
  });

  $('#cCash', stage).addEventListener('click', () => {
    if (!store.ws) return;
    store.ws.send(JSON.stringify({ t: 'crash_cashout' }));
    store.crashBet = null;
    $('#cCash', stage).disabled = true;
  });

  paintCrashStatic();
};

function crashCanvas() {
  const c = $('#crashCanvas');
  return c ? c.getContext('2d') : null;
}

function drawCrash(mult, crashed) {
  const c = $('#crashCanvas');
  if (!c) return;
  const rect = c.getBoundingClientRect ? c.getBoundingClientRect() : { width: 0, height: 0 };
  const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  const W = Math.max(320, Math.round((rect.width || 600) * dpr));
  const H = Math.max(120, Math.round((rect.height || 150) * dpr));
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  let ctx = null;
  try { ctx = c.getContext('2d'); } catch (e) { ctx = null; }
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = '#16233a'; ctx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    ctx.beginPath(); ctx.moveTo(0, (H / 5) * i); ctx.lineTo(W, (H / 5) * i); ctx.stroke();
  }
  const pts = store.crashPts;
  if (pts.length < 2) return;
  const maxLog = Math.max(0.35, Math.log(mult));
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = (i / (pts.length - 1)) * W * 0.96 + 4;
    const y = H - 8 - (Math.log(p) / maxLog) * (H - 20);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.lineWidth = 4;
  ctx.strokeStyle = crashed ? '#ff4d6d' : '#35d0ba';
  ctx.shadowColor = crashed ? 'rgba(255,77,109,.55)' : 'rgba(53,208,186,.5)';
  ctx.shadowBlur = 16;
  ctx.stroke();
  ctx.shadowBlur = 0;
}

function paintCrashStatic() {
  const cr = store.crash || {};
  const disp = $('#crashMult');
  if (!disp) return;
  const hist = $('#crashHist');
  if (hist) hist.innerHTML = (cr.history || []).map((h) =>
    `<span class="tag" style="color:${h.crashAt < 2 ? '#ff8fa3' : '#35d0ba'}">${Number(h.crashAt).toFixed(2)}x</span>`).join('');

  if (cr.phase === 'flying') {
    disp.className = 'disp won';
    $('#crashMeta').textContent = 'Раунд идёт — заберите до взрыва';
    $('#cBet').disabled = true;
    $('#cBet').textContent = 'Поставить';
    $('#cCash').disabled = !store.crashBet;
  } else if (cr.phase === 'busted') {
    disp.className = 'disp lost';
    disp.textContent = Number(cr.crashAt || 0).toFixed(2) + 'x';
    $('#crashMeta').textContent = 'Лопнуло! Следующий раунд через пару секунд';
    $('#cBet').disabled = true;
    $('#cBet').textContent = 'Поставить';
    $('#cCash').disabled = true;
  } else {
    disp.className = 'disp';
    disp.textContent = '1.00x';
    const left = cr.endsAt ? Math.max(0, Math.ceil((cr.endsAt - Date.now()) / 1000)) : 0;
    $('#crashMeta').textContent = `Ставки открыты — ${left} с`;
    $('#cBet').disabled = !!store.crashBet;
    $('#cBet').textContent = store.crashBet ? 'Ставка принята' : 'Поставить';
    $('#cCash').disabled = true;
    $('#cCash').textContent = 'Забрать';
  }
  paintCrashBets();
  drawCrash(1, false);
}

function paintCrashTick(mult) {
  const disp = $('#crashMult');
  if (!disp) return;
  disp.textContent = mult.toFixed(2) + 'x';
  disp.className = 'disp won';
  store.crashPts.push(mult);
  if (store.crashPts.length > 400) store.crashPts.shift();
  drawCrash(mult, false);
  const cash = $('#cCash');
  if (cash && store.crashBet) { cash.disabled = false; cash.textContent = 'Забрать ' + mult.toFixed(2) + 'x'; }
}

function paintCrashBust(at) {
  store.crashPts = [];
  store.crashBet = null;
  const disp = $('#crashMult');
  if (!disp) return;
  disp.textContent = at.toFixed(2) + 'x';
  disp.className = 'disp lost';
  const meta = $('#crashMeta');
  if (meta) meta.textContent = 'Лопнуло! Следующий раунд через пару секунд';
  const cash = $('#cCash');
  if (cash) { cash.disabled = true; cash.textContent = 'Забрать'; }
  const hist = $('#crashHist');
  if (hist) hist.innerHTML = (store.crash.history || []).map((h) =>
    `<span class="tag" style="color:${h.crashAt < 2 ? '#ff8fa3' : '#35d0ba'}">${Number(h.crashAt).toFixed(2)}x</span>`).join('');
  drawCrash(at, true);
}

function paintCrashBets() {
  const box = $('#crashPlayers');
  if (!box) return;
  const bets = store.crash.bets || [];
  if (store.user) {
    const mine = bets.find((b) => b.nick === store.user.nick);
    store.crashBet = mine && !mine.cashedAt ? mine.amount : null;
  }
  box.innerHTML = bets.length ? bets.map((b) => `<div class="pl"><span>${esc(b.nick)}</span>
      <span style="color:${b.cashedAt ? '#38d17c' : '#8fa3bf'}">${b.cashedAt ? 'забрал ' + Number(b.cashedAt).toFixed(2) + 'x' : coins(b.amount)}</span></div>`).join('')
    : '<div style="color:#8fa3bf;font-size:12px">Пока никто не поставил — будь первым</div>';
}

setInterval(() => {
  if (store.game === 'crash' && $('#crashMeta') && store.crash.phase === 'betting' && store.crash.endsAt) {
    $('#crashMeta').textContent = `Ставки открыты — ${Math.max(0, Math.ceil((store.crash.endsAt - Date.now()) / 1000))} с`;
  }
}, 500);

/* ================================= СЛОТЫ ================================= */
const SLOT_CODES = ['CH', 'LM', 'BL', 'ST', 'DM', 'SV'];
const SLOT_NAMES = { CH: 'Вишня', LM: 'Лимон', BL: 'Колокол', ST: 'Звезда', DM: 'Алмаз', SV: 'Семёрка' };
const BUILD_TAG = (() => {
  try {
    const src = document.currentScript && document.currentScript.src;
    return (src && new URL(src).searchParams.get('v')) || '1';
  } catch (e) { return '1'; }
})();
const rndCode = () => SLOT_CODES[Math.floor(Math.random() * SLOT_CODES.length)];

function symImg(code) {
  return `<img class="sym-img" src="/img/sym-${code}.png?v=${BUILD_TAG}" alt="${SLOT_NAMES[code] || ''}" draggable="false">`;
}

/** пересобирает ленту барабана: прокрутка начинается всегда с нуля */
function fillStrip(strip, codes) {
  strip.style.transition = 'none';
  strip.style.transform = 'translateY(0)';
  strip.innerHTML = codes.map((c) => `<div class="tile">${symImg(c)}</div>`).join('');
  void strip.offsetHeight;
}

const SLOT_TIMING = [1750, 2100, 2450];
const LINES_ORDER = ['0,1,2', '3,4,5', '6,7,8', '0,4,8', '2,4,6'];

RENDERERS.slots = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('slots')}Слоты</h2><span class="tag">5 линий · RTP 96%</span></div>
    <div class="slots">
      <div class="reels" id="reels">${'<div class="reel"><div class="strip"></div></div>'.repeat(3)}</div>
      <div class="payline">Оплачиваются 3 горизонтали и 2 диагонали. Выплаты за три в ряд:<br>вишня ×0.85 · лимон ×1.7 · колокол ×4.4 · звезда ×22 · алмаз ×75 · семёрка ×280<br>(множитель от ставки на линию)</div>
      <div class="barbar">${moneyInput('sbet', 100)}
        <button class="btn primary" id="spin">Крутить</button>
      </div>
      <div class="result"></div>
    </div>`;
  bindQuick(stage);
  const btn = $('#spin', stage);
  const board = $('#reels', stage);
  const strips = $$('.strip', board);

  strips.forEach((s) => fillStrip(s, Array.from({ length: 3 }, rndCode)));

  let busy = false;
  btn.addEventListener('click', async () => {
    if (busy) return;
    const bet = getBet(stage, 'sbet');
    busy = true;
    btn.disabled = true;
    showResult(stage, '', '');
    board.classList.add('spinning');
    strips.forEach((s) => {
      $$('.tile.win', s).forEach((t) => t.classList.remove('win'));
      fillStrip(s, Array.from({ length: 18 }, rndCode));
      s.classList.add('rolling');
    });

    let d;
    try {
      d = await api('/play', { game: 'slots', bet });
    } catch (e) {
      strips.forEach((s) => s.classList.remove('rolling'));
      board.classList.remove('spinning');
      busy = false; btn.disabled = false;
      showResult(stage, e.message, 'lose');
      return;
    }

    const grid = d.detail.grid;
    const winSet = new Set();
    (d.detail.lines || []).forEach((l) => l.line.forEach((i) => winSet.add(i)));

    const maxDelay = SLOT_TIMING[2];
    strips.forEach((strip, r) => {
      const finals = [grid[r], grid[r + 3], grid[r + 6]];
      const filler = Array.from({ length: 14 }, rndCode);
      const all = filler.concat(finals);
      fillStrip(strip, all);
      strip.classList.remove('rolling');
      // сдвиг в процентах от высоты самой ленты: не зависит от размера тайла
      const shift = -(filler.length / all.length) * 100;
      requestAnimationFrame(() => {
        strip.style.transition = `transform ${SLOT_TIMING[r]}ms cubic-bezier(.17,.75,.12,1)`;
        strip.style.transform = `translateY(${shift.toFixed(4)}%)`;
      });
    });

    setTimeout(() => {
      strips.forEach((strip, r) => {
        const tiles = $$('.tile', strip);
        const shown = tiles.slice(tiles.length - 3);
        shown.forEach((t, row) => {
          if (winSet.has(r + row * 3)) t.classList.add('win');
        });
      });
      board.classList.remove('spinning');
      $$('.strip', board).forEach((s) => { s.style.willChange = 'auto'; });
      const lineList = (d.detail.lines || [])
        .map((l) => {
          const triple = grid[l.line[0]] === grid[l.line[1]] && grid[l.line[1]] === grid[l.line[2]];
          return `линия ${LINES_ORDER.indexOf(String(l.line)) + 1}: ${SLOT_NAMES[l.sym]} ×${triple ? 3 : 2}`;
        })
        .join(' · ');
      if (d.payout > bet) showResult(stage, `Выигрыш ${coins(d.payout)} (×${d.mult})${lineList ? ' — ' + lineList : ''}`, 'win');
      else if (d.payout > 0) showResult(stage, `Мелкий возврат: ${coins(d.payout)} (×${d.mult})${lineList ? ' — ' + lineList : ''}`, 'push');
      else showResult(stage, 'Мимо. Попробуй ещё!', 'lose');
      setBal(d.coins);
      busy = false; btn.disabled = false;
    }, maxDelay + 90);
  });
};

/* ================================ РУЛЕТКА ================================ */
const RED_NUMS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const WHEEL_ORDER = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5,
  24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
const R_STEP = 360 / 37;

store.roulette = { chips: new Map(), lastBets: [], history: [], angle: 0, busy: false };

function wheelGradient() {
  const stops = WHEEL_ORDER.map((n, i) => {
    const c = n === 0 ? '#1f9d63' : RED_NUMS.has(n) ? '#c62b45' : '#141c29';
    return `${c} ${(i * R_STEP).toFixed(2)}deg ${((i + 1) * R_STEP).toFixed(2)}deg`;
  });
  return `conic-gradient(from 0deg, ${stops.join(',')})`;
}

function chipsTotal() {
  let t = 0;
  for (const b of store.roulette.chips.values()) t += b.amount;
  return t;
}

function paintChips(stage) {
  $$('[data-k]', stage).forEach((el) => {
    const b = store.roulette.chips.get(el.dataset.k);
    let m = el.querySelector('.chipmark');
    if (!b) {
      if (m) m.remove();
      el.classList.remove('has');
      return;
    }
    if (!m) {
      m = document.createElement('span');
      m.className = 'chipmark';
      el.appendChild(m);
      el.classList.add('has');
    }
    m.textContent = fmt(b.amount);
  });
  const btn = $('#rspin', stage);
  if (btn) {
    const t = chipsTotal();
    btn.textContent = t ? `Крутить · ${fmt(t)}` : 'Крутить';
  }
}

function paintRouletteHistory(stage) {
  const box = $('#rhist', stage);
  if (!box) return;
  box.innerHTML = store.roulette.history.slice(0, 10).map((n) =>
    `<span class="rnum ${n === 0 ? 'green' : RED_NUMS.has(n) ? 'red' : 'black'}">${n}</span>`).join('') ||
    '<span class="rt-empty">история пуста</span>';
}

RENDERERS.roulette = (stage) => {
  const numCells = [];
  for (let c = 1; c <= 12; c++) {
    for (const n of [3 * c, 3 * c - 1, 3 * c - 2]) {
      numCells.push(`<button class="cell num ${RED_NUMS.has(n) ? 'red' : 'black'}" data-t="number" data-v="${n}" data-k="number:${n}">${n}</button>`);
    }
  }
  const colCells = [3, 2, 1].map((c) =>
    `<button class="cell col" data-t="column" data-v="${c}" data-k="column:${c}">2:1</button>`).join('');
  const dozCells = [[1, '1–12'], [2, '13–24'], [3, '25–36']].map(([d, label]) =>
    `<button class="cell wide" data-t="dozen" data-v="${d}" data-k="dozen:${d}">${label}</button>`).join('');
  const outCells = [['low', '1–18'], ['even', 'ЧЁТ'], ['red', 'КРАСН'], ['black', 'ЧЁРН'], ['odd', 'НЕЧЁТ'], ['high', '19–36']]
    .map(([k, label]) => `<button class="cell wide ${k}" data-t="${k}" data-k="${k}">${label}</button>`).join('');

  stage.innerHTML = `
    <div class="ghead"><h2>${icon('roulette')}Рулетка</h2><span class="tag">европейская · 37 лунок</span></div>
    <div class="rt">
      <div class="rt-top">
        <div class="wheel-wrap">
          <div class="wheel-pointer"></div>
          <div class="wheel" id="rwheel" style="background:${wheelGradient()}">
            <div class="wheel-ring"></div>
          </div>
          <div class="wheel-ball" id="rball"></div>
          <div class="wheel-hub" id="rhub">—</div>
        </div>
        <div class="rt-info">
          <div class="rt-last" id="rlast">Поставьте фишки и крутите</div>
          <div class="rt-hist" id="rhist"></div>
          <div class="rt-hint">Клик по полю ставит фишку. Можно закрыть несколько полей сразу — выигрыш считает по каждому.</div>
        </div>
      </div>

      <div class="rt-scroll">
        <div class="rt-board" id="rtable">
          <button class="cell zero" data-t="number" data-v="0" data-k="number:0">0</button>
          <div class="rt-nums">${numCells.join('')}</div>
          <div class="rt-cols">${colCells}</div>
        </div>
      </div>
      <div class="rt-scroll">
        <div class="rt-board-sub">
          <div class="rt-dozens">${dozCells}</div>
          <div class="rt-outside">${outCells}</div>
        </div>
      </div>

      <div class="barbar">
        ${moneyInput('rbet', 100)}
        <button class="btn primary" id="rspin">Крутить</button>
        <button class="btn" id="rclear">Сброс</button>
        <button class="btn" id="rrepeat">Повтор</button>
      </div>
      <div class="result"></div>
    </div>`;

  bindQuick(stage);
  paintChips(stage);
  paintRouletteHistory(stage);

  const place = (ev) => {
    const el = ev.target.closest('[data-k]');
    if (!el || store.roulette.busy) return;
    const chip = getBet(stage, 'rbet');
    const key = el.dataset.k;
    const type = el.dataset.t;
    const value = el.dataset.v === undefined ? null : Number(el.dataset.v);
    const cur = store.roulette.chips.get(key) || { type, value, amount: 0 };
    if (store.user && chipsTotal() + chip > store.user.coins) return toast('Недостаточно монет', 'err');
    cur.amount += chip;
    store.roulette.chips.set(key, cur);
    paintChips(stage);
  };
  $$('.rt-scroll', stage).forEach((box) => box.addEventListener('click', place));

  $('#rclear', stage).addEventListener('click', () => {
    store.roulette.chips.clear();
    paintChips(stage);
    showResult(stage, '', '');
    $('#rlast', stage).textContent = 'Ставки сняты';
  });

  $('#rrepeat', stage).addEventListener('click', () => {
    if (!store.roulette.lastBets.length) return toast('Повторять пока нечего', 'err');
    store.roulette.chips.clear();
    for (const b of store.roulette.lastBets) {
      store.roulette.chips.set(b.value === null ? b.type : `${b.type}:${b.value}`, { ...b });
    }
    paintChips(stage);
    toast('Прошлая ставка восстановлена');
  });

  $('#rspin', stage).addEventListener('click', async () => {
    if (store.roulette.busy) return;
    const bets = [...store.roulette.chips.values()].map((b) => ({ type: b.type, value: b.value, amount: b.amount }));
    if (!bets.length) return toast('Сначала поставьте фишки на поле', 'err');
    store.roulette.busy = true;
    try {
      const d = await api('/roulette/spin', { bets });
      store.roulette.lastBets = bets;
      setBal(d.coins);
      $('#rlast', stage).textContent = 'Шарик в игре…';
      spinWheel(stage, d.number, d);
    } catch (e) {
      store.roulette.busy = false;
      showResult(stage, e.message, 'lose');
    }
  });
};

function spinWheel(stage, n, d) {
  const wheel = $('#rwheel', stage);
  const ball = $('#rball', stage);
  const hub = $('#rhub', stage);
  if (!wheel) return;

  const idx = WHEEL_ORDER.indexOf(n);
  const center = (idx + 0.5) * R_STEP;
  const cur = store.roulette.angle;
  const delta = ((-center - cur) % 360 + 360) % 360;
  const target = cur + 360 * 5 + delta;
  store.roulette.angle = target;
  wheel.style.transform = `rotate(${target}deg)`;

  if (ball) {
    ball.style.transition = 'none';
    ball.style.transform = 'rotate(-480deg) translateY(-108px)';
    requestAnimationFrame(() => {
      ball.style.transition = 'transform 4s cubic-bezier(.15,.85,.2,1)';
      ball.style.transform = 'rotate(-1440deg) translateY(-84px)';
    });
  }
  if (hub) { hub.textContent = '·'; hub.className = 'wheel-hub spinning'; }

  setTimeout(() => {
    if (hub) {
      hub.textContent = n;
      hub.className = 'wheel-hub landed ' + (n === 0 ? 'green' : RED_NUMS.has(n) ? 'red' : 'black');
    }
    const won = d.results.filter((r) => r.win);
    let msg;
    if (won.length) {
      const word = won.length === 1 ? 'поле' : (won.length >= 2 && won.length <= 4 ? 'поля' : 'полей');
      msg = `Выпало ${n} · выигрыш ${coins(d.payout)} (${won.length} ${word})`;
    } else {
      msg = `Выпало ${n} · ставки не сыграли`;
    }
    showResult(stage, msg, d.payout > 0 ? 'win' : 'lose');
    $('#rlast', stage).textContent = d.payout > 0 ? `+${coins(d.payout)}` : 'Не в этот раз';
    store.roulette.history.unshift(n);
    store.roulette.history = store.roulette.history.slice(0, 20);
    paintRouletteHistory(stage);
    store.roulette.chips.clear();
    paintChips(stage);
    store.roulette.busy = false;
    if (d.user) updateUser(d);
  }, 4100);
}

/* =============================== БЛЭКДЖЕК ================================ */
store.bj = null;

RENDERERS.blackjack = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('blackjack')}Блэкджек</h2><span class="tag">6 колод · дилер стоит на 17 · BJ платит 3:2</span></div>
    <div style="display:grid;gap:12px">
      <div class="hand"><div class="lbl">Дилер <span id="dscore"></span></div><div class="cards" id="dcards"></div></div>
      <div class="hand"><div class="lbl">Вы <span id="pscore"></span></div><div class="cards" id="pcards"></div></div>
      <div class="barbar">
        ${moneyInput('bbet', 100)}
        <button class="btn primary" id="bdeal">Раздать</button>
        <button class="btn" id="bhit" disabled>Взять</button>
        <button class="btn" id="bstand" disabled>Хватит</button>
        <button class="btn" id="bdouble" disabled>Удвоить</button>
      </div>
      <div class="result"></div>
    </div>`;
  bindQuick(stage);
  renderBj(stage);

  $('#bdeal', stage).addEventListener('click', async () => {
    try {
      const bet = getBet(stage, 'bbet');
      const d = await api('/bj/deal', { bet });
      store.bj = d.state || null;
      if (d.user) updateUser(d);
      renderBj(stage);
      if (d.state && d.state.done) bjResult(stage, d);
    } catch (e) { showResult(stage, e.message, 'lose'); }
  });

  const act = async (path) => {
    try {
      const d = await api(path, {});
      store.bj = d.state || store.bj;
      if (d.user) updateUser(d);
      renderBj(stage);
      if (d.state && d.state.done) bjResult(stage, d);
    } catch (e) { showResult(stage, e.message, 'lose'); }
  };
  $('#bhit', stage).addEventListener('click', () => act('/bj/hit'));
  $('#bstand', stage).addEventListener('click', () => act('/bj/stand'));
  $('#bdouble', stage).addEventListener('click', () => act('/bj/double'));
};

function renderBj(stage) {
  const st = store.bj;
  const dc = $('#dcards', stage), pc = $('#pcards', stage);
  if (!dc) return;
  if (!st) {
    dc.innerHTML = '<div class="pcard back">?</div>';
    pc.innerHTML = '<div class="pcard back">?</div>';
    $('#dscore', stage).textContent = ''; $('#pscore', stage).textContent = '';
    $('#bhit', stage).disabled = $('#bstand', stage).disabled = $('#bdouble', stage).disabled = true;
    return;
  }
  const dcards = st.reveal ? st.dealer : st.dealer.slice(0, 1);
  dc.innerHTML = dcards.map((c) => card(c.rank, c.suit)).join('') + (st.reveal ? '' : '<div class="pcard back">?</div>');
  pc.innerHTML = st.player.map((c) => card(c.rank, c.suit)).join('');
  $('#dscore', stage).textContent = st.reveal ? '(' + st.dealerScore + ')' : '()';
  $('#pscore', stage).textContent = '(' + st.playerScore + ')';
  const live = !st.done;
  $('#bdeal', stage).disabled = live;
  $('#bhit', stage).disabled = !live;
  $('#bstand', stage).disabled = !live;
  $('#bdouble', stage).disabled = !live || st.player.length !== 2;
}

function bjResult(stage, d) {
  const reasons = {
    blackjack: 'Блэкджек! Платим 3:2', dealer_blackjack: 'Блэкджек у дилера',
    bust: 'Перебор — ставка проиграла', dealer_bust: 'Дилер перебрал — победа!',
    win: 'Вы выиграли', lose: 'Дилер сильнее', push: 'Ничья — ставка возвращена',
  };
  const reason = d.detail && d.detail.reason;
  const cls = d.profit > 0 ? 'win' : d.profit === 0 ? 'push' : 'lose';
  showResult(stage, (reasons[reason] || 'Раздача окончена') + (d.payout ? ` · +${coins(d.payout)}` : ''), cls);
}

/* ================================= КОСТИ ================================= */
RENDERERS.dice = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('dice')}Кости</h2><span class="tag">выплата до ×49.5 · RTP 99%</span></div>
    <div class="dice-wrap">
      <div class="track" id="dtrack"><div class="fill"></div><div class="mark" id="dmark"></div><div class="res" id="dres" style="display:none"></div></div>
      <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
        <div class="tabs" style="width:200px" id="ddir">
          <button data-dir="under" class="on">Меньше</button>
          <button data-dir="over">Больше</button>
        </div>
        <input type="range" id="dtarget" min="2" max="98" value="50" style="flex:1;min-width:180px">
        <b id="dtlabel" style="min-width:120px;color:var(--amber)">50 · ×1.98</b>
      </div>
      <div class="barbar">${moneyInput('dbet', 100)}<button class="btn primary" id="droll">Бросить</button></div>
      <div class="result"></div>
    </div>`;
  bindQuick(stage);
  let dir = 'under';

  const upd = () => {
    const t = Number($('#dtarget', stage).value);
    const chance = dir === 'over' ? 100 - t : t;
    const mult = Math.floor((99 / chance) * 100) / 100;
    $('#dtlabel', stage).textContent = `${dir === 'over' ? '>' : '<'} ${t} · ×${mult}`;
    $('#dmark', stage).style.left = t + '%';
  };
  $$('#ddir button', stage).forEach((b) => b.addEventListener('click', () => {
    dir = b.dataset.dir;
    $$('#ddir button', stage).forEach((x) => x.classList.toggle('on', x === b));
    upd();
  }));
  $('#dtarget', stage).addEventListener('input', upd);
  upd();

  $('#droll', stage).addEventListener('click', async () => {
    const bet = getBet(stage, 'dbet');
    const target = Number($('#dtarget', stage).value);
    try {
      const d = await api('/play', { game: 'dice', bet, target, dir });
      const roll = d.detail.roll;
      const res = $('#dres', stage);
      res.style.display = 'block';
      res.style.left = Math.min(98, roll) + '%';
      showResult(stage, d.payout > 0 ? `Выпало ${roll} — +${coins(d.payout)} (×${d.mult})` : `Выпало ${roll} — мимо`, d.payout > 0 ? 'win' : 'lose');
      setBal(d.coins);
    } catch (e) { showResult(stage, e.message, 'lose'); }
  });
};

/* ================================ ПЛИНКО ================================= */
RENDERERS.plinko = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('plinko')}Плинко</h2><span class="tag">RTP ~99%</span></div>
    <div style="display:grid;gap:12px">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <select id="prows"><option value="8">8 рядов</option><option value="12" selected>12 рядов</option><option value="16">16 рядов</option></select>
        <select id="prisk"><option value="low">Низкий риск</option><option value="medium" selected>Средний</option><option value="high">Высокий</option></select>
      </div>
      <div class="pk" id="pboard"></div>
      <div class="barbar">${moneyInput('pbet', 100)}<button class="btn primary" id="pdrop">Бросить шар</button></div>
      <div class="result"></div>
    </div>`;
  bindQuick(stage);

  const tables = {
    8: { low: [5.6, 2.1, 1.1, 1, 0.5, 1, 1.1, 2.1, 5.6], medium: [13, 3, 1.3, 0.7, 0.4, 0.7, 1.3, 3, 13], high: [29, 4, 1.5, 0.3, 0.2, 0.3, 1.5, 4, 29] },
    12: { low: [10, 3, 1.6, 1.4, 1.1, 1, 0.5, 1, 1.1, 1.4, 1.6, 3, 10], medium: [33, 11, 4, 2, 1.1, 0.6, 0.3, 0.6, 1.1, 2, 4, 11, 33], high: [170, 24, 8.1, 2, 0.7, 0.2, 0.2, 0.2, 0.7, 2, 8.1, 24, 170] },
    16: { low: [16, 9, 2, 1.4, 1.4, 1.2, 1.1, 1, 0.5, 1, 1.1, 1.2, 1.4, 1.4, 2, 9, 16], medium: [110, 41, 10, 5, 3, 1.5, 1, 0.5, 0.3, 0.5, 1, 1.5, 3, 5, 10, 41, 110], high: [1000, 130, 26, 9, 4, 2, 0.2, 0.2, 0.2, 0.2, 0.2, 2, 4, 9, 26, 130, 1000] },
  };

  const paint = (hitIdx) => {
    const rows = Number($('#prows', stage).value);
    const risk = $('#prisk', stage).value;
    const t = tables[rows][risk];
    $('#pboard', stage).innerHTML = t.map((m, i) =>
      `<div class="b ${i === hitIdx ? 'hit' : ''}" style="margin-left:${(Math.abs(i - (t.length - 1) / 2)) * 3}px">${m}×</div>`).join('');
  };
  $('#prows', stage).addEventListener('change', () => paint(-1));
  $('#prisk', stage).addEventListener('change', () => paint(-1));
  paint(-1);

  $('#pdrop', stage).addEventListener('click', async () => {
    const bet = getBet(stage, 'pbet');
    try {
      const d = await api('/play', { game: 'plinko', bet, rows: $('#prows', stage).value, risk: $('#prisk', stage).value });
      paint(d.detail.bucket);
      showResult(stage, d.payout > 0 ? `×${d.detail.mult} — +${coins(d.payout)}` : 'Множитель ниже ставки — не повезло', d.payout > bet ? 'win' : 'lose');
      setBal(d.coins);
    } catch (e) { showResult(stage, e.message, 'lose'); }
  });
};

/* ================================= МИНЫ ================================== */
store.mines = { active: false, picked: [], mult: 1, bet: 0, mines: 3 };

RENDERERS.mines = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('mines')}Мины</h2><span class="tag">5×5 · выплата растёт с каждой клеткой</span></div>
    <div style="display:grid;gap:12px">
      <div class="mines-grid" id="mgrid">${Array.from({ length: 25 }, (_, i) => `<button data-cell="${i}" disabled>·</button>`).join('')}</div>
      <div class="barbar">
        ${moneyInput('mbet', 100)}
        <div class="betbox"><label>Мин</label><select id="mcount">
          <option>1</option><option selected>3</option><option>5</option><option>10</option><option>24</option>
        </select></div>
        <button class="btn primary" id="mstart">Начать</button>
        <button class="btn" id="mcash" disabled>Забрать 1.00×</button>
      </div>
      <div class="result"></div>
    </div>`;
  bindQuick(stage);

  const grid = $('#mgrid', stage);
  const cells = () => $$('button', grid);

  const reset = () => {
    store.mines = { active: false, picked: [], mult: 1, bet: 0, mines: 3 };
    cells().forEach((b) => { b.disabled = true; b.className = ''; b.textContent = ''; });
    $('#mstart', stage).disabled = false;
    $('#mcash', stage).disabled = true;
    $('#mcash', stage).textContent = 'Забрать';
  };

  $('#mstart', stage).addEventListener('click', async () => {
    try {
      const bet = getBet(stage, 'mbet');
      const d = await api('/mines/start', { bet, mines: Number($('#mcount', stage).value) });
      store.mines = { active: true, picked: [], mult: 1, bet: d.bet, mines: d.mines };
      cells().forEach((b) => { b.disabled = false; b.className = ''; b.textContent = ''; });
      $('#mstart', stage).disabled = true;
      setBal(d.coins);
      showResult(stage, 'Игра началась — открывай клетки', '');
    } catch (e) { showResult(stage, e.message, 'lose'); }
  });

  grid.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button');
    if (!b || b.disabled || !store.mines.active) return;
    const cell = Number(b.dataset.cell);
    try {
      const d = await api('/mines/pick', { cell });
      if (d.boom) {
        store.mines.active = false;
        cells().forEach((x) => { x.disabled = true; x.innerHTML = ''; });
        d.layout.forEach((i) => { cells()[i].className = 'boom'; cells()[i].innerHTML = SVG_BOMB; });
        b.className = 'boom'; b.innerHTML = SVG_BOMB;
        showResult(stage, 'Взрыв! Ставка потеряна', 'lose');
        $('#mcash', stage).disabled = true;
        $('#mstart', stage).disabled = false;
      } else {
        b.className = 'safe'; b.innerHTML = SVG_DIAMOND;
        store.mines.picked = d.picked;
        store.mines.mult = d.mult;
        $('#mcash', stage).textContent = `Забрать ${d.mult.toFixed(2)}× (${coins(Math.floor(store.mines.bet * d.mult))})`;
        $('#mcash', stage).disabled = false;
        if (d.done) {
          store.mines.active = false;
          cells().forEach((x) => { x.disabled = true; });
          d.layout.forEach((i) => { if (!d.picked.includes(i)) { cells()[i].className = 'boom'; cells()[i].innerHTML = SVG_BOMB; } });
          showResult(stage, `Все клетки! +${coins(d.payout)} (×${d.mult})`, 'win');
          setBal(d.coins);
          $('#mcash', stage).disabled = true;
          $('#mstart', stage).disabled = false;
        }
      }
    } catch (e) { showResult(stage, e.message, 'lose'); }
  });

  $('#mcash', stage).addEventListener('click', async () => {
    try {
      const d = await api('/mines/cashout', {});
      cells().forEach((x) => { x.disabled = true; });
      d.layout.forEach((i) => { if (!d.picked.includes(i)) { cells()[i].className = 'boom'; cells()[i].innerHTML = SVG_BOMB; } });
      store.mines.active = false;
      showResult(stage, `Забрано ${coins(d.payout)} (×${d.mult})`, 'win');
      setBal(d.coins);
      $('#mcash', stage).disabled = true;
      $('#mstart', stage).disabled = false;
    } catch (e) { showResult(stage, e.message, 'lose'); }
  });

  reset();
};

/* ================================ КОЛЕСО ================================= */
RENDERERS.wheel = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('wheel')}Колесо</h2><span class="tag">до ×25 · RTP 96%</span></div>
    <div style="display:grid;gap:14px;justify-items:center">
      <div class="wheelbox">
        <div class="pin">${icon('bolt')}</div>
        <div class="w" id="wheel"></div>
      </div>
      <div class="barbar" style="justify-content:center">${moneyInput('wbet', 100)}<button class="btn primary" id="wspin">Крутить</button></div>
      <div class="result"></div>
    </div>`;
  bindQuick(stage);
  const w = $('#wheel', stage);
  const segs = 16;
  const stops = [];
  for (let i = 0; i < segs; i++) {
    const m = [1, 0, 1.5, 0, 2, 0, 1, 3, 0, 1.5, 0, 1, 5, 0, 2, 0][i];
    stops.push(`${m === 0 ? '#1a2334' : 'hsl(' + (35 + m * 4) + ',85%,' + Math.min(58, 34 + m * 2) + '%)'} ${(i / segs) * 100}% ${((i + 1) / segs) * 100}%`);
  }
  w.style.background = `conic-gradient(${stops.join(',')})`;
  let angle = 0;

  $('#wspin', stage).addEventListener('click', async () => {
    const bet = getBet(stage, 'wbet');
    try {
      const d = await api('/play', { game: 'wheel', bet });
      angle += 360 * 4 + (360 / segs) * (1 + Math.floor(Math.random() * segs));
      w.style.transform = `rotate(${angle}deg)`;
      setTimeout(() => {
        showResult(stage, d.payout > 0 ? `×${d.detail.mult} — +${coins(d.payout)}` : 'Пустой сектор — ставка сгорела', d.payout > 0 ? 'win' : 'lose');
      }, 1600);
      setBal(d.coins);
    } catch (e) { showResult(stage, e.message, 'lose'); }
  });
};

/* ================================= КЕНО ================================== */
RENDERERS.keno = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('keno')}Кено</h2><span class="tag">выбери до 10 чисел · 80 шаров</span></div>
    <div style="display:grid;gap:12px">
      <div class="keno-grid" id="kgrid">${Array.from({ length: 80 }, (_, i) => `<button data-n="${i + 1}">${i + 1}</button>`).join('')}</div>
      <div class="barbar">${moneyInput('kbet', 100)}
        <button class="btn primary" id="kplay">Играть</button>
        <button class="btn" id="kclear">Сброс</button>
        <span id="ksel" style="color:#8fa3bf;font-size:12.5px">выбрано 0</span>
      </div>
      <div class="result"></div>
    </div>`;
  bindQuick(stage);
  const sel = new Set();
  const upd = () => { $('#ksel', stage).textContent = 'выбрано ' + sel.size; };

  $('#kgrid', stage).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const n = Number(b.dataset.n);
    if (sel.has(n)) { sel.delete(n); b.classList.remove('sel'); }
    else if (sel.size < 10) { sel.add(n); b.classList.add('sel'); }
    upd();
  });

  $('#kclear', stage).addEventListener('click', () => {
    sel.clear();
    $$('#kgrid button', stage).forEach((b) => b.className = '');
    upd();
  });

  $('#kplay', stage).addEventListener('click', async () => {
    if (!sel.size) return showResult(stage, 'Выбери хотя бы одно число', 'lose');
    const bet = getBet(stage, 'kbet');
    try {
      const d = await api('/play', { game: 'keno', bet, picks: [...sel] });
      const drawn = new Set(d.detail.drawn);
      $$('#kgrid button', stage).forEach((b) => {
        const n = Number(b.dataset.n);
        b.className = '';
        if (drawn.has(n) && sel.has(n)) b.className = 'hit';
        else if (drawn.has(n)) b.className = 'miss';
      });
      showResult(stage,
        d.detail.hits ? `${d.detail.hits} совпадений — +${coins(d.payout)} (×${d.detail.mult})` : 'Ни одного совпадения',
        d.payout > 0 ? 'win' : 'lose');
      setBal(d.coins);
    } catch (e) { showResult(stage, e.message, 'lose'); }
  });
};

/* =============================== ХАЙ-ЛОУ ================================= */
RENDERERS.hilo = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('hilo')}Хай-Лоу</h2><span class="tag">угадай, будет ли следующая карта выше · ×1.95</span></div>
    <div style="display:grid;gap:14px;justify-items:center">
      <div class="cards" id="hcards"></div>
      <div class="barbar" style="justify-content:center">
        ${moneyInput('hbet', 100)}
        <button class="btn primary" id="hhigh">Выше</button>
        <button class="btn primary" id="hlow">Ниже</button>
      </div>
      <div class="result"></div>
    </div>`;
  bindQuick(stage);
  $('#hcards', stage).innerHTML = '<div class="pcard back">?</div>';

  const play = async (guess) => {
    const bet = getBet(stage, 'hbet');
    try {
      const d = await api('/play', { game: 'hilo', bet, guess });
      $('#hcards', stage).innerHTML = card(d.detail.cur.rank, d.detail.cur.suit) +
        '<div style="color:#8fa3bf;padding:0 6px;align-self:center">→</div>' + card(d.detail.next.rank, d.detail.next.suit);
      showResult(stage, d.payout > 0 ? `Верно! +${coins(d.payout)}` : 'Не угадал — ставка проиграла', d.payout > 0 ? 'win' : 'lose');
      setBal(d.coins);
    } catch (e) { showResult(stage, e.message, 'lose'); }
  };
  $('#hhigh', stage).addEventListener('click', () => play('high'));
  $('#hlow', stage).addEventListener('click', () => play('low'));
};

/* =============================== МОНЕТКА ================================= */
store.coinflip = { rot: 0, history: [], busy: false };

function paintFlipHistory(stage) {
  const box = $('#chist', stage);
  if (!box) return;
  box.innerHTML = store.coinflip.history.slice(0, 10).map((f) =>
    `<span class="flip-chip ${f}">${f === 'heads' ? 'О' : 'Р'}</span>`).join('') ||
    '<span class="rt-empty">ещё не бросали</span>';
}

RENDERERS.coinflip = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('coinflip')}Монетка</h2><span class="tag">×1.96 · 50 на 50</span></div>
    <div class="coin-wrap">
      <div class="coin-scene" id="cscene">
        <div class="coin" id="coin3d">
          <div class="coin-face front">
            <svg class="coin-crest" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.4l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 16.2 6.4 19.4l1.3-6.2L3 8.9l6.3-.7z"/></svg>
            <span>ОРЁЛ</span>
          </div>
          <div class="coin-face back">
            <svg class="coin-crest" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <circle cx="12" cy="12" r="7.6"/><path d="M12 6.4v11.2M8.6 9.6h5.1a2.4 2.4 0 010 4.8H8.6"/>
            </svg>
            <span>РЕШКА</span>
          </div>
        </div>
      </div>
      <div class="coin-hist" id="chist"></div>
      <div class="barbar center">
        ${moneyInput('cobet', 100)}
        <button class="btn primary" id="coheads">Орёл</button>
        <button class="btn primary" id="cotails">Решка</button>
      </div>
      <div class="result"></div>
    </div>`;

  bindQuick(stage);
  paintFlipHistory(stage);

  const flip = async (side) => {
    if (store.coinflip.busy) return;
    store.coinflip.busy = true;
    const bet = getBet(stage, 'cobet');
    const scene = $('#cscene', stage);
    const coin = $('#coin3d', stage);
    const buttons = [$('#coheads', stage), $('#cotails', stage)];
    buttons.forEach((b) => { b.disabled = true; });
    scene.classList.add('tossing');
    showResult(stage, 'Монетка в воздухе…', 'push');

    try {
      const d = await api('/play', { game: 'coinflip', bet, side });
      const face = d.detail.face;
      const faceDeg = face === 'heads' ? 0 : 180;
      const cur = store.coinflip.rot;
      const target = cur + 1440 + (((faceDeg - cur) % 360) + 360) % 360;
      store.coinflip.rot = target;
      coin.style.transform = `rotateY(${target}deg)`;

      setTimeout(() => {
        scene.classList.remove('tossing');
        const win = d.detail.win;
        const faceName = face === 'heads' ? 'ОРЁЛ' : 'РЕШКА';
        showResult(stage, win ? `${faceName} · вы выиграли ${coins(d.payout)}` : `${faceName} · мимо`, win ? 'win' : 'lose');
        setBal(d.coins);
        store.coinflip.history.unshift(face);
        store.coinflip.history = store.coinflip.history.slice(0, 20);
        paintFlipHistory(stage);
        store.coinflip.busy = false;
        buttons.forEach((b) => { b.disabled = false; });
      }, 1750);
    } catch (e) {
      scene.classList.remove('tossing');
      store.coinflip.busy = false;
      buttons.forEach((b) => { b.disabled = false; });
      showResult(stage, e.message, 'lose');
    }
  };

  $('#coheads', stage).addEventListener('click', () => flip('heads'));
  $('#cotails', stage).addEventListener('click', () => flip('tails'));
};

/* ------------------------------- PvP-дуэли -------------------------------- */
RENDERERS.pvp = (stage) => {
  stage.innerHTML = `
    <div class="ghead"><h2>${icon('pvp')}PvP-дуэли</h2><span class="tag">онлайн · монетка 50/50 · победитель забирает всё</span></div>
    <div style="display:grid;gap:14px">
      <div class="barbar" style="border-top:0;padding-top:0;margin-top:0">
        ${moneyInput('vbet', 100)}
        <button class="btn primary" id="vcreate">Создать дуэль</button>
      </div>
      <div>
        <h3 style="margin:0 0 8px;font-size:12px;letter-spacing:1.2px;color:#8fa3bf;text-transform:uppercase">Открытые вызовы</h3>
        <div class="pvp-rooms" id="pvpRooms"></div>
      </div>
      <div class="result"></div>
      <p style="color:#8fa3bf;font-size:12px;margin:0">Создай вызов — другой игрок примет его, и монетка решит, кому достанутся обе ставки.</p>
    </div>`;
  bindQuick(stage);
  $('#vcreate', stage).addEventListener('click', () => {
    if (!store.ws || store.ws.readyState !== 1) return toast('Нет соединения', 'err');
    const amount = getBet(stage, 'vbet');
    store.ws.send(JSON.stringify({ t: 'pvp_create', amount }));
    toast('Дуэль на ' + coins(amount) + ' создана');
  });
  renderRooms();
};

function renderRooms() {
  const box = $('#pvpRooms');
  if (!box) return;
  box.innerHTML = store.rooms.length ? store.rooms.map((r) => `
    <div class="pvp-room">
      <b>${esc(r.nick)}</b>
      <span style="color:var(--amber)">${coins(r.amount)}</span>
      <span style="color:#8fa3bf;font-size:12px">${r.side === 'heads' ? 'орёл' : 'решка'}</span>
      <button class="btn" data-join="${r.id}">Принять</button>
    </div>`).join('') : '<div style="color:#8fa3bf;font-size:12.5px">Открытых дуэлей нет — создай свою</div>';

  $$('[data-join]', box).forEach((b) => b.addEventListener('click', () => {
    if (!store.ws) return;
    store.ws.send(JSON.stringify({ t: 'pvp_join', id: b.dataset.join }));
  }));
}

/* -------------------------------- запуск ---------------------------------- */
async function boot() {
  bindAuth();
  if (!store.token) return showAuth();
  try {
    const d = await api('/me');
    store.user = d.user;
    showApp();
  } catch (e) {
    localStorage.removeItem('cw_token');
    store.token = '';
    showAuth();
  }
}

boot();
