'use strict';
/**
 * Хранилище: аккаунты, статистика, лента, секрет сессий.
 *
 * Если задан DATABASE_URL — данные живут в Postgres (Render), поэтому
 * аккаунты переживают сон сервиса и передеплой. Если переменной нет —
 * работает локальный файл data/db.json (удобно для разработки).
 *
 * Логика игр держит состояние в памяти и обращается к нему синхронно,
 * поэтому запись в базу идёт с дебаунсом: снапшот состояния upsert-ом.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'db.json');
const DATABASE_URL = process.env.DATABASE_URL || '';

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
let pool = null;
let writing = false;
let dirty = false;

/* ------------------------------- локальный файл ---------------------------- */

function loadLocal() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.users) state = Object.assign(DEFAULT_STATE(), parsed);
  } catch (e) {
    // первого запуска файла нет — это нормально
  }
  normalize();
}

function writeLocal() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.error('[db] локальная запись не удалась:', e.message);
  }
}

/* --------------------------------- состояние ------------------------------- */

function normalize() {
  if (!state.secret) state.secret = crypto.randomBytes(32).toString('hex');
  if (!state.feed || !Array.isArray(state.feed)) state.feed = [];
  if (!state.users) state.users = {};
  rebuildIndex();
  let maxId = 0;
  for (const k of Object.keys(state.users)) maxId = Math.max(maxId, Number(k) || 0);
  if (!Number.isFinite(state.nextId) || state.nextId <= maxId) state.nextId = maxId + 1;
}

function rebuildIndex() {
  state.nickIndex = {};
  for (const u of Object.values(state.users)) state.nickIndex[u.nickLower] = u.id;
}

function load() {
  loadLocal();
  return state;
}

/* --------------------------------- postgres -------------------------------- */

function useSsl(url) {
  if (/sslmode=disable/.test(url)) return false;
  // Render (и большинство облачных) требует TLS, но с самоподписанным сертификатом
  return { rejectUnauthorized: false };
}

async function init() {
  if (!DATABASE_URL) {
    loadLocal();
    console.log('[db] хранилище: файл', FILE);
    return state;
  }
  try {
    // eslint-disable-next-line global-require
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: DATABASE_URL,
      ssl: useSsl(DATABASE_URL),
      max: 3,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 15000,
    });
    pool.on('error', (e) => console.error('[db] postgres pool:', e.message));

    await pool.query(`
      CREATE TABLE IF NOT EXISTS cw_state (
        id smallint PRIMARY KEY,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);

    const res = await pool.query('SELECT data FROM cw_state WHERE id = 1');
    if (res.rows.length) {
      const parsed = res.rows[0].data;
      if (parsed && parsed.users) state = Object.assign(DEFAULT_STATE(), parsed);
      normalize();
      console.log('[db] хранилище: postgres, аккаунтов:', Object.keys(state.users).length);
    } else {
      // первый запуск на пустой базе — забираем локальный файл, если он есть
      loadLocal();
      await flushNow();
      console.log('[db] хранилище: postgres, создан снапшот, аккаунтов:', Object.keys(state.users).length);
    }
    return state;
  } catch (e) {
    console.error('[db] postgres недоступен:', e.message, '— работаем на файле');
    if (pool) { try { await pool.end(); } catch (_) {} }
    pool = null;
    loadLocal();
    return state;
  }
}

async function flushNow() {
  if (timer) { clearTimeout(timer); timer = null; }
  writeLocal();
  if (!pool) { dirty = false; return; }
  if (writing) { dirty = true; return; }
  writing = true;
  dirty = false;
  try {
    const payload = JSON.stringify(state);
    await pool.query(
      `INSERT INTO cw_state (id, data, updated_at) VALUES (1, $1::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [payload],
    );
  } catch (e) {
    console.error('[db] запись в postgres не удалась:', e.message);
    dirty = true;
  } finally {
    writing = false;
    if (dirty) save();
  }
}

function save() {
  dirty = true;
  if (timer) return;
  timer = setTimeout(() => { timer = null; void flushNow(); }, 900);
}

// страховка: раз в 20 секунд досылаем, если что-то осталось несохранённым
setInterval(() => { if (dirty && !writing) void flushNow(); }, 20000).unref();

function flush() { void flushNow(); }

/** сохраняет при остановке только если есть несохранённые изменения */
async function flushIfNeeded() {
  if (!dirty && !timer) return;
  await flushNow();
}

function mode() { return pool ? 'postgres' : 'file'; }

function stats() {
  return { storage: mode(), users: Object.keys(state.users).length };
}

/* ---------------------------------- доступ --------------------------------- */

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
  init, load, save, flush, flushNow, flushIfNeeded, getState, findById, findByNick, createUser,
  pushFeed, leaderboard, rebuildIndex, mode, stats,
};
