'use strict';
/**
 * CountryWars — сошиал-казино на виртуальные монеты.
 * Express REST + WebSocket-хаб. Все исходы игр считаются на сервере.
 */
const http = require('http');
const path = require('path');
const express = require('express');

const db = require('./db');
const auth = require('./auth');
const G = require('./games');
const live = require('./live');

const fs = require('fs');
const crypto = require('crypto');

const PORT = process.env.PORT || 10000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIN_BET = 10;
const MAX_BET = 500000;
const START_BONUS = 5000;
const BONUS_COOLDOWN = 3 * 60 * 60 * 1000;

db.load();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));

/* --------------------------------- утилиты -------------------------------- */

const clean = (u) => ({
  id: u.id, nick: u.nick, coins: u.coins, stats: u.stats,
  lastBonus: u.lastBonus, createdAt: u.createdAt,
});

function takeCoins(uid, amount) {
  const u = db.findById(uid);
  const bet = Math.floor(Number(amount));
  if (!u || !Number.isFinite(bet) || bet < MIN_BET || bet > MAX_BET || bet > u.coins) return false;
  u.coins -= bet;
  u.stats.bets += 1;
  u.stats.wagered += bet;
  u.lastSeen = Date.now();
  db.save();
  return true;
}

function addCoins(uid, amount) {
  const u = db.findById(uid);
  if (!u) return 0;
  const v = Math.max(0, Math.floor(Number(amount) || 0));
  u.coins += v;
  db.save();
  return u.coins;
}

function recordWin(uid, profit, game) {
  const u = db.findById(uid);
  if (!u) return;
  if (profit > 0) {
    u.stats.won += profit;
    if (profit > u.stats.bestWin) u.stats.bestWin = profit;
  }
  u.stats.games[game] = (u.stats.games[game] || 0) + 1;
  db.save();
}

function settle(u, bet, payout, game, detail) {
  const pay = Math.max(0, Math.floor(payout));
  u.coins += pay;
  const profit = pay - bet;
  const mult = bet > 0 ? G.round2(pay / bet) : 0;
  recordWin(u.id, profit, game);
  if (mult > (u.stats.biggestMult || 0)) u.stats.biggestMult = mult;
  const res = { payout: pay, profit, coins: u.coins, mult, detail };
  if (profit >= 5000) {
    db.pushFeed({ nick: u.nick, game, payout: pay, mult, at: Date.now() });
    liveApi.bigWin(u.nick, game, mult, pay);
  }
  return res;
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  const user = auth.verifyToken(token);
  if (!user) return res.status(401).json({ error: 'Нужно войти в аккаунт' });
  req.user = user;
  next();
}

/* ----------------------------- лимит запросов ----------------------------- */
const hits = new Map();
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
app.use('/api', (req, res, next) => {
  const key = req.ip || 'x';
  const now = Date.now();
  const rec = hits.get(key) || { n: 0, t: now };
  if (now - rec.t > 10000) { rec.n = 0; rec.t = now; }
  rec.n++;
  hits.set(key, rec);
  if (rec.n > 400) return res.status(429).json({ error: 'Слишком много запросов' });
  next();
});
setInterval(() => {
  const cut = Date.now() - 60000;
  for (const [k, v] of hits) if (v.t < cut) hits.delete(k);
}, 60000);

/* --------------------------------- аккаунт -------------------------------- */

app.post('/api/register', (req, res) => {
  const nick = String(req.body.nick || '').trim();
  const pass = String(req.body.pass || '');
  if (!/^[A-Za-zА-Яа-яЁё0-9_\- ]{3,16}$/.test(nick)) return res.status(400).json({ error: 'Ник: 3–16 символов, буквы/цифры/_/-' });
  if (pass.length < 4) return res.status(400).json({ error: 'Пароль минимум 4 символа' });
  if (db.findByNick(nick)) return res.status(400).json({ error: 'Такой ник уже занят' });
  const user = db.createUser(nick, auth.hashPassword(pass));
  res.json({ token: auth.sign(user.id), user: clean(user) });
});

app.post('/api/login', (req, res) => {
  const nick = String(req.body.nick || '').trim();
  const pass = String(req.body.pass || '');
  const user = db.findByNick(nick);
  if (!user || !auth.verifyPassword(pass, user.passHash)) return res.status(400).json({ error: 'Неверный ник или пароль' });
  user.lastSeen = Date.now();
  db.save();
  res.json({ token: auth.sign(user.id), user: clean(user) });
});

app.get('/api/me', authMiddleware, (req, res) => res.json({ user: clean(req.user) }));

app.post('/api/bonus', authMiddleware, (req, res) => {
  const u = req.user;
  const wait = BONUS_COOLDOWN - (Date.now() - (u.lastBonus || 0));
  if (wait > 0) return res.status(400).json({ error: `Бонус будет доступен через ${Math.ceil(wait / 60000)} мин` });
  u.lastBonus = Date.now();
  u.coins += START_BONUS;
  db.save();
  res.json({ ok: true, added: START_BONUS, coins: u.coins, user: clean(u) });
});

/* ------------------------------- простые игры ----------------------------- */

app.post('/api/play', authMiddleware, (req, res) => {
  const { game } = req.body;
  const bet = Math.floor(Number(req.body.bet));
  const u = req.user;
  if (!Number.isFinite(bet)) return res.status(400).json({ error: 'Некорректная ставка' });
  if (bet < MIN_BET) return res.status(400).json({ error: `Минимальная ставка ${MIN_BET}` });
  if (bet > MAX_BET) return res.status(400).json({ error: `Максимальная ставка ${MAX_BET}` });
  if (bet > u.coins) return res.status(400).json({ error: 'Недостаточно монет' });

  let out;
  try {
    switch (game) {
      case 'slots': out = G.slots(bet); break;
      case 'roulette': out = G.roulette(bet, req.body.type || 'red', req.body.value); break;
      case 'dice': out = G.dice(bet, req.body.target, req.body.dir); break;
      case 'plinko': out = G.plinko(bet, req.body.rows, req.body.risk); break;
      case 'wheel': out = G.wheel(bet); break;
      case 'keno': out = G.keno(bet, req.body.picks); break;
      case 'hilo': out = G.hilo(bet, req.body.guess); break;
      case 'coinflip': out = G.coinflip(bet, req.body.side); break;
      default: return res.status(400).json({ error: 'Неизвестная игра' });
    }
  } catch (e) {
    return res.status(400).json({ error: e.message || 'Ошибка игры' });
  }

  if (!takeCoins(u.id, bet)) return res.status(400).json({ error: 'Недостаточно монет' });
  const result = settle(u, bet, out.payout, game, out.detail);
  res.json({ ...result, user: clean(u) });
});

/* -------------------------- рулетка: мультиставка -------------------------- */

app.post('/api/roulette/spin', authMiddleware, (req, res) => {
  const u = req.user;
  const raw = Array.isArray(req.body.bets) ? req.body.bets.slice(0, 36) : [];
  if (!raw.length) return res.status(400).json({ error: 'Сделайте хотя бы одну ставку' });

  const bets = [];
  let total = 0;
  for (const b of raw) {
    const type = String(b.type || '');
    if (!G.ROULETTE_TYPES.has(type)) return res.status(400).json({ error: 'Неизвестное поле ставки' });
    const amount = Math.floor(Number(b.amount));
    if (!Number.isFinite(amount) || amount < MIN_BET) return res.status(400).json({ error: `Минимальная ставка на поле — ${MIN_BET}` });
    let value = null;
    if (type === 'number') {
      value = Math.floor(Number(b.value));
      if (!(value >= 0 && value <= 36)) return res.status(400).json({ error: 'Некорректное число' });
    } else if (type === 'dozen' || type === 'column') {
      value = Math.floor(Number(b.value));
      if (!(value >= 1 && value <= 3)) return res.status(400).json({ error: 'Некорректная группа' });
    }
    bets.push({ type, value, amount });
    total += amount;
  }
  if (total > MAX_BET) return res.status(400).json({ error: `Максимум ${MAX_BET} за спин` });
  if (total > u.coins) return res.status(400).json({ error: 'Недостаточно монет' });
  if (!takeCoins(u.id, total)) return res.status(400).json({ error: 'Недостаточно монет' });

  const n = G.ri(37);
  const results = bets.map((b) => {
    const mult = G.rouletteResolve(b.type, b.value, n);
    return { ...b, mult, payout: G.round2(b.amount * mult), win: mult > 0 };
  });
  const totalPayout = results.reduce((sum, r) => sum + r.payout, 0);
  const result = settle(u, total, totalPayout, 'roulette', { number: n, bets: results });
  res.json({ number: n, red: G.RED.has(n), results, ...result });
});

/* ---------------------------------- мины ---------------------------------- */

const mines = new Map(); // uid -> {bet, mines, layout, picked:Set}

app.post('/api/mines/start', authMiddleware, (req, res) => {
  const u = req.user;
  if (mines.has(u.id)) return res.status(400).json({ error: 'Сначала завершите текущую игру' });
  const bet = Math.floor(Number(req.body.bet));
  const count = Math.min(24, Math.max(1, Math.floor(Number(req.body.mines) || 3)));
  if (!Number.isFinite(bet) || bet < MIN_BET || bet > MAX_BET) return res.status(400).json({ error: 'Некорректная ставка' });
  if (bet > u.coins) return res.status(400).json({ error: 'Недостаточно монет' });
  if (!takeCoins(u.id, bet)) return res.status(400).json({ error: 'Недостаточно монет' });
  const state = { bet, mines: count, layout: G.minesLayout(count), picked: new Set() };
  mines.set(u.id, state);
  res.json({ ok: true, bet, mines: count, coins: u.coins, mult: 1 });
});

app.post('/api/mines/pick', authMiddleware, (req, res) => {
  const u = req.user;
  const st = mines.get(u.id);
  if (!st) return res.status(400).json({ error: 'Игра не запущена' });
  const cell = Math.floor(Number(req.body.cell));
  if (!(cell >= 0 && cell < 25)) return res.status(400).json({ error: 'Некорректная клетка' });
  if (st.picked.has(cell)) return res.status(400).json({ error: 'Клетка уже открыта' });

  if (st.layout.includes(cell)) {
    mines.delete(u.id);
    recordWin(u.id, -st.bet, 'mines');
    return res.json({ boom: true, layout: st.layout, picked: [...st.picked], payout: 0, coins: u.coins, user: clean(u) });
  }

  st.picked.add(cell);
  const mult = G.minesMult(st.picked.size, st.mines);
  const allFound = st.picked.size === 25 - st.mines;
  if (allFound) {
    mines.delete(u.id);
    const result = settle(u, st.bet, st.bet * mult, 'mines', { cells: [...st.picked], mult });
    return res.json({ ...result, boom: false, done: true, layout: st.layout, picked: [...st.picked], user: clean(u) });
  }
  res.json({ boom: false, picked: [...st.picked], mult, coins: u.coins });
});

app.post('/api/mines/cashout', authMiddleware, (req, res) => {
  const u = req.user;
  const st = mines.get(u.id);
  if (!st) return res.status(400).json({ error: 'Игра не запущена' });
  if (!st.picked.size) return res.status(400).json({ error: 'Откройте хотя бы одну клетку' });
  const mult = G.minesMult(st.picked.size, st.mines);
  mines.delete(u.id);
  const result = settle(u, st.bet, st.bet * mult, 'mines', { cells: [...st.picked], mult });
  res.json({ ...result, layout: st.layout, picked: [...st.picked], user: clean(u) });
});

/* -------------------------------- блэкджек -------------------------------- */

const bj = new Map(); // uid -> hand

function bjView(st) {
  return {
    player: st.player, dealer: st.dealer,
    playerScore: G.handValue(st.player),
    dealerScore: G.handValue(st.dealer.slice(0, st.reveal ? 2 : 1)),
    reveal: !!st.reveal, bet: st.bet, done: !!st.done, doubled: !!st.doubled,
  };
}

function bjFinish(u, st, payout, reason) {
  st.done = true;
  st.reveal = true;
  const result = settle(u, st.bet, payout, 'blackjack', { reason, playerScore: G.handValue(st.player), dealerScore: G.handValue(st.dealer) });
  bj.delete(u.id);
  return { ...result, state: bjView(st), user: clean(u) };
}

app.post('/api/bj/deal', authMiddleware, (req, res) => {
  const u = req.user;
  if (bj.has(u.id)) return res.status(400).json({ error: 'Партия уже идёт' });
  const bet = Math.floor(Number(req.body.bet));
  if (!Number.isFinite(bet) || bet < MIN_BET || bet > MAX_BET) return res.status(400).json({ error: 'Некорректная ставка' });
  if (bet > u.coins) return res.status(400).json({ error: 'Недостаточно монет' });
  if (!takeCoins(u.id, bet)) return res.status(400).json({ error: 'Недостаточно монет' });

  const shoe = G.newShoe();
  const st = { bet, shoe, player: [shoe.pop(), shoe.pop()], dealer: [shoe.pop(), shoe.pop()], reveal: false, done: false };
  bj.set(u.id, st);

  const p = G.handValue(st.player);
  const d = G.handValue(st.dealer);
  if (p === 21 || d === 21) {
    const payout = p === 21 && d === 21 ? bet : p === 21 ? bet * 2.5 : 0;
    return res.json(bjFinish(u, st, payout, p === 21 && d === 21 ? 'push' : p === 21 ? 'blackjack' : 'dealer_blackjack'));
  }
  res.json({ state: bjView(st), coins: u.coins });
});

app.post('/api/bj/hit', authMiddleware, (req, res) => {
  const u = req.user;
  const st = bj.get(u.id);
  if (!st) return res.status(400).json({ error: 'Партия не найдена' });
  st.player.push(st.shoe.pop());
  const p = G.handValue(st.player);
  if (p > 21) return res.json(bjFinish(u, st, 0, 'bust'));
  if (p === 21) return res.json(bjStand(u, st));
  res.json({ state: bjView(st), coins: u.coins });
});

function bjStand(u, st) {
  st.reveal = true;
  while (G.handValue(st.dealer) < 17) st.dealer.push(st.shoe.pop());
  const p = G.handValue(st.player);
  const d = G.handValue(st.dealer);
  let payout = 0;
  let reason = 'lose';
  if (d > 21) { payout = st.bet * 2; reason = 'dealer_bust'; }
  else if (p > d) { payout = st.bet * 2; reason = 'win'; }
  else if (p === d) { payout = st.bet; reason = 'push'; }
  return bjFinish(u, st, payout, reason);
}

app.post('/api/bj/stand', authMiddleware, (req, res) => {
  const u = req.user;
  const st = bj.get(u.id);
  if (!st) return res.status(400).json({ error: 'Партия не найдена' });
  res.json(bjStand(u, st));
});

app.post('/api/bj/double', authMiddleware, (req, res) => {
  const u = req.user;
  const st = bj.get(u.id);
  if (!st) return res.status(400).json({ error: 'Партия не найдена' });
  if (st.player.length !== 2) return res.status(400).json({ error: 'Удвоение доступно только на первых двух картах' });
  if (u.coins < st.bet) return res.status(400).json({ error: 'Недостаточно монет для удвоения' });
  if (!takeCoins(u.id, st.bet)) return res.status(400).json({ error: 'Недостаточно монет' });
  st.bet *= 2;
  st.doubled = true;
  st.player.push(st.shoe.pop());
  if (G.handValue(st.player) > 21) return res.json(bjFinish(u, st, 0, 'bust'));
  res.json(bjStand(u, st));
});

/* --------------------------------- данные --------------------------------- */

app.get('/api/leaderboard', (req, res) => {
  const type = ['balance', 'won', 'wagered', 'best'].includes(req.query.type) ? req.query.type : 'balance';
  res.json({ type, rows: db.leaderboard(type, 20) });
});

app.get('/api/feed', (req, res) => res.json({ feed: db.getState().feed.slice(0, 30) }));

app.get('/api/stats', (req, res) => {
  const st = db.getState();
  const users = Object.values(st.users);
  res.json({
    players: users.length,
    wagered: users.reduce((s, u) => s + u.stats.wagered, 0),
    biggest: users.reduce((s, u) => Math.max(s, u.stats.bestWin), 0),
    online: 0,
  });
});

app.get('/health', (req, res) => res.json({
  ok: true,
  uptime: Math.round(process.uptime()),
  users: Object.keys(db.getState().users).length,
  storage: db.mode(),
}));

/* -------------------------------- WS-хук API ------------------------------ */
let liveApi = { bigWin: () => {} };

/* ------------------------------ статика + WS ------------------------------ */

app.use('/api', (req, res) => res.status(404).json({ error: 'Неизвестный метод API' }));

/* --------------- кеширование: HTML всегда свежий ------------------------- */
const BUILD = (() => {
  try {
    const h = crypto.createHash('sha1');
    for (const f of ['app.js', 'style.css']) h.update(fs.readFileSync(path.join(PUBLIC_DIR, f)));
    return h.digest('hex').slice(0, 10);
  } catch (e) {
    return String(Date.now());
  }
})();

let indexHtmlCache = null;
function indexHtml() {
  if (!indexHtmlCache) {
    indexHtmlCache = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
      .replace(/__ASSET_V__/g, BUILD);
  }
  return indexHtmlCache;
}

app.use(express.static(PUBLIC_DIR, {
  index: false,
  setHeaders(res, filePath) {
    if (/\.(js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    else if (/\.html$/.test(filePath)) res.setHeader('Cache-Control', 'no-store');
  },
}));

app.get('*', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, must-revalidate');
  res.type('html').send(indexHtml());
});

console.log('[build] assets:', BUILD);

const server = http.createServer(app);

async function bootstrap() {
  await db.init();

  liveApi = live.init(server, {
    byToken: (t) => auth.verifyToken(t),
    getUser: (uid) => db.findById(uid),
    takeCoins,
    addCoins,
    recordWin,
    feed: () => db.getState().feed.slice(0, 20),
  });

  server.listen(PORT, () => console.log(`CountryWars on :${PORT} (storage: ${db.mode()})`));
}

bootstrap().catch((e) => {
  console.error('[fatal] запуск не удался:', e);
  process.exit(1);
});

let closing = false;
function shutdown(sig) {
  if (closing) return;
  closing = true;
  const done = () => process.exit(0);
  db.flushIfNeeded().then(() => console.log('[stop]', sig, '— состояние сохранено'), (e) => console.error('[stop]', e.message)).then(done, done);
  setTimeout(done, 8000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
