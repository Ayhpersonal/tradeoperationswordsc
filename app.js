'use strict';

// ===== 設定 =====
const CSV_URL = 'words.csv';
const STATS_KEY = 'wordbook.stats.v1';
const SETTINGS_KEY = 'wordbook.settings.v1';

// ===== 状態 =====
let words = [];                 // {en, ja, tag}
let stats = loadJSON(STATS_KEY, {});   // en -> {c, w, streak, last}
let settings = Object.assign({ mode: 'card', range: 'all', count: '10', tag: '', speak: 'on' },
                             loadJSON(SETTINGS_KEY, {}));
let quiz = null;                // {items, i, wrong:[], correct}

const $ = (id) => document.getElementById(id);

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}
function saveStats() { localStorage.setItem(STATS_KEY, JSON.stringify(stats)); }
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }

// ===== CSV読み込み =====
// Excelで保存した Shift-JIS と UTF-8 のどちらでも読めるようにする
function decode(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('shift_jis').decode(buf); }
}

function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

async function loadWords() {
  const res = await fetch(CSV_URL, { cache: 'no-cache' });
  if (!res.ok) throw new Error('words.csv を読み込めませんでした');
  const rows = parseCSV(decode(await res.arrayBuffer()));
  const head = (rows[0]?.[0] || '').trim().toLowerCase();
  if (head === '英語' || head === 'english') rows.shift();

  const seen = new Set();
  return rows
    .map(r => ({ en: (r[0] || '').trim(), ja: (r[1] || '').trim(), tag: (r[2] || '').trim() }))
    .filter(w => w.en && w.ja && !seen.has(w.en) && seen.add(w.en));
}

// ===== 出題対象の絞り込みと重み付きランダム =====
function isWeak(s) { return s && s.last === 0; }

function pool() {
  let list = words;
  if (settings.tag) list = list.filter(w => w.tag === settings.tag);
  if (settings.range === 'weak') list = list.filter(w => isWeak(stats[w.en]));
  if (settings.range === 'new') list = list.filter(w => !stats[w.en]);
  return list;
}

// 間違えた単語ほど出やすく、連続正解している単語ほど出にくくする
function weight(w) {
  const s = stats[w.en];
  if (!s) return 2;
  if (s.last === 0) return 4 + Math.min(s.w, 4);
  return 1 / (1 + s.streak);
}

// 重み付きの非復元抽出（同じ単語は1回のテストで重複しない）
function pickRandom(list, n) {
  return list
    .map(w => ({ w, k: Math.pow(Math.random(), 1 / weight(w)) }))
    .sort((a, b) => b.k - a.k)
    .slice(0, n)
    .map(x => x.w);
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ===== 読み上げ（iPhone内蔵の英語音声を使う） =====
const synth = window.speechSynthesis;
let enVoice = null;

function pickVoice() {
  if (!synth) return;
  const voices = synth.getVoices().filter(v => /^en[-_]/i.test(v.lang));
  enVoice =
    voices.find(v => /en[-_]US/i.test(v.lang) && v.localService) ||
    voices.find(v => /en[-_]US/i.test(v.lang)) ||
    voices[0] || null;
}
if (synth) {
  pickVoice();
  synth.addEventListener?.('voiceschanged', pickVoice);
}

// 単語として読む略語（それ以外の大文字略語は1文字ずつ読む）
const WORD_ACRONYMS = new Set(['GATT', 'IATA']);

// 表示用の英語を、読み上げやすい形に整える
//   "Bill of Lading (B/L)" → "Bill of Lading, B L"
//   "FOB" → "F O B"
function speechText(en) {
  return en
    .replace(/[~〜～]/g, ' ')                 // 熟語の「~」は読まない
    .replace(/\s*\(/g, ', ').replace(/\)/g, '')
    .replace(/\//g, ' ')
    .replace(/\b[A-Z]{2,6}\b/g, m => WORD_ACRONYMS.has(m) ? m : m.split('').join(' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function speak(en) {
  if (!synth) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(speechText(en));
  u.lang = 'en-US';
  if (enVoice) u.voice = enVoice;
  u.rate = 0.9;
  const btn = $('btn-speak');
  u.onstart = () => btn.classList.add('playing');
  u.onend = u.onerror = () => btn.classList.remove('playing');
  synth.speak(u);
}

// ===== 画面切り替え =====
function show(name) {
  for (const s of ['start', 'quiz', 'result']) $('screen-' + s).hidden = s !== name;
  window.scrollTo(0, 0);
}

// ===== スタート画面 =====
function renderStart() {
  document.querySelectorAll('.seg').forEach(seg => {
    seg.querySelectorAll('button').forEach(b =>
      b.classList.toggle('on', b.dataset.value === settings[seg.dataset.name]));
  });

  const tags = [...new Set(words.map(w => w.tag).filter(Boolean))];
  const sel = $('tag-select');
  sel.hidden = tags.length < 2;
  if (tags.length >= 2) {
    sel.innerHTML = '<option value="">すべてのタグ</option>' +
      tags.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    sel.value = tags.includes(settings.tag) ? settings.tag : '';
  }
  if (!tags.includes(settings.tag)) settings.tag = '';

  const n = pool().length;
  $('word-count').textContent = `全 ${words.length} 語`;
  $('btn-start').disabled = n === 0;
  $('range-note').textContent = n === 0
    ? (settings.range === 'weak' ? '苦手な単語はまだありません' : '対象の単語がありません')
    : `対象 ${n} 語`;

  const seenN = words.filter(w => stats[w.en]).length;
  const weakN = words.filter(w => isWeak(stats[w.en])).length;
  const masteredN = words.filter(w => stats[w.en]?.streak >= 3).length;
  $('stats').innerHTML =
    stat(seenN, '出題済み') + stat(weakN, '苦手') + stat(masteredN, '定着（3連続正解）');
}
const stat = (n, label) => `<div class="stat"><b>${n}</b><span>${label}</span></div>`;

function esc(s) {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

document.querySelectorAll('.seg').forEach(seg => {
  seg.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    settings[seg.dataset.name] = b.dataset.value;
    saveSettings();
    renderStart();
  });
});
$('tag-select').addEventListener('change', e => { settings.tag = e.target.value; saveSettings(); renderStart(); });

$('btn-start').addEventListener('click', () => {
  const list = pool();
  const n = settings.count === '0' ? list.length : Math.min(+settings.count, list.length);
  startQuiz(pickRandom(list, n));
});

$('btn-reset').addEventListener('click', () => {
  if (!confirm('これまでの成績をすべて消去します。よろしいですか？')) return;
  stats = {};
  saveStats();
  renderStart();
});

// ===== 出題 =====
function startQuiz(items) {
  quiz = { items, i: 0, wrong: [], correct: 0, answered: false };
  show('quiz');
  renderQuestion();
}

function renderQuestion() {
  const w = quiz.items[quiz.i];
  const total = quiz.items.length;
  quiz.answered = false;

  $('progress-text').textContent = `${quiz.i + 1} / ${total}`;
  $('progress-bar').style.width = `${(quiz.i / total) * 100}%`;
  // タグが1種類しかないときは表示しない
  $('q-tag').textContent = new Set(words.map(x => x.tag)).size > 1 ? w.tag : '';
  $('q-en').textContent = w.en;
  $('q-ja').textContent = w.ja;
  $('q-ja').hidden = true;
  $('card').className = 'card';
  $('btn-next').hidden = true;

  const isCard = settings.mode === 'card';
  $('q-hint').hidden = !isCard;
  $('q-hint').textContent = 'タップして答えを見る';
  $('card-actions').hidden = true;
  $('choices').hidden = isCard;
  if (!isCard) renderChoices(w);
  if (settings.speak === 'on') speak(w.en);
}

$('btn-speak').hidden = !synth;
$('btn-speak').addEventListener('click', e => {
  e.stopPropagation();          // カードのタップ（答えを表示）と区別する
  speak(quiz.items[quiz.i].en);
});

// --- カード式 ---
function reveal() {
  if (settings.mode !== 'card' || quiz.answered) return;
  if (!$('q-ja').hidden) return;
  $('q-ja').hidden = false;
  $('q-hint').textContent = '左右スワイプでも答えられます';
  $('card-actions').hidden = false;
}
$('card').addEventListener('click', reveal);
$('btn-ok').addEventListener('click', () => answer(true));
$('btn-ng').addEventListener('click', () => answer(false));

// スワイプ：右＝覚えた、左＝まだ
let touchX = null;
$('card').addEventListener('touchstart', e => { touchX = e.touches[0].clientX; }, { passive: true });
$('card').addEventListener('touchend', e => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (settings.mode !== 'card' || $('q-ja').hidden || Math.abs(dx) < 60) return;
  $('card').classList.add(dx > 0 ? 'swipe-right' : 'swipe-left');
  setTimeout(() => answer(dx > 0), 150);
});

// --- 4択 ---
function renderChoices(w) {
  // 正解と同じ訳の単語（例：Client と Customer）は選択肢から除く
  let others = words.filter(x => x.ja !== w.ja);
  const sameTag = others.filter(x => x.tag === w.tag);
  if (sameTag.length >= 3) others = sameTag;
  const uniq = [...new Map(shuffle(others.slice()).map(x => [x.ja, x])).values()];
  const options = shuffle([w, ...uniq.slice(0, 3)]);

  const box = $('choices');
  box.innerHTML = '';
  for (const o of options) {
    const b = document.createElement('button');
    b.textContent = o.ja;
    b.addEventListener('click', () => {
      if (quiz.answered) return;
      const ok = o.ja === w.ja;
      box.querySelectorAll('button').forEach(btn => {
        btn.disabled = true;
        if (btn.textContent === w.ja) btn.classList.add('correct');
      });
      if (!ok) b.classList.add('wrong');
      record(w, ok);
      quiz.answered = true;
      $('btn-next').hidden = false;
      $('btn-next').textContent = quiz.i + 1 < quiz.items.length ? '次へ' : '結果を見る';
    });
    box.appendChild(b);
  }
}
$('btn-next').addEventListener('click', next);

// --- 共通 ---
function record(w, ok) {
  const s = stats[w.en] || { c: 0, w: 0, streak: 0, last: null };
  if (ok) { s.c++; s.streak++; s.last = 1; quiz.correct++; }
  else { s.w++; s.streak = 0; s.last = 0; quiz.wrong.push(w); }
  stats[w.en] = s;
  saveStats();
}

function answer(ok) {
  if (quiz.answered) return;
  quiz.answered = true;
  record(quiz.items[quiz.i], ok);
  next();
}

function next() {
  quiz.i++;
  if (quiz.i < quiz.items.length) renderQuestion();
  else renderResult();
}

$('btn-quit').addEventListener('click', () => {
  if (quiz.i > 0 && confirm('ここまでの結果を表示しますか？\n（キャンセルでトップへ戻ります）')) {
    quiz.items = quiz.items.slice(0, quiz.i);
    renderResult();
  } else {
    renderStart();
    show('start');
  }
});

// ===== 結果 =====
function renderResult() {
  const total = quiz.items.length;
  const pct = total ? Math.round(quiz.correct / total * 100) : 0;
  $('r-score').textContent = `${pct}%`;
  $('r-detail').textContent = `${total} 問中 ${quiz.correct} 問正解`;
  $('r-wrong').innerHTML = quiz.wrong.length
    ? `<div class="wrong-list"><h2>間違えた単語（${quiz.wrong.length}）</h2>` +
      quiz.wrong.map(w => `<div class="wrong-item" data-en="${esc(w.en)}"><b>${esc(w.en)}</b><span>${esc(w.ja)}</span></div>`).join('') +
      '</div>'
    : '';
  $('btn-retry-wrong').hidden = quiz.wrong.length === 0;
  show('result');
}

// 結果画面の単語をタップすると発音を聞ける
$('r-wrong').addEventListener('click', e => {
  const item = e.target.closest('.wrong-item');
  if (item) speak(item.dataset.en);
});

$('btn-retry-wrong').addEventListener('click', () => startQuiz(shuffle(quiz.wrong.slice())));
$('btn-home').addEventListener('click', () => { renderStart(); show('start'); });

// ===== 起動 =====
(async () => {
  try {
    words = await loadWords();
    renderStart();
  } catch (e) {
    $('word-count').textContent = e.message;
  }
})();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js');
}
