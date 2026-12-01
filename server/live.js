'use strict';
/**
 * Онлайн-слой: WebSocket-хаб, чат, presence, глобальный раунд Crash
 * и PvP-монетка (дуэли между игроками в реальном времени).
 */
const { WebSocketServer } = require('ws');
const crypto = require('crypto');

const TICK_MS = 100;
const BET_PHASE_MS = 9000;

function nowId() { return crypto.randomBytes(4).toString('hex'); }

function init(server, api) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Map();     // ws -> {uid, nick, lastChat}
  const chat = [];               // последние сообщения
  const rooms = new Map();       // id -> pvp-комната
  let crashHist = [];

  /* ------------------------------- рассылка -------------------------------- */
  const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
  const broadcast = (obj) => {
    const raw = JSON.stringify(obj);
    for (const ws of clients.keys()) if (ws.readyState === 1) ws.send(raw);
  };

  function presence() {
    const nicks = [...new Set([...clients.values()].map((c) => c.nick).filter(Boolean))];
    return { online: nicks.length, players: nicks.slice(0, 40) };
  }

  function pushChat(nick, text, kind) {
    const msg = { id: nowId(), nick, text: String(text).slice(0, 240), kind: kind || 'user', at: Date.now() };
    chat.push(msg);
    if (chat.length > 60) chat.shift();
    broadcast({ t: 'chat', msg });
    return msg;
  }

  /* -------------------------------- Crash ---------------------------------- */
  let crash = {
    phase: 'betting',           // betting | flying | busted
    roundId: nowId(),
    startsAt: Date.now() + BET_PHASE_MS,
    endsAt: Date.now() + BET_PHASE_MS,
    mult: 1,
    crashAt: 0,
    bets: new Map(),            // uid -> {amount, cashedAt, nick, auto}
  };

  function rollCrashPoint() {
    const r = crypto.randomBytes(4).readUInt32BE(0) / 4294967296;
    const point = 0.97 / (1 - r * 0.999);
    return Math.min(300, Math.max(1, Math.floor(point * 100) / 100));
  }

  function startRound() {
    crash = {
      phase: 'betting',
      roundId: nowId(),
      startsAt: Date.now(),
      endsAt: Date.now() + BET_PHASE_MS,
      mult: 1,
      crashAt: 0,
      bets: new Map(),
    };
    broadcast({ t: 'crash_state', phase: 'betting', roundId: crash.roundId, endsAt: crash.endsAt, history: crashHist, bets: crashBetList() });
  }

  function crashBetList() {
    return [...crash.bets.entries()].map(([uid, b]) => ({
      uid, nick: b.nick, amount: b.amount, cashedAt: b.cashedAt || 0,
    }));
  }

  function startFlight() {
    crash.phase = 'flying';
    crash.crashAt = rollCrashPoint();
    crash.flightStart = Date.now();
    broadcast({ t: 'crash_state', phase: 'flying', roundId: crash.roundId, crashAt: null, bets: crashBetList() });
  }

  function bustRound() {
    crash.phase = 'busted';
    const lost = [];
    for (const [uid, b] of crash.bets) if (!b.cashedAt) lost.push({ nick: b.nick, amount: b.amount });
    crashHist.unshift({ roundId: crash.roundId, crashAt: crash.crashAt, at: Date.now() });
    crashHist = crashHist.slice(0, 12);
    broadcast({ t: 'crash_bust', crashAt: crash.crashAt, history: crashHist });
    if (lost.length) pushChat('Crash', `Раунд лопнул на ${crash.crashAt.toFixed(2)}x — ${lost.length} игрок(ов) потеряли ставки`, 'system');
    setTimeout(startRound, 2600);
  }

  setInterval(() => {
    const ts = Date.now();
    if (crash.phase === 'betting' && ts >= crash.startsAt + BET_PHASE_MS) {
      if (crash.bets.size === 0) {
        crash.startsAt = ts; // пустой раунд — просто ждём следующего игрока
        broadcast({ t: 'crash_state', phase: 'betting', roundId: crash.roundId, endsAt: crash.startsAt + BET_PHASE_MS, history: crashHist, bets: [] });
      } else {
        startFlight();
      }
    } else if (crash.phase === 'flying') {
      const elapsed = ts - crash.flightStart;
      crash.mult = Math.round(Math.exp(0.06 * (elapsed / 1000)) * 100) / 100;
      if (crash.mult >= crash.crashAt) {
        crash.mult = crash.crashAt;
        broadcast({ t: 'crash_tick', mult: crash.mult });
        bustRound();
        return;
      }
      broadcast({ t: 'crash_tick', mult: crash.mult });
    }
  }, TICK_MS);

  /* ------------------------------ PvP монетка ------------------------------ */
  function roomList() {
    return [...rooms.values()]
      .filter((r) => r.status === 'open')
      .map((r) => ({ id: r.id, nick: r.nick, amount: r.amount, side: r.side }));
  }

  function createRoom(c, amount) {
    for (const r of rooms.values()) if (r.uid === c.uid && r.status === 'open') return { error: 'у тебя уже есть открытая дуэль' };
    const user = api.getUser(c.uid);
    if (!user) return { error: 'нет доступа' };
    if (!api.takeCoins(c.uid, amount)) return { error: 'недостаточно монет' };
    const room = { id: nowId(), uid: c.uid, nick: c.nick, amount, side: crypto.randomInt(0, 2) === 0 ? 'heads' : 'tails', status: 'open' };
    rooms.set(room.id, room);
    broadcast({ t: 'pvp_list', rooms: roomList() });
    return { ok: true, room };
  }

  function joinRoom(c, id) {
    const room = rooms.get(String(id));
    if (!room || room.status !== 'open') return { error: 'дуэль недоступна' };
    if (room.uid === c.uid) return { error: 'нельзя играть с самим собой' };
    if (!api.takeCoins(c.uid, room.amount)) return { error: 'недостаточно монет' };
    room.status = 'playing';
    room.opponent = { uid: c.uid, nick: c.nick };
    broadcast({ t: 'pvp_list', rooms: roomList() });

    const face = crypto.randomInt(0, 2) === 0 ? 'heads' : 'tails';
    const winnerIsCreator = face === room.side;
    const winner = winnerIsCreator ? { uid: room.uid, nick: room.nick } : { uid: c.uid, nick: c.nick };
    const pot = room.amount * 2;
    api.addCoins(winner.uid, pot);
    api.recordWin(winner.uid, pot - room.amount, 'pvp');

    broadcast({
      t: 'pvp_result',
      id: room.id, face, winner, pot, amount: room.amount,
      creator: { nick: room.nick, side: room.side }, opponent: { nick: c.nick },
    });
    pushChat('PvP', `${winner.nick} выиграл ${pot} монет в дуэли против ${winnerIsCreator ? c.nick : room.nick} (${face === 'heads' ? 'орёл' : 'решка'})`, 'system');
    rooms.delete(room.id);
    broadcast({ t: 'pvp_list', rooms: roomList() });
    return { ok: true };
  }

  /* -------------------------------- соединение ---------------------------- */
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const user = api.byToken(url.searchParams.get('token'));
    if (!user) { send(ws, { t: 'error', message: 'auth' }); ws.close(); return; }

    const c = { uid: user.id, nick: user.nick, lastChat: 0 };
    clients.set(ws, c);
    send(ws, {
      t: 'hello',
      online: presence().online,
      players: presence().players,
      chat: chat.slice(-40),
      rooms: roomList(),
      crash: { phase: crash.phase, mult: crash.mult, endsAt: crash.startsAt + BET_PHASE_MS, history: crashHist, bets: crashBetList() },
      feed: api.feed(),
    });
    broadcast({ t: 'presence', ...presence() });

    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      const u = api.getUser(c.uid);
      if (!u) return;

      switch (m.t) {
        case 'ping': send(ws, { t: 'pong' }); break;

        case 'chat': {
          const ts = Date.now();
          if (ts - c.lastChat < 1200) return;
          const text = String(m.text || '').trim();
          if (!text) return;
          c.lastChat = ts;
          pushChat(c.nick, text);
          break;
        }

        case 'crash_bet': {
          if (crash.phase !== 'betting') { send(ws, { t: 'toast', message: 'Ставки на этот раунд закрыты' }); return; }
          if (crash.bets.has(c.uid)) { send(ws, { t: 'toast', message: 'Ставка уже сделана' }); return; }
          const amount = Math.floor(Number(m.amount));
          if (!api.takeCoins(c.uid, amount)) { send(ws, { t: 'toast', message: 'Недостаточно монет' }); return; }
          crash.bets.set(c.uid, { amount, nick: c.nick, cashedAt: 0 });
          send(ws, { t: 'balance', coins: api.getUser(c.uid).coins });
          broadcast({ t: 'crash_bets', bets: crashBetList() });
          break;
        }

        case 'crash_cashout': {
          const bet = crash.bets.get(c.uid);
          if (!bet || bet.cashedAt || crash.phase !== 'flying') return;
          bet.cashedAt = crash.mult;
          const payout = Math.floor(bet.amount * crash.mult);
          api.addCoins(c.uid, payout);
          api.recordWin(c.uid, payout - bet.amount, 'crash');
          send(ws, { t: 'balance', coins: api.getUser(c.uid).coins });
          send(ws, { t: 'crash_cashed', mult: crash.mult, payout });
          broadcast({ t: 'crash_bets', bets: crashBetList() });
          if (payout - bet.amount >= 5000) api.bigWin(c.nick, 'Crash', crash.mult, payout);
          break;
        }

        case 'pvp_create': {
          const amount = Math.floor(Number(m.amount));
          const res = createRoom(c, amount);
          if (res.error) send(ws, { t: 'toast', message: res.error });
          else send(ws, { t: 'balance', coins: api.getUser(c.uid).coins });
          break;
        }

        case 'pvp_join': {
          const res = joinRoom(c, m.id);
          if (res.error) send(ws, { t: 'toast', message: res.error });
          else send(ws, { t: 'balance', coins: api.getUser(c.uid).coins });
          break;
        }

        default: break;
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      broadcast({ t: 'presence', ...presence() });
    });
  });

  startRound();

  return {
    pushChat,
    bigWin: (nick, game, mult, payout) => {
      pushChat('Крупный выигрыш', `${nick} сорвал ${payout} монет в ${game} (x${mult})`, 'win');
    },
  };
}

module.exports = { init };
