// =====================================================================
// 전시 다이어리 · app.js
// 화면 동작 전체: 로그인, 전시 기록·검색, 연속 촬영 → 한 번에 등록, AI 해설,
// 내 감상(글·음성), 해설 듣기, 도슨트에게 묻기, 달력, 작품 모아 보기, 한 해 돌아보기.
// 빌드 없이 브라우저에서 바로 돈다 (ES 모듈).
// =====================================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  SUPABASE_URL, SUPABASE_KEY, BUCKET, MAX_RECORD_SEC,
  PHOTO_MAX_EDGE, PHOTO_QUALITY, UPLOAD_CONCURRENCY,
} from './config.js';

// ---------------------------------------------------------------------
// 0. 도구
// ---------------------------------------------------------------------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const tpl = (id) => document.getElementById(id).content.firstElementChild.cloneNode(true);
const sleep = (ms) => new Promise(ok => setTimeout(ok, ms));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));

function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const fmtDate = (s) => (s ? s.replaceAll('-', '.') : '');
const fmtSec = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const yearOf = (s) => (s ? parseInt(s.slice(0, 4), 10) : NaN);
const monthOf = (s) => (s ? parseInt(s.slice(5, 7), 10) : NaN);

function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.flush = (...a) => { clearTimeout(t); return fn(...a); };
  return d;
}

let toastTimer;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function confirmBox(text, okLabel = '지우기') {
  const dlg = $('#dlg-confirm');
  $('#dlg-confirm-text').textContent = text;
  $('#dlg-confirm-ok').textContent = okLabel;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(ok => dlg.addEventListener('close', () => ok(dlg.returnValue === 'ok'), { once: true }));
}

function starsInto(el, n) {
  el.replaceChildren();
  for (let i = 1; i <= 5; i++) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', i <= (n || 0) ? 'on' : 'off');
    const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', '#i-star');
    s.append(u);
    el.append(s);
  }
  el.setAttribute('aria-label', n ? `별점 ${n}점` : '별점 없음');
}

function geoCover(el, seed) {
  el.style.backgroundImage = '';
  el.dataset.tone = String(Math.abs(hash(seed)) % 4);
  if (!el.querySelector('.geo')) { const g = document.createElement('span'); g.className = 'geo'; el.append(g); }
}
function setCover(el, url, seed) {
  el.querySelector('.geo')?.remove();
  delete el.dataset.tone;
  if (url) el.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
  else geoCover(el, seed);
}
function hash(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

function errMsg(e) {
  const m = e?.message || String(e || '');
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(m)) return '인터넷 연결이 약해요. 신호가 잡히면 다시 해 주세요.';
  return m || '문제가 생겼어요.';
}

// ---------------------------------------------------------------------
// 1. Supabase
// ---------------------------------------------------------------------
const configured = SUPABASE_URL && !SUPABASE_URL.includes('YOUR-PROJECT') && SUPABASE_KEY && !SUPABASE_KEY.includes('YOUR_KEY');
const sb = configured
  ? createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } })
  : null;

const state = {
  user: null,
  exhibitions: [],       // 최근 관람일 순
  artworks: [],          // 생성 순
  currentEx: null,
  currentAw: null,
  calYear: new Date().getFullYear(),
  worksFilter: 'all',
  worksQuery: '',
  jobs: new Map(),       // artworkId → { state:'upload'|'explain'|'error', thumb }
  uploading: new Set(),  // 지금 올리는 중인 촬영본 id
  tray: [],              // 등록 전 촬영본 [{id, exId, work:Blob, label:Blob|null, createdAt}]
  authMode: 'login',
};

async function token() {
  const { data } = await sb.auth.getSession();
  const t = data?.session?.access_token;
  if (!t) throw new Error('로그인이 만료됐어요. 다시 로그인해 주세요.');
  return t;
}

async function api(path, { method = 'POST', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* 빈 응답 */ }
  if (!res.ok) {
    const e = new Error(data.error || (res.status === 404 ? '서버 함수를 찾을 수 없어요. Vercel 배포 주소에서 열어 주세요.' : `요청 실패 (${res.status})`));
    e.code = data.code; e.status = res.status;
    throw e;
  }
  return data;
}

// 서명된 주소 (1시간). 55분 동안 캐시한다.
const signedCache = new Map();
async function signedUrls(paths) {
  const now = Date.now();
  const need = [...new Set(paths.filter(p => p && !(signedCache.get(p)?.exp > now)))];
  for (let i = 0; i < need.length; i += 100) {
    const chunk = need.slice(i, i + 100);
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(chunk, 3600);
    if (error) { console.warn(error); continue; }
    data.forEach((d, k) => { if (d.signedUrl) signedCache.set(chunk[k], { url: d.signedUrl, exp: now + 55 * 60 * 1000 }); });
  }
  const out = {};
  paths.forEach(p => { if (p && signedCache.get(p)) out[p] = signedCache.get(p).url; });
  return out;
}
async function signedUrl(path) { return (await signedUrls([path]))[path] || ''; }

// ---------------------------------------------------------------------
// 2. 화면 이동 (안드로이드 뒤로 가기 버튼도 동작)
// ---------------------------------------------------------------------
const SCREENS = {
  login: '#screen-login', app: '#app', exhibition: '#screen-exhibition',
  camera: '#screen-camera', review: '#screen-review', artwork: '#screen-artwork', year: '#screen-year',
};
let current = null;
const stack = [];

function show(name) {
  if (current && current !== name) onLeave(current, name);
  Object.entries(SCREENS).forEach(([k, sel]) => { $(sel).hidden = k !== name; });
  current = name;
  window.scrollTo(0, 0);
  onEnter(name);
}
function go(name) {
  stack.push(current);
  history.pushState({ depth: stack.length }, '');
  show(name);
}
function replace(name) { show(name); }
function back() { if (stack.length) history.back(); else show(state.user ? 'app' : 'login'); }
window.addEventListener('popstate', () => {
  const prev = stack.pop();
  if ($('#sheet-exhibition').open) $('#sheet-exhibition').close();
  show(prev || (state.user ? 'app' : 'login'));
});
$$('[data-back]').forEach(b => b.addEventListener('click', back));

function onEnter(name) {
  if (name === 'app') renderApp();
  if (name === 'exhibition') renderExhibition();
  if (name === 'review') renderReview();
  if (name === 'camera') startCamera();
}
function onLeave(name) {
  if (name === 'camera') stopCamera();
  if (name === 'artwork') { Speech.stop(); Recorder.cancel(); saveAnswers.flush?.(); saveNote.flush?.(); }
}

// ---------------------------------------------------------------------
// 3. 로그인
// ---------------------------------------------------------------------
const AUTH_ERRORS = [
  [/Invalid login credentials/i, '이메일 또는 비밀번호가 맞지 않아요.'],
  [/User already registered|already been registered/i, '이미 가입한 이메일이에요. 로그인해 주세요.'],
  [/Password should be at least|weak.?password|Password should contain/i, '비밀번호가 너무 약해요. 더 길게 정해 주세요.'],
  [/Unable to validate email|invalid format|Email address .* is invalid/i, '이메일 형식을 확인해 주세요.'],
  [/Email not confirmed/i, '메일함에서 가입 확인을 먼저 눌러 주세요.'],
  [/Signups not allowed|signup is disabled/i, '지금은 새로 가입할 수 없어요.'],
  [/rate limit|too many/i, '잠시 뒤 다시 해 주세요.'],
];
const authMsg = (e) => (AUTH_ERRORS.find(([re]) => re.test(e?.message || ''))?.[1]) || errMsg(e);

function setAuthMode(mode) {
  state.authMode = mode;
  $$('[data-auth-mode]').forEach(b => {
    const on = b.dataset.authMode === mode;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-selected', on);
  });
  $('#login-submit').textContent = mode === 'signup' ? '가입하고 시작' : '로그인';
  $('#login-password').autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  $('#consent-row').hidden = mode !== 'signup';
  $('#pw-hint').textContent = mode === 'signup' ? '8자 이상, 다른 곳과 다르게' : '';
  $('#login-error').hidden = true;
}
$$('[data-auth-mode]').forEach(b => b.addEventListener('click', () => setAuthMode(b.dataset.authMode)));

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#login-email').value.trim();
  const password = $('#login-password').value;
  const errEl = $('#login-error');
  errEl.hidden = true;
  if (!sb) { errEl.textContent = 'config.js에 Supabase 주소와 publishable key를 넣어 주세요.'; errEl.hidden = false; return; }
  if (!email || !password) { errEl.textContent = '이메일과 비밀번호를 적어 주세요.'; errEl.hidden = false; return; }
  if (state.authMode === 'signup') {
    if (password.length < 8) { errEl.textContent = '비밀번호는 8자 이상으로 정해 주세요.'; errEl.hidden = false; return; }
    if (password.toLowerCase().includes(email.split('@')[0].toLowerCase()) || /^(\d)\1+$|^(12345678|password|qwerty)/i.test(password)) {
      errEl.textContent = '너무 쉬운 비밀번호예요. 다른 비밀번호로 정해 주세요.'; errEl.hidden = false; return;
    }
    if (!$('#login-consent').checked) { errEl.textContent = 'AI 전송 안내에 동의해야 가입할 수 있어요.'; errEl.hidden = false; return; }
  }

  const btn = $('#login-submit');
  btn.disabled = true;
  try {
    if (state.authMode === 'signup') {
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) throw error;
      if (!data.session) { errEl.textContent = '가입했어요. 메일함에서 확인 링크를 누른 뒤 로그인해 주세요.'; errEl.hidden = false; setAuthMode('login'); return; }
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
  } catch (err) {
    errEl.textContent = authMsg(err);
    errEl.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

// 계정: 오늘 사용량, 로그아웃, 계정 삭제
const acct = $('#sheet-account');
$$('[data-close]', acct).forEach(b => b.addEventListener('click', () => acct.close()));
acct.addEventListener('click', (e) => { if (e.target === acct) acct.close(); });
$('#btn-account').addEventListener('click', async () => {
  $('#acct-email').textContent = state.user?.email || '';
  $('#acct-usage').textContent = '…';
  acct.querySelector('details').open = false;
  acct.showModal();
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // 한국 날짜
  const { data } = await sb.from('ai_usage').select('count').eq('day', today).maybeSingle();
  $('#acct-usage').textContent = `${data?.count || 0}회`;
});
$('#acct-logout').addEventListener('click', async () => {
  const pending = Tray.count();
  acct.close();
  const ok = await confirmBox(`로그아웃할까요?${pending ? `\n(등록 안 된 사진 ${pending}점은 이 휴대폰에 남아 있어요)` : ''}`, '로그아웃');
  if (ok) await sb.auth.signOut();
});
$('#acct-delete').addEventListener('click', async () => {
  acct.close();
  if (!(await confirmBox('정말 계정을 삭제할까요?\n모든 전시·작품·사진·녹음이 지워져요.', '삭제'))) return;
  if (!(await confirmBox('마지막 확인이에요. 되돌릴 수 없어요.', '영구 삭제'))) return;
  toast('지우는 중이에요…', 8000);
  try {
    // 1) 내 폴더의 파일 전부 (기록에 없는 파일까지 목록으로 찾는다)
    const uid = state.user.id;
    const paths = new Set(state.artworks.flatMap(artworkFiles));
    const { data: folders } = await sb.storage.from(BUCKET).list(uid, { limit: 1000 });
    for (const f of folders || []) {
      const { data: inner } = await sb.storage.from(BUCKET).list(`${uid}/${f.name}`, { limit: 1000 });
      (inner || []).forEach(x => x.id && paths.add(`${uid}/${f.name}/${x.name}`));
    }
    await removeFiles([...paths]);
    // 2) 계정 행 삭제 → 전시·작품·사용량은 CASCADE
    const { error } = await sb.rpc('delete_my_account');
    if (error) throw error;
    // 3) 이 휴대폰의 보관함
    for (const t of state.tray.slice()) await Tray.remove(t.id);
    await sb.auth.signOut({ scope: 'local' }).catch(() => {}); // 서버의 사용자는 이미 없다
    toast('계정을 삭제했어요.');
  } catch (e) {
    toast('삭제하지 못했어요: ' + errMsg(e), 5000);
  }
});

async function onSignedIn(user) {
  const changed = state.user?.id !== user.id;
  state.user = user;
  if (!changed && current && current !== 'login') return;
  stack.length = 0;
  state.exhibitions = []; state.artworks = [];
  show('app');
  await Promise.all([loadAll(), Tray.load()]);
  renderApp();
}
function onSignedOut() {
  state.user = null;
  state.exhibitions = []; state.artworks = []; state.tray = [];
  signedCache.clear();
  stack.length = 0;
  setAuthMode('login');
  show('login');
}

// ---------------------------------------------------------------------
// 4. 데이터 읽기·쓰기
// ---------------------------------------------------------------------
async function loadAll() {
  const [ex, aw] = await Promise.all([
    sb.from('exhibitions').select('*').order('visited_on', { ascending: false }).order('created_at', { ascending: false }),
    sb.from('artworks').select('*').order('created_at', { ascending: true }),
  ]);
  if (ex.error) { toast(ex.error.message.includes('does not exist') ? 'DB 표가 없어요. SQL(01_tables.sql)을 먼저 실행해 주세요.' : errMsg(ex.error), 5000); return; }
  if (aw.error) { toast(errMsg(aw.error)); return; }
  state.exhibitions = ex.data;
  state.artworks = aw.data;
}

const exById = (id) => state.exhibitions.find(e => e.id === id);
const awById = (id) => state.artworks.find(a => a.id === id);
const worksOf = (exId) => state.artworks.filter(a => a.exhibition_id === exId);

function displayTitle(a) { return a.my_title || a.ai?.title || ''; }
function displayArtist(a) { return a.my_artist || a.ai?.artist || ''; }

async function updateArtwork(id, patch) {
  const a = awById(id);
  if (a) Object.assign(a, patch);
  const { error } = await sb.from('artworks').update(patch).eq('id', id);
  if (error) { toast('저장하지 못했어요: ' + errMsg(error)); throw error; }
}

function artworkFiles(a) {
  const paths = [a.photo_path, a.label_path];
  (a.answers || []).forEach(x => x?.audio && paths.push(x.audio));
  return paths.filter(Boolean);
}
async function removeFiles(paths) {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
    if (error) console.warn('remove', error);
  }
  paths.forEach(p => signedCache.delete(p));
}

// ---------------------------------------------------------------------
// 5. 촬영본 보관함 (IndexedDB) — 데이터가 약하거나 앱을 닫아도 남는다
// ---------------------------------------------------------------------
const Tray = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((ok, no) => {
    try {
      const r = indexedDB.open('exhibit-diary', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('tray', { keyPath: 'id' });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    } catch (e) { no(e); }
  }));
  const tx = async (mode, fn) => {
    try {
      const db = await open();
      return await new Promise((ok, no) => {
        const t = db.transaction('tray', mode);
        const req = fn(t.objectStore('tray'));
        t.oncomplete = () => ok(req?.result);
        t.onerror = () => no(t.error);
      });
    } catch (e) { console.warn('IndexedDB', e); return undefined; }
  };
  return {
    async load() {
      const all = (await tx('readonly', s => s.getAll())) || [];
      state.tray = all.filter(x => x.uid === state.user?.id).sort((a, b) => a.createdAt - b.createdAt);
    },
    of(exId) { return state.tray.filter(x => x.exId === exId && !state.uploading.has(x.id)); },
    count() { return state.tray.filter(x => !state.uploading.has(x.id)).length; },
    async put(item) {
      item.uid = state.user.id;
      const i = state.tray.findIndex(x => x.id === item.id);
      if (i >= 0) state.tray[i] = item; else state.tray.push(item);
      await tx('readwrite', s => s.put(item));
    },
    async remove(id) {
      state.tray = state.tray.filter(x => x.id !== id);
      await tx('readwrite', s => s.delete(id));
    },
  };
})();

// ---------------------------------------------------------------------
// 6. 메인: 탭 3개
// ---------------------------------------------------------------------
let currentTab = 'exhibitions';
$$('[data-tab]').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
function switchTab(tab) {
  currentTab = tab;
  $$('[data-tab]').forEach(x => x.classList.toggle('is-on', x.dataset.tab === tab));
  ['exhibitions', 'calendar', 'works'].forEach(v => { $('#view-' + v).hidden = v !== tab; });
  $('#topbar-title').textContent = $('#view-' + tab).dataset.title;
  $('#fab-add-exhibition').hidden = tab !== 'exhibitions';
  window.scrollTo(0, 0);
  renderApp();
}

function renderApp() {
  if (current !== 'app') return;
  if (currentTab === 'exhibitions') renderExhibitionList();
  if (currentTab === 'calendar') renderCalendar();
  if (currentTab === 'works') renderWorks();
}

async function renderExhibitionList() {
  const y = new Date().getFullYear();
  $('#ex-count-year').textContent = state.exhibitions.filter(e => yearOf(e.visited_on) === y).length;
  $('#ex-count-works').textContent = state.artworks.length;
  $('#pending-banner').hidden = !Tray.count();
  $('#pending-count').textContent = Tray.count();

  const list = $('#exhibition-list');
  list.replaceChildren();
  $('#ex-empty').hidden = state.exhibitions.length > 0;

  const firstPhoto = {}; // 좋아요한 작품 우선, 없으면 첫 작품
  state.artworks.forEach(a => {
    const cur = firstPhoto[a.exhibition_id];
    if (!cur || (a.favorite && !cur.favorite)) firstPhoto[a.exhibition_id] = a;
  });
  const urls = await signedUrls(Object.values(firstPhoto).map(a => a.photo_path));

  state.exhibitions.forEach(e => {
    const li = tpl('tpl-ex-card');
    const n = worksOf(e.id).length;
    const cover = $('.ex-card-cover', li);
    setCover(cover, e.poster_url || urls[firstPhoto[e.id]?.photo_path], e.id);
    $('.ex-card-date', li).textContent = fmtDate(e.visited_on);
    $('.ex-card-title', li).textContent = e.title;
    $('.ex-card-venue', li).textContent = e.venue || '장소 미기록';
    starsInto($('.stars', li), e.rating);
    $('.ex-card-count', li).textContent = `작품 ${n}`;
    $('.ex-card-btn', li).addEventListener('click', () => openExhibition(e.id));
    list.append(li);
  });
}

$('#btn-pending-open').addEventListener('click', () => {
  const first = state.tray.find(x => !state.uploading.has(x.id));
  if (!first) return;
  if (!exById(first.exId)) { toast('이 사진의 전시가 지워졌어요.'); return; }
  state.currentEx = exById(first.exId);
  go('exhibition');
  go('review');
});

// ---------------------------------------------------------------------
// 7. 전시 추가·수정 시트 (+ 전시 검색)
// ---------------------------------------------------------------------
const sheet = $('#sheet-exhibition');
let editingId = null;
let rating = 0;

function setRating(n) {
  rating = n;
  $$('#f-rating button').forEach(b => {
    const on = +b.dataset.star <= n;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', +b.dataset.star === n);
  });
}
$$('#f-rating button').forEach(b => b.addEventListener('click', () => setRating(rating === +b.dataset.star ? 0 : +b.dataset.star)));

function fillPicked(item) {
  $('#f-source').value = item?.source || 'manual';
  $('#f-external-id').value = item?.external_id || '';
  $('#f-poster').value = item?.poster_url || '';
  $('#f-homepage').value = item?.homepage || '';
  $('#f-period-start').value = item?.period_start || '';
  $('#f-period-end').value = item?.period_end || '';
  const box = $('#f-picked');
  if (!item || item.source === 'manual') { box.hidden = true; return; }
  box.hidden = false;
  const p = $('#f-picked-poster');
  p.style.backgroundImage = item.poster_url ? `url("${item.poster_url.replace(/"/g, '%22')}")` : '';
  $('#f-picked-source').textContent = { seoul: '서울시 문화행사 정보', kcisa: '한눈에보는문화정보', web: '웹 검색 결과 · 내용을 꼭 확인해 주세요' }[item.source] || '';
  $('#f-picked-period').textContent = item.period_start || item.period_end
    ? `전시 기간 ${fmtDate(item.period_start) || '?'} – ${fmtDate(item.period_end) || '?'}` : '전시 기간 정보 없음';
}

function openExhibitionSheet(ex = null) {
  editingId = ex?.id || null;
  $('#sheet-ex-title').textContent = ex ? '전시 수정' : '전시 기록';
  $('#f-title').value = ex?.title || '';
  $('#f-venue').value = ex?.venue || '';
  $('#f-date').value = ex?.visited_on || todayLocal();
  $('#f-memo').value = ex?.memo || '';
  setRating(ex?.rating || 0);
  fillPicked(ex && ex.source !== 'manual' ? ex : null);
  $('#ex-search-input').value = '';
  $('#ex-search-results').replaceChildren();
  $('#ex-search-web').hidden = true;
  $('#ex-search-status').textContent = '서울시·전국 공공 전시 정보에서 찾아요.';
  $('#ex-search-box').hidden = !!ex;
  sheet.showModal();
  if (!ex) setTimeout(() => $('#ex-search-input').focus(), 250);
}
$('#fab-add-exhibition').addEventListener('click', () => openExhibitionSheet());
$$('[data-close]', sheet).forEach(b => b.addEventListener('click', () => sheet.close()));
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
$('#f-picked-clear').addEventListener('click', () => fillPicked(null));

let searchSeq = 0;
async function runSearch(mode = 'public') {
  const q = $('#ex-search-input').value.trim();
  const status = $('#ex-search-status');
  const ul = $('#ex-search-results');
  if (q.length < 2) { ul.replaceChildren(); $('#ex-search-web').hidden = true; status.textContent = '서울시·전국 공공 전시 정보에서 찾아요.'; return; }
  const seq = ++searchSeq;
  status.textContent = mode === 'web' ? '웹에서 찾는 중… (10초쯤 걸려요)' : '찾는 중…';
  try {
    const data = await api(`/api/exhibitions?q=${encodeURIComponent(q)}${mode === 'web' ? '&mode=web' : ''}`, { method: 'GET' });
    if (seq !== searchSeq) return;
    ul.replaceChildren();
    data.items.forEach(item => {
      const li = tpl('tpl-search-item');
      const poster = $('.result-poster', li);
      if (item.poster_url) poster.style.backgroundImage = `url("${item.poster_url.replace(/"/g, '%22')}")`;
      $('.result-title', li).textContent = item.title;
      $('.result-meta', li).textContent = [item.venue, item.period_start || item.period_end ? `${fmtDate(item.period_start)} – ${fmtDate(item.period_end)}` : ''].filter(Boolean).join(' · ');
      $('.result-source', li).textContent = { seoul: '서울시 문화행사 정보', kcisa: '한눈에보는문화정보', web: '웹 검색 · 확인 필요' }[item.source] + (item.category && item.source !== 'web' ? ` · ${item.category}` : '');
      $('.result', li).addEventListener('click', () => {
        $('#f-title').value = item.title;
        if (item.venue) $('#f-venue').value = item.venue;
        fillPicked(item);
        ul.replaceChildren();
        status.textContent = '채웠어요. 관람일과 별점을 확인하고 저장하세요.';
        $('#ex-search-web').hidden = true;
      });
      ul.append(li);
    });
    const s = data.sources || {};
    const noKeys = s.seoul === 'no_key' && s.kcisa === 'no_key';
    status.textContent = data.items.length
      ? `${data.items.length}건 찾았어요. 맞는 전시를 누르세요.`
      : mode === 'web' ? '웹에서도 못 찾았어요. 직접 입력해 주세요.'
        : noKeys ? '공공 전시 API 키가 아직 없어요. 웹에서 찾거나 직접 입력해 주세요.' : '공공 정보에 없어요. 웹에서 찾거나 직접 입력해 주세요.';
    $('#ex-search-web').hidden = mode === 'web';
  } catch (e) {
    if (seq !== searchSeq) return;
    status.textContent = errMsg(e);
    $('#ex-search-web').hidden = mode === 'web';
  }
}
const searchDebounced = debounce(() => runSearch('public'), 450);
$('#ex-search-input').addEventListener('input', searchDebounced);
$('#ex-search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchDebounced.flush(); } });
$('#ex-search-web').addEventListener('click', () => runSearch('web'));

$('#exhibition-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#f-title').value.trim();
  if (!title) { toast('전시명을 적어 주세요.'); $('#f-title').focus(); return; }
  const row = {
    title,
    venue: $('#f-venue').value.trim() || null,
    visited_on: $('#f-date').value || todayLocal(),
    rating: rating || null,
    memo: $('#f-memo').value.trim() || null,
    source: $('#f-source').value || 'manual',
    external_id: $('#f-external-id').value || null,
    poster_url: $('#f-poster').value || null,
    homepage: $('#f-homepage').value || null,
    period_start: $('#f-period-start').value || null,
    period_end: $('#f-period-end').value || null,
  };
  const btn = $('#f-submit');
  btn.disabled = true;
  try {
    if (editingId) {
      const { data, error } = await sb.from('exhibitions').update(row).eq('id', editingId).select().single();
      if (error) throw error;
      Object.assign(exById(editingId), data);
      state.currentEx = exById(editingId);
    } else {
      const { data, error } = await sb.from('exhibitions').insert(row).select().single();
      if (error) throw error;
      state.exhibitions.unshift(data);
      state.exhibitions.sort((a, b) => b.visited_on.localeCompare(a.visited_on) || b.created_at.localeCompare(a.created_at));
      state.currentEx = data;
    }
    sheet.close();
    if (editingId) { renderExhibition(); toast('고쳤어요.'); }
    else { go('exhibition'); toast('기록했어요. 마음에 드는 작품을 찍어 보세요.'); }
  } catch (err) {
    toast('저장하지 못했어요: ' + errMsg(err));
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------
// 8. 전시 상세
// ---------------------------------------------------------------------
function openExhibition(id) {
  state.currentEx = exById(id);
  if (state.currentEx) go('exhibition');
}

function photoItem({ url, caption, fav, badge, onClick }) {
  const li = tpl('tpl-photo');
  const img = $('img', li);
  if (url) img.src = url; else img.removeAttribute('src');
  img.alt = caption || '작품 사진';
  $('.photo-cap', li).textContent = caption || '';
  $('.photo-fav', li).hidden = !fav;
  if (badge) { $('.photo-state', li).hidden = false; $('.photo-state', li).textContent = badge; }
  $('.photo-btn', li).addEventListener('click', onClick);
  return li;
}

async function renderExhibition() {
  const e = state.currentEx;
  if (!e || current !== 'exhibition') return;
  const works = worksOf(e.id);
  const urls = await signedUrls(works.map(a => a.photo_path));

  setCover($('#ex-cover'), e.poster_url || urls[works.find(a => a.favorite)?.photo_path || works[0]?.photo_path], e.id);
  $('#ex-title').textContent = e.title;
  $('#ex-venue').textContent = e.venue || '장소 미기록';
  $('#ex-date').textContent = `${fmtDate(e.visited_on)} 관람`;
  $('#ex-period').textContent = e.period_start || e.period_end ? `전시 기간 ${fmtDate(e.period_start) || '?'} – ${fmtDate(e.period_end) || '?'}` : '';
  starsInto($('#ex-stars'), e.rating);
  $('#ex-memo').textContent = e.memo || '';
  const hp = $('#ex-homepage');
  hp.hidden = !e.homepage;
  if (e.homepage) hp.href = e.homepage;

  const pending = Tray.of(e.id);
  $('#ex-pending').hidden = !pending.length;
  $('#ex-pending-count').textContent = pending.length;

  const grid = $('#ex-works');
  grid.replaceChildren();
  // 등록 중인 작품(아직 행이 없는 것) 먼저
  state.jobs.forEach((job, id) => {
    if (job.exId === e.id && !awById(id)) {
      grid.append(photoItem({ url: job.thumb, caption: '', badge: job.state === 'error' ? '올리기 실패' : '올리는 중', onClick: () => toast(job.state === 'error' ? '올리지 못했어요. 보관함에서 다시 등록해 주세요.' : '올리는 중이에요.') }));
    }
  });
  works.slice().reverse().forEach(a => {
    const job = state.jobs.get(a.id);
    const badge = job?.state === 'explain' ? '해설 중' : job?.state === 'error' || (!a.ai && !job) ? '해설 전' : '';
    grid.append(photoItem({
      url: urls[a.photo_path] || job?.thumb,
      caption: displayTitle(a) || (a.ai ? '확실하지 않음' : ''),
      fav: a.favorite,
      badge,
      onClick: () => openArtwork(a.id),
    }));
  });
  const count = works.length + [...state.jobs.values()].filter(j => j.exId === e.id && j.state === 'upload').length;
  $('#ex-work-count').textContent = works.length;
  $('#ex-works-empty').hidden = count > 0;
}

$('#ex-edit').addEventListener('click', () => openExhibitionSheet(state.currentEx));
$('#ex-delete').addEventListener('click', async () => {
  const e = state.currentEx;
  const works = worksOf(e.id);
  const ok = await confirmBox(`"${e.title}"을(를) 지울까요?${works.length ? `\n작품 ${works.length}점과 사진·녹음도 함께 지워져요.` : ''}`);
  if (!ok) return;
  try {
    await removeFiles(works.flatMap(artworkFiles));           // 사진·녹음 먼저
    const { error } = await sb.from('exhibitions').delete().eq('id', e.id); // 작품 행은 CASCADE
    if (error) throw error;
    for (const t of Tray.of(e.id)) await Tray.remove(t.id);
    state.exhibitions = state.exhibitions.filter(x => x.id !== e.id);
    state.artworks = state.artworks.filter(a => a.exhibition_id !== e.id);
    toast('지웠어요.');
    back();
  } catch (err) { toast('지우지 못했어요: ' + errMsg(err)); }
});
$('#ex-pending-open').addEventListener('click', () => go('review'));
$('#btn-gallery').addEventListener('click', () => { Cam.attachTo = null; $('#file-album').click(); });
$('#btn-shoot').addEventListener('click', () => {
  Cam.mode = 'work';
  Cam.lastId = null;
  go('camera');
});

// ---------------------------------------------------------------------
// 9. 사진 줄이기 (긴 변 1280px JPEG)
// ---------------------------------------------------------------------
function canvasToBlob(canvas, q = PHOTO_QUALITY) {
  return new Promise((ok, no) => canvas.toBlob(b => (b ? ok(b) : no(new Error('사진을 만들지 못했어요.'))), 'image/jpeg', q));
}
function drawScaled(src, w, h, maxEdge) {
  const s = Math.min(1, maxEdge / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
async function resizeFile(file, maxEdge = PHOTO_MAX_EDGE) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const c = drawScaled(bmp, bmp.width, bmp.height, maxEdge);
    bmp.close?.();
    return await canvasToBlob(c);
  } catch {
    // 일부 사파리: createImageBitmap 실패 → <img>로
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('이 사진 형식은 열 수 없어요.')); i.src = url; });
      return await canvasToBlob(drawScaled(img, img.naturalWidth, img.naturalHeight, maxEdge));
    } finally { URL.revokeObjectURL(url); }
  }
}

// ---------------------------------------------------------------------
// 10. 촬영 (앱 안 카메라 → 안 되면 휴대폰 카메라 한 장씩)
// ---------------------------------------------------------------------
const Cam = { stream: null, mode: 'work', lastId: null, attachTo: null };
const thumbUrls = new Map(); // Blob → objectURL
function blobUrl(b) { if (!b) return ''; if (!thumbUrls.has(b)) thumbUrls.set(b, URL.createObjectURL(b)); return thumbUrls.get(b); }

function setCamMode(m) {
  Cam.mode = m;
  $('#screen-camera').classList.toggle('mode-label', m === 'label');
  $$('[data-cam-mode]').forEach(b => { b.classList.toggle('is-on', b.dataset.camMode === m); b.setAttribute('aria-selected', b.dataset.camMode === m); });
  $('#cam-hint').textContent = m === 'work' ? '작품 전체가 들어오게 찍어 주세요' : '설명판 글자가 또렷하게 찍어 주세요';
  const last = Cam.lastId && state.tray.find(t => t.id === Cam.lastId);
  $('#cam-skip').hidden = !(m === 'label' && last && !last.label);
}

async function startCamera() {
  setCamMode(Cam.mode);
  drawStrip();
  $('#cam-fallback').hidden = true;
  const video = $('#cam-video');
  if (!navigator.mediaDevices?.getUserMedia) { $('#cam-fallback').hidden = false; return; }
  try {
    Cam.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false,
    });
    if (current !== 'camera') { stopCamera(); return; }
    video.srcObject = Cam.stream;
    await video.play().catch(() => {});
  } catch (e) {
    console.warn('camera', e);
    $('#cam-fallback').hidden = false;
    if (e?.name === 'NotAllowedError') $('#cam-fallback p').textContent = '카메라 권한이 꺼져 있어요. 휴대폰 카메라로 한 장씩 찍을게요.';
  }
}
function stopCamera() {
  Cam.stream?.getTracks().forEach(t => t.stop());
  Cam.stream = null;
  $('#cam-video').srcObject = null;
}

function drawStrip() {
  const ol = $('#cam-strip');
  ol.replaceChildren();
  const items = Tray.of(state.currentEx?.id);
  items.forEach((t, i) => {
    const li = document.createElement('li');
    li.className = 'cam-pair' + (t.id === Cam.lastId ? ' is-current' : '');
    const b = document.createElement('b'); b.textContent = i + 1; li.append(b);
    const w = document.createElement('img'); w.src = blobUrl(t.work); w.alt = `${i + 1}번 작품`; li.append(w);
    if (t.label) { const l = document.createElement('img'); l.src = blobUrl(t.label); l.alt = `${i + 1}번 설명판`; li.append(l); }
    ol.append(li);
  });
  ol.scrollLeft = ol.scrollWidth;
  $('#cam-done').disabled = !items.length;
  $('#cam-done-count').textContent = items.length;
}

async function addShot(blob, kind) {
  const exId = state.currentEx.id;
  if (kind === 'label') {
    const target = (Cam.attachTo && state.tray.find(t => t.id === Cam.attachTo))
      || (Cam.lastId && state.tray.find(t => t.id === Cam.lastId))
      || Tray.of(exId).slice(-1)[0];
    if (!target) { toast('작품을 먼저 찍어 주세요.'); setCamMode('work'); return; }
    target.label = blob;
    await Tray.put(target);
    Cam.attachTo = null;
    setCamMode('work');
  } else {
    const item = { id: uuid(), exId, work: blob, label: null, createdAt: Date.now() };
    await Tray.put(item);
    Cam.lastId = item.id;
    setCamMode('label');
  }
  drawStrip();
}

async function captureFrame() {
  const v = $('#cam-video');
  if (!v.videoWidth) throw new Error('카메라가 아직 준비 중이에요.');
  const maxEdge = Cam.mode === 'label' ? Math.max(PHOTO_MAX_EDGE, 1600) : PHOTO_MAX_EDGE; // 설명판은 글자 때문에 조금 크게
  return canvasToBlob(drawScaled(v, v.videoWidth, v.videoHeight, maxEdge));
}

$('#cam-shutter').addEventListener('click', async () => {
  if (!Cam.stream) { $('#file-native').click(); return; }
  const flash = $('#cam-flash');
  flash.classList.add('on');
  setTimeout(() => flash.classList.remove('on'), 70);
  try { await addShot(await captureFrame(), Cam.mode); }
  catch (e) { toast(errMsg(e)); }
});
$$('[data-cam-mode]').forEach(b => b.addEventListener('click', () => setCamMode(b.dataset.camMode)));
$('#cam-skip').addEventListener('click', () => setCamMode('work'));
$('#cam-close').addEventListener('click', back);
$('#cam-native').addEventListener('click', () => $('#file-native').click());
$('#cam-album').addEventListener('click', () => $('#file-album').click());
$('#cam-done').addEventListener('click', () => replace('review'));

$('#file-native').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  try {
    const kind = Cam.attachTo ? 'label' : Cam.mode;
    await addShot(await resizeFile(f, kind === 'label' ? 1600 : PHOTO_MAX_EDGE), kind);
    if (current === 'review') renderReview();
    else { $('#cam-native').innerHTML = '<svg><use href="#i-camera"/></svg> 이어서 찍기'; }
  } catch (err) { toast(errMsg(err)); }
});
$('#file-album').addEventListener('change', async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  for (const f of files) {
    try {
      const item = { id: uuid(), exId: state.currentEx.id, work: await resizeFile(f), label: null, createdAt: Date.now() };
      await Tray.put(item);
      Cam.lastId = item.id;
    } catch (err) { toast(errMsg(err)); }
  }
  if (!files.length) return;
  if (current === 'exhibition') {           // 전시 화면의 '갤러리에서' → 바로 확인 화면
    go('review');
    toast(`${files.length}장을 넣었어요. 설명판 사진은 '설명판으로'를 눌러 앞 작품에 붙이세요.`, 4000);
  } else if (current === 'review') {
    renderReview();
  } else {
    setCamMode('work'); drawStrip();
    toast(`${files.length}장을 작품으로 넣었어요. 확인 화면에서 설명판으로 바꿀 수 있어요.`);
  }
});

// ---------------------------------------------------------------------
// 11. 확인 화면 → 한 번에 등록
// ---------------------------------------------------------------------
function renderReview() {
  if (current !== 'review') return;
  const items = Tray.of(state.currentEx?.id);
  const ol = $('#review-list');
  ol.replaceChildren();
  items.forEach((t, i) => {
    const li = tpl('tpl-review-item');
    $('.review-no', li).textContent = i + 1;
    $('.review-work img', li).src = blobUrl(t.work);
    const limg = $('.review-label img', li);
    if (t.label) { limg.src = blobUrl(t.label); limg.hidden = false; $('.review-add-label', li).hidden = true; }
    $('.review-add-label', li).addEventListener('click', () => { Cam.attachTo = t.id; $('#file-native').click(); });
    $('[data-act="swap"]', li).disabled = !t.label;
    $('[data-act="swap"]', li).addEventListener('click', async () => {
      [t.work, t.label] = [t.label, t.work];
      await Tray.put(t);
      renderReview();
    });
    // 앞 작품에 설명판이 없으면, 이 사진을 그 설명판으로 합칠 수 있다 (갤러리에서 불러온 뒤에 쓰기 좋다)
    const prev = items[i - 1];
    const merge = $('[data-act="merge"]', li);
    merge.hidden = !(prev && !prev.label && !t.label);
    merge.addEventListener('click', async () => {
      prev.label = t.work;
      await Tray.put(prev);
      await Tray.remove(t.id);
      renderReview();
    });
    $('[data-act="remove"]', li).addEventListener('click', async () => {
      if (!(await confirmBox(`${i + 1}번 작품을 뺄까요?`, '빼기'))) return;
      await Tray.remove(t.id);
      renderReview();
    });
    ol.append(li);
  });
  $('#review-count').textContent = items.length;
  $('#review-submit-label').textContent = items.length ? `${items.length}점 등록하고 해설 받기` : '찍은 작품이 없어요';
  $('#review-submit').disabled = !items.length;
  $('#review-save-album').disabled = !items.length;
}
$('#review-back').addEventListener('click', () => replace('camera'));
$('#review-more').addEventListener('click', () => { Cam.mode = 'work'; replace('camera'); });

$('#review-save-album').addEventListener('click', async () => {
  const items = Tray.of(state.currentEx?.id);
  const files = items.flatMap((t, i) => [
    new File([t.work], `exhibit-${i + 1}.jpg`, { type: 'image/jpeg' }),
    ...(t.label ? [new File([t.label], `exhibit-${i + 1}-label.jpg`, { type: 'image/jpeg' })] : []),
  ]);
  try {
    if (navigator.canShare?.({ files })) {
      await navigator.share({ files, title: state.currentEx?.title || '전시 사진' });
    } else {
      files.forEach(f => { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); });
      toast('사진을 내려받았어요.');
    }
  } catch (e) { if (e?.name !== 'AbortError') toast('저장 창을 열지 못했어요.'); }
});

$('#review-submit').addEventListener('click', () => {
  const items = Tray.of(state.currentEx?.id);
  if (!items.length) return;
  const ex = state.currentEx;
  registerAll(items, ex); // 기다리지 않는다: 다음 작품으로 걸어가는 동안 진행
  toast(`${items.length}점 올리는 중이에요. 해설이 오면 알려 드릴게요.`);
  back(); // 전시 상세로
});

async function pool(items, n, fn) {
  const queue = items.slice();
  const workers = Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(workers);
}

async function uploadBlob(path, blob, contentType) {
  const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType, upsert: true, cacheControl: '3600' });
  if (error) throw error;
}

async function registerOne(t, ex) {
  const id = uuid();
  state.uploading.add(t.id);
  const base = `${state.user.id}/${ex.id}/${id}`;
  state.jobs.set(id, { state: 'upload', exId: ex.id, thumb: blobUrl(t.work) });
  renderExhibition();
  try {
    await uploadBlob(`${base}-work.jpg`, t.work, 'image/jpeg');
    if (t.label) await uploadBlob(`${base}-label.jpg`, t.label, 'image/jpeg');
    const row = {
      id, exhibition_id: ex.id,
      photo_path: `${base}-work.jpg`,
      label_path: t.label ? `${base}-label.jpg` : null,
      answers: [{ text: '' }, { text: '' }, { text: '' }],
    };
    const { data, error } = await sb.from('artworks').insert(row).select().single();
    if (error) throw error;
    state.artworks.push(data);
    await Tray.remove(t.id); // 행이 생긴 뒤에야 보관함에서 지운다
  } catch (e) {
    console.warn('upload', e);
    state.jobs.set(id, { state: 'error', exId: ex.id, thumb: blobUrl(t.work) });
    state.uploading.delete(t.id); // 보관함에 다시 보이게
    renderExhibition();
    setTimeout(() => { state.jobs.delete(id); renderExhibition(); }, 6000);
    throw e;
  }
  state.uploading.delete(t.id);
  state.jobs.set(id, { state: 'explain', exId: ex.id, thumb: blobUrl(t.work) });
  renderExhibition();
  try {
    await explainArtwork(id);
    state.jobs.delete(id);
  } catch (e) {
    state.jobs.set(id, { state: 'error', exId: ex.id, thumb: blobUrl(t.work) });
    throw e;
  } finally {
    renderExhibition();
    if (current === 'artwork' && state.currentAw?.id === id) renderArtwork();
  }
}

async function registerAll(items, ex) {
  let ok = 0, fail = 0, lastErr = null;
  await pool(items, UPLOAD_CONCURRENCY, async (t) => {
    try { await registerOne(t, ex); ok++; }
    catch (e) { fail++; lastErr = e; }
  });
  if (current === 'app') renderApp();
  if (!fail) toast(`작품 ${ok}점 해설이 도착했어요.`);
  else toast(`${ok}점 완료, ${fail}점 실패: ${errMsg(lastErr)}`, 5000);
}

async function explainArtwork(id) {
  const a = awById(id);
  const ex = exById(a.exhibition_id);
  const data = await api('/api/artwork', {
    body: { action: 'explain', photo_path: a.photo_path, label_path: a.label_path, exhibition: { title: ex?.title, venue: ex?.venue } },
  });
  const { quota, ...ai } = data;
  await updateArtwork(id, { ai });
  return ai;
}

// ---------------------------------------------------------------------
// 12. 작품 해설 카드
// ---------------------------------------------------------------------
async function openArtwork(id) {
  state.currentAw = awById(id);
  if (!state.currentAw) return;
  state.currentEx = exById(state.currentAw.exhibition_id) || state.currentEx;
  go('artwork');
  renderArtwork();
}

let showingLabel = false;
async function renderArtwork() {
  const a = state.currentAw;
  if (!a || current !== 'artwork') return;
  const ai = a.ai || null;
  const job = state.jobs.get(a.id);

  // 사진
  showingLabel = false;
  const urls = await signedUrls([a.photo_path, a.label_path]);
  $('#aw-img').src = urls[a.photo_path] || job?.thumb || '';
  $('#aw-photo-toggle').hidden = !a.label_path;
  $('#aw-photo-toggle').textContent = '설명판 보기';

  // 제목·작가
  const mine = !!(a.my_title || a.my_artist);
  const badge = $('#aw-confidence');
  badge.className = 'badge ' + (mine ? 'conf-mine' : ai ? `conf-${ai.confidence}` : '');
  badge.textContent = mine ? '내가 고침' : ai ? { high: '확신 높음', medium: '확신 보통', low: '확신 낮음' }[ai.confidence] : '해설 전';
  const t = displayTitle(a), ar = displayArtist(a);
  $('#aw-title').textContent = t || '확실하지 않음';
  $('#aw-title').classList.toggle('is-unknown', !t);
  $('#aw-artist').textContent = ar || '확실하지 않음';
  $('#aw-artist').classList.toggle('is-unknown', !ar);
  $('#aw-year').textContent = ai?.year || '연도 미상';
  $('#aw-id-hint').hidden = !(ai && !mine && !ai.has_label && t);
  $('#aw-id-form').hidden = true;

  // 상태
  const st = $('#aw-status');
  if (job?.state === 'explain' || job?.state === 'upload') {
    st.hidden = false; $('.spinner', st).hidden = false;
    $('#aw-status-text').textContent = '해설을 받는 중이에요. 그동안 작품을 먼저 보세요.';
    $('#aw-status-retry').hidden = true;
  } else if (!ai) {
    st.hidden = false; $('.spinner', st).hidden = true;
    $('#aw-status-text').textContent = job?.state === 'error' ? '해설을 받지 못했어요.' : '아직 해설이 없어요.';
    $('#aw-status-retry').hidden = false;
  } else st.hidden = true;

  const hasAi = !!ai;
  ['#listen-bar', '#aw-desc-block'].forEach(s => { $(s).hidden = !hasAi; });
  $$('#screen-artwork .aw-block').forEach(b => { if (b.id !== 'aw-chat-block') b.hidden = !hasAi; });
  $('#aw-label-block').hidden = !(hasAi && ai.label_translation);
  $('#aw-chat-block').hidden = !hasAi;
  $('#aw-reexplain').hidden = !hasAi;
  Speech.stop();

  if (hasAi) {
    // 해설 (빈 줄로 문단 나누기)
    const desc = $('#aw-desc');
    desc.replaceChildren();
    String(ai.description || '').split(/\n\s*\n|\n/).map(s => s.trim()).filter(Boolean).forEach(p => {
      const el = document.createElement('p'); el.textContent = p; desc.append(el);
    });
    const pts = $('#aw-points');
    pts.replaceChildren();
    (ai.points || []).forEach(p => { const li = document.createElement('li'); li.textContent = p; pts.append(li); });

    renderQuestions(a);

    $('#aw-draft').textContent = ai.one_liner || '';
    $('#aw-use-draft').hidden = !ai.one_liner;
    $('#aw-note').value = a.my_note || '';
    $('#aw-label-text').textContent = ai.label_translation || '';
    $('#aw-label-block summary').textContent = ai.label_language ? `설명판 번역 (${ai.label_language})` : '설명판 번역';
    renderChat(a);
  }

  const fav = $('#aw-fav');
  fav.setAttribute('aria-pressed', a.favorite ? 'true' : 'false');
  $('svg', fav).style.fill = a.favorite ? 'var(--red)' : 'none';
}

$('#aw-photo-toggle').addEventListener('click', async () => {
  const a = state.currentAw;
  showingLabel = !showingLabel;
  $('#aw-img').src = await signedUrl(showingLabel ? a.label_path : a.photo_path);
  $('#aw-photo-toggle').textContent = showingLabel ? '작품 보기' : '설명판 보기';
});

$('#aw-fav').addEventListener('click', async () => {
  const a = state.currentAw;
  try { await updateArtwork(a.id, { favorite: !a.favorite }); renderArtwork(); } catch {}
});

$('#aw-delete').addEventListener('click', async () => {
  const a = state.currentAw;
  if (!(await confirmBox('이 작품을 지울까요? 사진과 녹음도 함께 지워져요.'))) return;
  try {
    await removeFiles(artworkFiles(a));
    const { error } = await sb.from('artworks').delete().eq('id', a.id);
    if (error) throw error;
    state.artworks = state.artworks.filter(x => x.id !== a.id);
    toast('지웠어요.');
    back();
  } catch (e) { toast('지우지 못했어요: ' + errMsg(e)); }
});

// 제목·작가 고치기
$('#aw-edit-id').addEventListener('click', () => {
  const a = state.currentAw;
  $('#aw-my-title').value = a.my_title || a.ai?.title || '';
  $('#aw-my-artist').value = a.my_artist || a.ai?.artist || '';
  $('#aw-id-form').hidden = false;
  $('#aw-my-title').focus();
});
$('#aw-id-cancel').addEventListener('click', () => { $('#aw-id-form').hidden = true; });
$('#aw-id-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const a = state.currentAw;
  const t = $('#aw-my-title').value.trim(), ar = $('#aw-my-artist').value.trim();
  // AI 값과 같으면 '내가 고침'으로 저장하지 않는다
  const patch = {
    my_title: t && t !== (a.ai?.title || '') ? t : null,
    my_artist: ar && ar !== (a.ai?.artist || '') ? ar : null,
  };
  try { await updateArtwork(a.id, patch); renderArtwork(); toast('고쳤어요. 다시 해설해도 그대로예요.'); } catch {}
});

// 다시 해설
async function reexplain() {
  const a = state.currentAw;
  state.jobs.set(a.id, { state: 'explain', exId: a.exhibition_id });
  renderArtwork();
  try {
    await explainArtwork(a.id);
    state.jobs.delete(a.id);
    toast('새 해설을 받았어요.');
  } catch (e) {
    state.jobs.set(a.id, { state: 'error', exId: a.exhibition_id });
    toast(errMsg(e), 4500);
  }
  if (state.currentAw?.id === a.id) renderArtwork();
}
$('#aw-reexplain').addEventListener('click', reexplain);
$('#aw-status-retry').addEventListener('click', reexplain);

// 한 줄 감상
const saveNote = debounce(async () => {
  const a = state.currentAw;
  if (!a) return;
  const v = $('#aw-note').value.trim() || null;
  if (v === (a.my_note || null)) return;
  try { await updateArtwork(a.id, { my_note: v }); } catch {}
}, 800);
$('#aw-note').addEventListener('input', saveNote);
$('#aw-note').addEventListener('blur', () => saveNote.flush());
$('#aw-use-draft').addEventListener('click', () => {
  const ta = $('#aw-note');
  if (!ta.value.trim()) ta.value = $('#aw-draft').textContent;
  ta.focus();
  saveNote();
});

// ---------------------------------------------------------------------
// 13. 감상 질문 + 음성 답변
// ---------------------------------------------------------------------
function normAnswers(a) {
  const arr = Array.isArray(a.answers) ? a.answers : [];
  return [0, 1, 2].map(i => {
    const x = arr[i];
    if (typeof x === 'string') return { text: x };
    return { text: x?.text || '', ...(x?.audio ? { audio: x.audio, sec: x.sec || 0 } : {}) };
  });
}

const saveAnswers = debounce(async (awId) => {
  const a = awById(awId || state.currentAw?.id);
  if (!a) return;
  try { await updateArtwork(a.id, { answers: a.answers }); } catch {}
}, 800);

function renderQuestions(a) {
  a.answers = normAnswers(a);
  const ol = $('#aw-questions');
  ol.replaceChildren();
  (a.ai?.questions || []).forEach((q, i) => {
    const li = tpl('tpl-question');
    li.dataset.i = i;
    $('.q-text', li).textContent = q;
    const ta = $('textarea', li);
    ta.value = a.answers[i].text || '';
    ta.addEventListener('input', () => { a.answers[i].text = ta.value; saveAnswers(a.id); });
    ta.addEventListener('blur', () => saveAnswers.flush(a.id));
    paintAudio(li, a.answers[i]);
    $('.rec-btn', li).addEventListener('click', () => toggleAnswerRecording(a, i, li));
    $('.play-btn', li).addEventListener('click', () => playAnswer(a.answers[i], li));
    $('.del-audio', li).addEventListener('click', async () => {
      if (!(await confirmBox('이 녹음을 지울까요? 받아쓴 글은 남아요.', '지우기'))) return;
      const path = a.answers[i].audio;
      delete a.answers[i].audio; delete a.answers[i].sec;
      await removeFiles([path]);
      await updateArtwork(a.id, { answers: a.answers }).catch(() => {});
      paintAudio(li, a.answers[i]);
    });
    ol.append(li);
  });
}

function paintAudio(li, ans) {
  const has = !!ans.audio;
  $('.play-btn', li).hidden = !has;
  $('.del-audio', li).hidden = !has;
  $('.play-time', li).textContent = has ? fmtSec(ans.sec || 0) : '';
  $('.rec-btn span', li).textContent = has ? '다시 녹음' : '말로 답하기';
}

let player = null, playerPath = '';
async function playAnswer(ans, li) {
  const btn = $('.play-btn', li);
  if (player && !player.paused && playerPath === ans.audio) { player.pause(); return; }
  try {
    player?.pause();
    Speech.stop();
    const url = await signedUrl(ans.audio);
    player = new Audio(url);
    playerPath = ans.audio;
    const icon = $('use', btn);
    player.onplay = () => icon.setAttribute('href', '#i-pause');
    player.onpause = player.onended = () => icon.setAttribute('href', '#i-play');
    player.onerror = () => toast('이 기기에서 재생할 수 없는 녹음 형식이에요.');
    await player.play();
  } catch (e) { toast('재생하지 못했어요.'); }
}

// 녹음기: 아이폰(Safari)은 audio/mp4, 갤럭시(Chrome·삼성 인터넷)는 mp4가 안 되면 webm
const Recorder = (() => {
  let rec = null, stream = null, chunks = [], ctx = null, raf = 0, timer = 0, startAt = 0, onTick = null, resolveStop = null, cancelled = false, starting = false;
  const pickMime = () => {
    if (typeof MediaRecorder === 'undefined') return null;
    return ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
      .find(m => MediaRecorder.isTypeSupported?.(m)) || '';
  };
  function cleanup() {
    cancelAnimationFrame(raf); clearInterval(timer);
    stream?.getTracks().forEach(t => t.stop());
    ctx?.close?.().catch(() => {});
    stream = null; ctx = null; rec = null;
  }
  return {
    get active() { return !!rec || starting; },
    supported() { return !!navigator.mediaDevices?.getUserMedia && pickMime() !== null; },
    async start({ tick, level, onAutoStop }) {
      if (rec || starting) throw new Error('이미 녹음 중이에요.');
      const mime = pickMime();
      if (mime === null) throw new Error('이 브라우저는 녹음을 지원하지 않아요. Safari나 Chrome 최신 버전에서 열어 주세요.');
      starting = true;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } finally { starting = false; }
      chunks = []; cancelled = false;
      rec = mime ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64000 }) : new MediaRecorder(stream);
      rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      const stopped = new Promise(ok => { resolveStop = ok; });
      rec.onstop = () => {
        const type = (rec?.mimeType || mime || 'audio/mp4').split(';')[0];
        const blob = new Blob(chunks, { type });
        const sec = (Date.now() - startAt) / 1000;
        cleanup();
        resolveStop(cancelled ? null : { blob, sec, type });
      };
      rec.start(250);
      startAt = Date.now();
      onTick = tick;
      timer = setInterval(() => {
        const s = (Date.now() - startAt) / 1000;
        onTick?.(s);
        if (s >= MAX_RECORD_SEC) { onAutoStop?.(); this.stop(); }
      }, 200);
      // 소리 크기 막대
      try {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        ctx.resume?.().catch(() => {});
        const an = ctx.createAnalyser(); an.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(an);
        const buf = new Uint8Array(an.fftSize);
        const loop = () => {
          an.getByteTimeDomainData(buf);
          let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
          level?.(Math.min(1, peak / 64));
          raf = requestAnimationFrame(loop);
        };
        loop();
      } catch { /* 막대 없이도 녹음은 된다 */ }
      return stopped;
    },
    stop() { if (rec && rec.state !== 'inactive') rec.stop(); },
    cancel() { if (rec) { cancelled = true; this.stop(); } },
  };
})();

// 받아쓰기용: 녹음을 16kHz 모노 WAV로 바꿔 base64로
async function toWavBase64(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  try {
    const buf = await new Promise((ok, no) => {
      blob.arrayBuffer().then(ab => {
        const p = ac.decodeAudioData(ab, ok, no);
        if (p?.then) p.then(ok, no);
      }, no);
    });
    const rate = 16000;
    const off = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, Math.max(1, Math.ceil(buf.duration * rate)), rate);
    const src = off.createBufferSource();
    src.buffer = buf; src.connect(off.destination); src.start();
    const out = await off.startRendering();
    const pcm = out.getChannelData(0);
    const view = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const w = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    w(36, 'data'); view.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) { const s = Math.max(-1, Math.min(1, pcm[i])); view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    const bytes = new Uint8Array(view.buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  } finally { ac.close?.().catch(() => {}); }
}

async function transcribe(blob, context) {
  const audio = await toWavBase64(blob);
  const r = await api('/api/artwork', { body: { action: 'transcribe', audio, mime: 'audio/wav', context } });
  return r.text || '';
}

function micErr(e) {
  if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') return '마이크 권한이 꺼져 있어요. 설정에서 이 사이트(또는 브라우저)의 마이크를 허용해 주세요.';
  if (e?.name === 'NotFoundError') return '마이크를 찾을 수 없어요.';
  return errMsg(e);
}

async function toggleAnswerRecording(a, i, li) {
  const btn = $('.rec-btn', li);
  if (Recorder.active) {
    if (btn.classList.contains('is-rec')) Recorder.stop();
    else toast('다른 녹음을 먼저 멈춰 주세요.');
    return;
  }
  Speech.stop(); player?.pause();
  const live = $('.rec-live', li), status = $('.q-status', li);
  try {
    const done = Recorder.start({
      tick: (s) => { $('.rec-time', li).textContent = `${fmtSec(s)} / ${fmtSec(MAX_RECORD_SEC)}`; },
      level: (v) => { $('.rec-level i', li).style.width = `${Math.round(v * 100)}%`; },
      onAutoStop: () => toast(`${MAX_RECORD_SEC}초가 돼서 녹음을 멈췄어요.`),
    });
    btn.classList.add('is-rec'); $('span', btn).textContent = '멈추기';
    live.hidden = false; status.hidden = true;
    const res = await done;
    btn.classList.remove('is-rec'); live.hidden = true;
    paintAudio(li, a.answers[i]);
    if (!res) return; // 취소
    if (res.sec < 0.8 || res.blob.size < 1500) { toast('녹음이 너무 짧아요.'); return; }

    // 1) 저장 (이전 녹음은 지운다)
    status.hidden = false; status.textContent = '녹음 저장 중…';
    const ext = res.type.includes('webm') ? 'webm' : res.type.includes('ogg') ? 'ogg' : 'm4a';
    const path = `${state.user.id}/${a.exhibition_id}/${a.id}-q${i + 1}-${Date.now()}.${ext}`;
    await uploadBlob(path, res.blob, res.type);
    const old = a.answers[i].audio;
    a.answers[i].audio = path; a.answers[i].sec = Math.round(res.sec);
    await updateArtwork(a.id, { answers: a.answers });
    if (old) removeFiles([old]);
    paintAudio(li, a.answers[i]);

    // 2) 받아쓰기
    status.textContent = '받아쓰는 중…';
    try {
      const text = await transcribe(res.blob, a.ai?.questions?.[i]);
      if (text) {
        const ta = $('textarea', li);
        ta.value = ta.value.trim() ? `${ta.value.trim()}\n${text}` : text;
        a.answers[i].text = ta.value;
        await updateArtwork(a.id, { answers: a.answers });
        status.hidden = true;
      } else status.textContent = '말소리를 알아듣지 못했어요. 녹음은 저장됐어요.';
    } catch (e) {
      status.textContent = `받아쓰기 실패: ${errMsg(e)} (녹음은 저장됐어요)`;
    }
  } catch (e) {
    btn.classList.remove('is-rec'); live.hidden = true;
    paintAudio(li, a.answers[i]);
    status.hidden = false; status.textContent = micErr(e);
  }
}

// ---------------------------------------------------------------------
// 14. 해설 듣기 (휴대폰 내장 음성)
// ---------------------------------------------------------------------
const Speech = (() => {
  const synth = window.speechSynthesis;
  let queue = [], idx = 0, playing = false, paused = false, voice = null;
  const pickVoice = () => {
    if (!synth) return null;
    const vs = synth.getVoices().filter(v => /^ko/i.test(v.lang));
    return vs.find(v => /yuna|sora|google|premium|enhanced/i.test(v.name)) || vs[0] || null;
  };
  if (synth) synth.onvoiceschanged = () => { voice = pickVoice(); };

  function build() {
    const items = [];
    const push = (el, text, lead) => {
      // 문장 단위로 끊어 읽는다 (긴 글이 중간에 끊기는 브라우저 대비)
      const sentences = String(text).match(/[^.!?。…]+[.!?。…]*/g) || [text];
      sentences.map(s => s.trim()).filter(Boolean).forEach((s, k) => items.push({ el, text: (k === 0 && lead ? lead + ' ' : '') + s }));
    };
    $$('#aw-desc p').forEach(p => push(p, p.textContent));
    $$('#aw-points li').forEach((li, i) => push(li, li.textContent, i === 0 ? '감상 포인트입니다.' : ''));
    $$('#aw-questions .question').forEach((q, i) => push(q, $('.q-text', q).textContent, i === 0 ? '이제 질문이에요.' : ''));
    return items;
  }
  function mark(el) { $$('.speaking').forEach(x => x.classList.remove('speaking')); el?.classList.add('speaking'); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  function paint() {
    $('#listen-bar').classList.toggle('is-playing', playing && !paused);
    $('#listen-label').textContent = playing && !paused ? '일시정지' : paused ? '이어 듣기' : '해설 듣기';
    $('#btn-listen-stop').hidden = !playing && !paused;
  }
  function speakNext() {
    if (!playing || paused) return;
    if (idx >= queue.length) { stop(); return; }
    const item = queue[idx];
    const u = new SpeechSynthesisUtterance(item.text);
    u.lang = 'ko-KR'; u.rate = 1.0; u.pitch = 1.0;
    if (voice) u.voice = voice;
    u.onstart = () => mark(item.el);
    u.onend = () => { if (playing && !paused) { idx++; speakNext(); } };
    u.onerror = (e) => { if (e.error !== 'interrupted' && e.error !== 'canceled') { idx++; speakNext(); } };
    synth.speak(u);
  }
  function stop() {
    playing = false; paused = false; idx = 0;
    synth?.cancel();
    $$('.speaking').forEach(x => x.classList.remove('speaking'));
    paint();
  }
  return {
    toggle() {
      if (!synth) { toast('이 브라우저는 읽어 주기를 지원하지 않아요.'); return; }
      if (playing && !paused) { // 일시정지: 안드로이드에서 pause가 불안정해서 끊고 위치를 기억
        paused = true; synth.cancel(); paint(); return;
      }
      if (paused) { paused = false; paint(); speakNext(); return; }
      player?.pause();
      voice = voice || pickVoice();
      queue = build(); idx = 0; playing = true; paused = false;
      synth.cancel();
      paint();
      speakNext();
    },
    stop,
  };
})();
$('#btn-listen').addEventListener('click', () => Speech.toggle());
$('#btn-listen-stop').addEventListener('click', () => Speech.stop());
document.addEventListener('visibilitychange', () => { if (document.hidden && Recorder.active) Recorder.stop(); });

// ---------------------------------------------------------------------
// 15. 도슨트에게 묻기
// ---------------------------------------------------------------------
function renderChat(a) {
  const ol = $('#aw-chat');
  ol.replaceChildren();
  (Array.isArray(a.chat) ? a.chat : []).forEach(m => {
    const q = document.createElement('li'); q.className = 'q'; q.textContent = m.q;
    const r = document.createElement('li'); r.className = 'a'; r.textContent = m.a;
    ol.append(q, r);
  });
}

async function askDocent(question) {
  const a = state.currentAw;
  if (!a || !question) return;
  if ((a.chat || []).length >= 50) { toast('이 작품에는 더 물을 수 없어요.'); return; }
  const ol = $('#aw-chat');
  const q = document.createElement('li'); q.className = 'q'; q.textContent = question;
  const r = document.createElement('li'); r.className = 'a is-loading'; r.textContent = '생각하는 중…';
  ol.append(q, r);
  r.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const form = $('#aw-ask-form');
  form.querySelectorAll('button, input').forEach(x => { x.disabled = true; });
  try {
    const ex = exById(a.exhibition_id);
    const res = await api('/api/artwork', {
      body: {
        action: 'ask', question,
        photo_path: a.photo_path, label_path: a.label_path,
        ai: { title: a.ai?.title, artist: a.ai?.artist, description: a.ai?.description, label_translation: a.ai?.label_translation },
        my_title: a.my_title, my_artist: a.my_artist,
        history: (a.chat || []).slice(-4),
        exhibition: { title: ex?.title, venue: ex?.venue },
      },
    });
    const { quota, ...msg } = res;
    r.classList.remove('is-loading');
    r.textContent = msg.a;
    const chat = [...(a.chat || []), msg];
    if (state.currentAw?.id === a.id) await updateArtwork(a.id, { chat });
    else { a.chat = chat; await sb.from('artworks').update({ chat }).eq('id', a.id); }
  } catch (e) {
    r.classList.remove('is-loading');
    r.textContent = `답을 받지 못했어요: ${errMsg(e)}`;
  } finally {
    form.querySelectorAll('button, input').forEach(x => { x.disabled = false; });
  }
}
$('#aw-ask-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#aw-ask-input').value.trim();
  if (!v) return;
  $('#aw-ask-input').value = '';
  askDocent(v);
});
$('#aw-ask-mic').addEventListener('click', async () => {
  const btn = $('#aw-ask-mic');
  if (Recorder.active) { if (btn.classList.contains('is-rec')) Recorder.stop(); return; }
  Speech.stop(); player?.pause();
  try {
    const done = Recorder.start({ tick: (s) => { $('#aw-ask-input').placeholder = `듣는 중… ${fmtSec(s)} (한 번 더 누르면 끝)`; } });
    btn.classList.add('is-rec');
    const res = await done;
    btn.classList.remove('is-rec');
    $('#aw-ask-input').placeholder = '왜 이 색을 썼을까요?';
    if (!res || res.sec < 0.8) return;
    $('#aw-ask-input').placeholder = '받아쓰는 중…';
    const text = await transcribe(res.blob, '작품에 대한 질문');
    $('#aw-ask-input').placeholder = '왜 이 색을 썼을까요?';
    if (text) askDocent(text); else toast('말소리를 알아듣지 못했어요.');
  } catch (e) {
    btn.classList.remove('is-rec');
    $('#aw-ask-input').placeholder = '왜 이 색을 썼을까요?';
    toast(micErr(e), 4500);
  }
});

// ---------------------------------------------------------------------
// 16. 달력
// ---------------------------------------------------------------------
$('#cal-prev').addEventListener('click', () => { state.calYear--; renderCalendar(); });
$('#cal-next').addEventListener('click', () => { state.calYear++; renderCalendar(); });

function renderCalendar() {
  const y = state.calYear;
  const now = new Date();
  $('#cal-year').textContent = y;
  $('#cal-next').disabled = y >= now.getFullYear() + 1;
  const exs = state.exhibitions.filter(e => yearOf(e.visited_on) === y);
  $('#cal-count').textContent = exs.length;
  $('#btn-year-review').disabled = !exs.length;
  const ol = $('#cal-months');
  ol.replaceChildren();
  for (let m = 1; m <= 12; m++) {
    const items = exs.filter(e => monthOf(e.visited_on) === m).sort((a, b) => a.visited_on.localeCompare(b.visited_on));
    const li = document.createElement('li');
    li.className = 'month' + (y === now.getFullYear() && m === now.getMonth() + 1 ? ' is-now' : '');
    const head = document.createElement('div'); head.className = 'month-head';
    const name = document.createElement('span'); name.className = 'month-name'; name.textContent = `${m}월`;
    const cnt = document.createElement('span'); cnt.className = 'month-count'; cnt.textContent = items.length || '';
    head.append(name, cnt);
    const box = document.createElement('div'); box.className = 'month-items';
    items.forEach(e => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'month-item';
      b.textContent = e.title;
      b.title = `${fmtDate(e.visited_on)} ${e.title}`;
      b.addEventListener('click', () => openExhibition(e.id));
      box.append(b);
    });
    li.append(head, box);
    ol.append(li);
  }
}

// ---------------------------------------------------------------------
// 17. 작품 모아 보기
// ---------------------------------------------------------------------
$$('[data-works-filter]').forEach(c => c.addEventListener('click', () => {
  state.worksFilter = c.dataset.worksFilter;
  $$('[data-works-filter]').forEach(x => x.classList.toggle('is-on', x === c));
  renderWorks();
}));
$('#works-search').addEventListener('input', debounce((e) => { state.worksQuery = e.target.value.trim().toLowerCase(); renderWorks(); }, 250));

async function renderWorks() {
  let list = state.artworks.slice().reverse();
  if (state.worksFilter === 'fav') list = list.filter(a => a.favorite);
  if (state.worksQuery) {
    list = list.filter(a => [displayTitle(a), displayArtist(a), exById(a.exhibition_id)?.title].join(' ').toLowerCase().includes(state.worksQuery));
  }
  const urls = await signedUrls(list.map(a => a.photo_path));
  const grid = $('#works-grid');
  grid.replaceChildren();
  list.forEach(a => grid.append(photoItem({
    url: urls[a.photo_path],
    caption: [displayTitle(a), displayArtist(a)].filter(Boolean).join(' · ') || exById(a.exhibition_id)?.title || '',
    fav: a.favorite,
    onClick: () => openArtwork(a.id),
  })));
  $('#works-empty').hidden = list.length > 0;
  $('#works-empty p').textContent = state.artworks.length ? '조건에 맞는 작품이 없어요.' : '아직 남긴 작품이 없어요.';
}

// ---------------------------------------------------------------------
// 18. 한 해 돌아보기
// ---------------------------------------------------------------------
$('#btn-year-review').addEventListener('click', () => { go('year'); renderYear(); });

async function renderYear() {
  const y = state.calYear;
  const exs = state.exhibitions.filter(e => yearOf(e.visited_on) === y);
  const exIds = new Set(exs.map(e => e.id));
  const works = state.artworks.filter(a => exIds.has(a.exhibition_id));
  const favs = works.filter(a => a.favorite);
  const voice = works.reduce((n, a) => n + normAnswers(a).filter(x => x.audio).length, 0);

  $('#yr-year').textContent = y;
  $('#yr-ex').textContent = exs.length;
  $('#yr-works').textContent = works.length;
  $('#yr-favs').textContent = favs.length;
  $('#yr-voice').textContent = voice;

  // 월별 막대
  const counts = Array.from({ length: 12 }, (_, m) => exs.filter(e => monthOf(e.visited_on) === m + 1).length);
  const max = Math.max(1, ...counts);
  const bars = $('#yr-bars');
  bars.replaceChildren();
  counts.forEach((c, i) => {
    const d = document.createElement('div');
    d.className = 'bar' + (c && c === max ? ' is-top' : '');
    const h = Math.round((c / max) * 80); // 가장 많은 달 = 80px
    const b = document.createElement('b'); b.textContent = c || ''; b.style.bottom = `${h + 24}px`;
    const bar = document.createElement('i'); bar.style.height = `${h}px`;
    const s = document.createElement('span'); s.textContent = i + 1;
    d.append(b, bar, s);
    bars.append(d);
  });
  bars.setAttribute('aria-label', counts.map((c, i) => `${i + 1}월 ${c}개`).join(', '));
  const topMonths = counts.map((c, i) => [c, i + 1]).filter(([c]) => c === max && c > 0).map(([, m]) => `${m}월`);
  $('#yr-top-month').textContent = topMonths.length ? `${topMonths.join('·')}에 가장 많이 다녔어요.` : '';

  // 자주 간 곳
  const places = {};
  exs.forEach(e => { const v = (e.venue || '').trim(); if (v) places[v] = (places[v] || 0) + 1; });
  const pl = $('#yr-places');
  pl.replaceChildren();
  Object.entries(places).sort((a, b) => b[1] - a[1]).slice(0, 3).forEach(([v, n]) => {
    const li = document.createElement('li'); li.textContent = v;
    const s = document.createElement('span'); s.textContent = `${n}번`; li.append(s);
    pl.append(li);
  });
  if (!pl.children.length) { const li = document.createElement('li'); li.textContent = '장소를 적은 전시가 없어요'; pl.append(li); }

  // 별 다섯 개
  const best = $('#yr-best');
  best.replaceChildren();
  exs.filter(e => e.rating === 5).forEach(e => {
    const li = document.createElement('li');
    const b = document.createElement('button'); b.type = 'button'; b.textContent = e.title;
    const sm = document.createElement('small'); sm.textContent = [e.venue, fmtDate(e.visited_on)].filter(Boolean).join(' · ');
    b.append(sm); b.addEventListener('click', () => openExhibition(e.id));
    li.append(b); best.append(li);
  });
  if (!best.children.length) { const li = document.createElement('li'); li.className = 'hint'; li.textContent = '별 다섯 개를 준 전시가 아직 없어요.'; best.append(li); }

  // 좋아요한 작품
  const fw = $('#yr-fav-works');
  fw.replaceChildren();
  const urls = await signedUrls(favs.map(a => a.photo_path));
  favs.slice(0, 12).forEach(a => fw.append(photoItem({ url: urls[a.photo_path], caption: '', onClick: () => openArtwork(a.id) })));
  if (!favs.length) { const li = document.createElement('li'); li.className = 'hint'; li.style.gridColumn = '1 / -1'; li.textContent = '하트를 누른 작품이 여기 모여요.'; fw.append(li); }

  // 내가 남긴 한 줄
  const qs = $('#yr-quotes');
  qs.replaceChildren();
  works.filter(a => a.my_note).slice(-8).reverse().forEach(a => {
    const li = document.createElement('li'); li.textContent = a.my_note;
    const sm = document.createElement('small'); sm.textContent = [displayTitle(a), exById(a.exhibition_id)?.title].filter(Boolean).join(' · ');
    li.append(sm); qs.append(li);
  });
  if (!qs.children.length) { const li = document.createElement('li'); li.className = 'hint'; li.textContent = '작품마다 한 줄 감상을 남기면 여기 모여요.'; qs.append(li); }

  const taste = $('#yr-taste');
  taste.classList.add('muted');
  taste.textContent = '기록을 바탕으로 Gemini가 한 문단으로 정리해요.';
  $('#yr-taste-btn').disabled = !exs.length;
}

$('#yr-taste-btn').addEventListener('click', async () => {
  const y = state.calYear;
  const exs = state.exhibitions.filter(e => yearOf(e.visited_on) === y);
  const exIds = new Set(exs.map(e => e.id));
  const works = state.artworks.filter(a => exIds.has(a.exhibition_id));
  const btn = $('#yr-taste-btn'), out = $('#yr-taste');
  btn.disabled = true;
  out.textContent = '정리하는 중…';
  try {
    const r = await api('/api/artwork', {
      body: {
        action: 'year', year: y,
        exhibitions: exs.map(e => ({ title: e.title, venue: e.venue, visited_on: e.visited_on, rating: e.rating, memo: e.memo })),
        works: works.map(a => ({ title: displayTitle(a), artist: displayArtist(a), favorite: a.favorite, note: a.my_note })),
      },
    });
    out.classList.remove('muted');
    out.replaceChildren();
    const p = document.createElement('p'); p.textContent = r.summary; out.append(p);
    if (r.keywords?.length) { const k = document.createElement('p'); k.textContent = r.keywords.map(x => `#${x}`).join('  '); k.style.fontWeight = '800'; out.append(k); }
    if (r.next) { const n = document.createElement('p'); n.className = 'hint'; n.textContent = `다음엔: ${r.next}`; out.append(n); }
  } catch (e) {
    out.textContent = errMsg(e);
  } finally { btn.disabled = false; }
});

// ---------------------------------------------------------------------
// 19. 시작
// ---------------------------------------------------------------------
async function boot() {
  history.replaceState({ depth: 0 }, '');
  if (!sb) {
    $('#boot').hidden = true;
    show('login');
    const err = $('#login-error');
    err.textContent = 'config.js에 Supabase 주소와 publishable key를 넣어 주세요.';
    err.hidden = false;
    return;
  }
  sb.auth.onAuthStateChange((event, session) => {
    // 콜백 안에서 다른 Supabase 호출을 기다리면 멈출 수 있어서 한 박자 미룬다
    setTimeout(() => {
      if (session?.user) { if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') onSignedIn(session.user); }
      else if (event === 'SIGNED_OUT' || event === 'INITIAL_SESSION') onSignedOut();
    }, 0);
  });
  // INITIAL_SESSION이 안 오는 경우 대비
  const { data } = await sb.auth.getSession();
  $('#boot').hidden = true;
  if (data.session?.user) onSignedIn(data.session.user);
  else if (!current) show('login');
}
boot().catch((e) => { console.error(e); $('#boot').hidden = true; show('login'); toast(errMsg(e)); });
