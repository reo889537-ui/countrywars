'use strict';
/**
 * Простое JSON-хранилище: пользователи, статистика, секрет сессий.
 * Данные пишутся с дебаунсом, чтобы не дёргать диск на каждый спин.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'db.json');

const DEFAULT_STATE = () => ({
  createdAt: Date.now(),
  secret: crypto.randomBytes(32).toString('hex'),
  nextId: 1,
  users: {},           // id -> user
  nickIndex: {},       // nickLower -> id
  feed: [],            // последние крупные выигрыши
});

let state = DEFAULT_STATE();
let timer = null;

function load() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.users) state = Object.assign(DEFAULT_STATE(), parsed);
  } catch (e) {
    // первого запуска файла нет — это нормально
  }
  if (!state.secret) state.secret = crypto.randomBytes(32).toString('hex');
  if (!state.nickIndex) rebuildIndex();
  return state;
}

function rebuildIndex() {
  state.nickIndex = {};
  for (const u of Object.values(state.users)) state.nickIndex[u.nickLower] = u.id;
}

function flush() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.error('[db] save failed:', e.message);
  }
}

function save() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush(); }, 1200);
}

function getState() { return state; }

function findById(id) { return state.users[String(id)] || null; }
function findByNick(nick) {
  const id = state.nickIndex[String(nick || '').trim().toLowerCase()];
  return id ? state.users[id] || null : null;
}

function createUser(nick, passHash) {
  const id = String(state.nextId++);
  const now = Date.now();
  const user = {
    id,
    nick,
    nickLower: nick.toLowerCase(),
    passHash,
    coins: 25000,
    createdAt: now,
    lastSeen: now,
    lastBonus: 0,
    stats: { bets: 0, wagered: 0, won: 0, bestWin: 0, games: {}, biggestMult: 0 },
  };
  state.users[id] = user;
  state.nickIndex[user.nickLower] = id;
  save();
  return user;
}

/* ------------------------------- лента событий ------------------------------ */

function pushFeed(item) {
  state.feed.unshift(item);
  if (state.feed.length > 60) state.feed.length = 60;
  save();
}

/* ------------------------------- лидерборды -------------------------------- */

function leaderboard(type, limit = 15) {
  const users = Object.values(state.users);
  const pick = {
    balance: (u) => u.coins,
    won: (u) => u.stats.won,
    wagered: (u) => u.stats.wagered,
    best: (u) => u.stats.bestWin,
  }[type] || ((u) => u.coins);

  return users
    .slice()
    .sort((a, b) => pick(b) - pick(a))
    .slice(0, limit)
    .map((u, i) => ({
      rank: i + 1,
      nick: u.nick,
      value: Math.round(pick(u)),
      games: u.stats.bets,
    }));
}

module.exports = {
  load, save, flush, getState, findById, findByNick, createUser,
  pushFeed, leaderboard, rebuildIndex,
};
