'use strict';
/**
 * Игровое ядро CountryWars.
 * Весь RNG — серверный (crypto). Клиент только отправляет ставку и параметры.
 * Каждая игра возвращает { payout, detail } где payout — сколько монет вернулось игроку.
 */
const crypto = require('crypto');

const ri = (n) => crypto.randomInt(0, n);
const rf = () => crypto.randomBytes(4).readUInt32BE(0) / 4294967296;
const pick = (arr) => arr[ri(arr.length)];
const round2 = (x) => Math.round(x * 100) / 100;

function weighted(list) {
  const total = list.reduce((s, it) => s + it.w, 0);
  let r = rf() * total;
  for (const it of list) { r -= it.w; if (r <= 0) return it; }
  return list[list.length - 1];
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = ri(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function comb(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

/* ================================ СЛОТЫ ================================== */
const SLOT_SYMBOLS = [
  { k: 'CH', w: 30 },   // вишня
  { k: 'LM', w: 26 },   // лимон
  { k: 'BL', w: 20 },   // колокол
  { k: 'ST', w: 12 },   // звезда
  { k: 'DM', w: 8 },    // алмаз
  { k: 'SV', w: 4 },    // семёрка
];
const SLOT_PAY3 = { CH: 4.25, LM: 8.5, BL: 22.2, ST: 112, DM: 373, SV: 1400 };
const SLOT_PAY2 = { CH: 0.2, LM: 0.25, BL: 0.3, ST: 0.45, DM: 0.75, SV: 1.5 };
const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 4, 8], [2, 4, 6],
];

function slots(bet) {
  const grid = [];
  for (let i = 0; i < 9; i++) grid.push(weighted(SLOT_SYMBOLS).k);
  const perLine = bet / LINES.length;
  let mult = 0;
  const wins = [];
  for (const line of LINES) {
    const [a, b, c] = line.map((i) => grid[i]);
    if (a === b && b === c) {
      mult += SLOT_PAY3[a];
      wins.push({ line, mult: SLOT_PAY3[a], sym: a });
    } else if (a === b) {
      mult += SLOT_PAY2[a];
      wins.push({ line, mult: SLOT_PAY2[a], sym: a });
    }
  }
  const payout = round2(perLine * mult);
  return { payout, detail: { grid, lines: wins, mult: round2(mult) } };
}

/* =============================== РУЛЕТКА ================================= */
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

const ROULETTE_TYPES = new Set(['number', 'red', 'black', 'even', 'odd', 'low', 'high', 'dozen', 'column']);

/** множитель выплаты (включая возврат ставки) для конкретного исхода */
function rouletteResolve(type, value, n) {
  switch (type) {
    case 'number': return n === Number(value) ? 36 : 0;
    case 'red': return n !== 0 && RED.has(n) ? 2 : 0;
    case 'black': return n !== 0 && !RED.has(n) ? 2 : 0;
    case 'even': return n !== 0 && n % 2 === 0 ? 2 : 0;
    case 'odd': return n !== 0 && n % 2 === 1 ? 2 : 0;
    case 'low': return n >= 1 && n <= 18 ? 2 : 0;
    case 'high': return n >= 19 && n <= 36 ? 2 : 0;
    case 'dozen': return n !== 0 && Math.ceil(n / 12) === Number(value) ? 3 : 0;
    case 'column': return n !== 0 && ((n - 1) % 3) + 1 === Number(value) ? 3 : 0;
    default: return 0;
  }
}

function roulette(bet, type, value) {
  if (!ROULETTE_TYPES.has(type)) throw new Error('bad roulette bet');
  const n = ri(37);
  const mult = rouletteResolve(type, value, n);
  return { payout: round2(bet * mult), detail: { number: n, red: RED.has(n), mult, hit: mult > 0 } };
}

/* ================================ КОСТИ ================================== */
function dice(bet, target, dir) {
  const t = Math.min(98, Math.max(2, Number(target) || 50));
  const roll = Math.floor(rf() * 10000) / 100;
  const over = dir !== 'under';
  const chance = over ? 100 - t : t;
  const mult = round2(99 / chance);
  const win = over ? roll > t : roll < t;
  return { payout: win ? round2(bet * mult) : 0, detail: { roll, target: t, dir: over ? 'over' : 'under', mult, win } };
}

/* =============================== ПЛИНКО ================================== */
const PLINKO = {
  8: {
    low: [5.6, 2.1, 1.1, 1, 0.5, 1, 1.1, 2.1, 5.6],
    medium: [13, 3, 1.3, 0.7, 0.4, 0.7, 1.3, 3, 13],
    high: [29, 4, 1.5, 0.3, 0.2, 0.3, 1.5, 4, 29],
  },
  12: {
    low: [10, 3, 1.6, 1.4, 1.1, 1, 0.5, 1, 1.1, 1.4, 1.6, 3, 10],
    medium: [33, 11, 4, 2, 1.1, 0.6, 0.3, 0.6, 1.1, 2, 4, 11, 33],
    high: [170, 24, 8.1, 2, 0.7, 0.2, 0.2, 0.2, 0.7, 2, 8.1, 24, 170],
  },
  16: {
    low: [16, 9, 2, 1.4, 1.4, 1.2, 1.1, 1, 0.5, 1, 1.1, 1.2, 1.4, 1.4, 2, 9, 16],
    medium: [110, 41, 10, 5, 3, 1.5, 1, 0.5, 0.3, 0.5, 1, 1.5, 3, 5, 10, 41, 110],
    high: [1000, 130, 26, 9, 4, 2, 0.2, 0.2, 0.2, 0.2, 0.2, 2, 4, 9, 26, 130, 1000],
  },
};

function plinko(bet, rows, risk) {
  rows = [8, 12, 16].includes(Number(rows)) ? Number(rows) : 12;
  risk = ['low', 'medium', 'high'].includes(risk) ? risk : 'medium';
  const table = PLINKO[rows][risk];
  let idx = 0;
  const path = [];
  for (let i = 0; i < rows; i++) {
    const right = rf() < 0.5;
    if (right) idx++;
    path.push(right ? 1 : 0);
  }
  const mult = table[idx];
  return { payout: round2(bet * mult), detail: { rows, risk, path, bucket: idx, mult } };
}

/* =============================== КОЛЕСО ================================== */
const WHEEL = [
  { m: 0, w: 44.55 }, { m: 0.5, w: 10 }, { m: 1, w: 14 }, { m: 1.5, w: 11 },
  { m: 2, w: 9 }, { m: 3, w: 5.5 }, { m: 5, w: 2.2 }, { m: 10, w: 0.6 }, { m: 25, w: 0.25 },
];

function wheel(bet) {
  const seg = weighted(WHEEL);
  return { payout: round2(bet * seg.m), detail: { mult: seg.m } };
}

/* ================================ КЕНО =================================== */
const KENO_PAY = {
  1: [0, 3.5],
  2: [0, 1.3, 4],
  3: [0, 1, 2.6, 20],
  4: [0, 0.5, 2, 7, 40],
  5: [0, 0, 1.5, 4, 15, 60],
  6: [0, 0, 1, 2, 8, 25, 100],
  7: [0, 0, 0.5, 1.5, 5, 15, 60, 200],
  8: [0, 0, 0.5, 1, 3, 10, 40, 150, 400],
  9: [0, 0, 0, 0.8, 2, 6, 20, 80, 300, 800],
  10: [0, 0, 0, 0.6, 1.5, 4, 12, 50, 200, 600, 1000],
};

function keno(bet, picks) {
  const clean = [...new Set((picks || []).map(Number).filter((n) => n >= 1 && n <= 80))].slice(0, 10);
  if (!clean.length) throw new Error('выберите числа');
  const pool = Array.from({ length: 80 }, (_, i) => i + 1);
  const drawn = shuffle(pool).slice(0, 20);
  const hits = clean.filter((n) => drawn.includes(n));
  const table = KENO_PAY[clean.length] || KENO_PAY[10];
  const mult = table[Math.min(hits.length, table.length - 1)] || 0;
  return { payout: round2(bet * mult), detail: { picks: clean, drawn: drawn.sort((a, b) => a - b), hits: hits.length, mult } };
}

/* =============================== ХАЙ-ЛОУ ================================= */
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

function drawCard() {
  const r = ri(13);
  return { rank: RANKS[r], value: r + 2, suit: ['♠', '♥', '♦', '♣'][ri(4)] };
}

function hilo(bet, guess) {
  const cur = drawCard();
  let next = drawCard();
  let guard = 0;
  while (next.value === cur.value && guard++ < 10) next = drawCard();
  const high = guess !== 'low';
  const win = high ? next.value > cur.value : next.value < cur.value;
  const mult = 1.95;
  return { payout: win ? round2(bet * mult) : 0, detail: { cur, next, guess: high ? 'high' : 'low', mult, win } };
}

/* =============================== МОНЕТКА ================================= */
function coinflip(bet, side) {
  const face = rf() < 0.5 ? 'heads' : 'tails';
  const win = face === (side === 'tails' ? 'tails' : 'heads');
  const mult = 1.96;
  return { payout: win ? round2(bet * mult) : 0, detail: { face, side: win ? face : (face === 'heads' ? 'tails' : 'heads'), mult, win } };
}

/* ================================ МИНЫ =================================== */
function minesMult(picks, mines) {
  if (picks <= 0) return 0;
  const fair = comb(25, picks) / comb(25 - mines, picks);
  return round2(0.96 * fair);
}

function minesLayout(mines) {
  const cells = Array.from({ length: 25 }, (_, i) => i);
  return shuffle(cells).slice(0, mines).sort((a, b) => a - b);
}

/* ============================== БЛЭКДЖЕК ================================= */
function newShoe() {
  const shoe = [];
  for (let d = 0; d < 6; d++) {
    for (const s of ['♠', '♥', '♦', '♣']) {
      for (const r of RANKS) shoe.push({ rank: r, suit: s, value: r === 'A' ? 11 : ['J', 'Q', 'K'].includes(r) ? 10 : Number(r) });
    }
  }
  return shuffle(shoe);
}

function handValue(cards) {
  let total = cards.reduce((s, c) => s + c.value, 0);
  let aces = cards.filter((c) => c.rank === 'A').length;
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}

module.exports = {
  slots, roulette, rouletteResolve, ROULETTE_TYPES, RED, dice, plinko, wheel, keno, hilo, coinflip,
  minesMult, minesLayout, newShoe, handValue, drawCard,
  PLINKO, KENO_PAY, SLOT_PAY3, SLOT_SYMBOLS, WHEEL, LINES,
  round2, ri, rf,
};
