// =====================================================================
// 전시 다이어리 · api/_lib.js
// 서버 함수 공용 도구. 파일 이름이 _로 시작해서 Vercel이 주소로 열지 않는다.
// 키는 모두 Vercel 환경 변수에서만 읽는다.
// =====================================================================

const env = (k, d = '') => (process.env[k] ?? d).trim();

export const CONFIG = {
  supabaseUrl: env('SUPABASE_URL').replace(/\/+$/, ''),
  supabaseKey: env('SUPABASE_KEY'),
  geminiKey: env('GEMINI_API_KEY'),
  geminiModel: env('GEMINI_MODEL', 'gemini-3.6-flash') || 'gemini-3.6-flash',
  dailyLimit: Math.max(1, parseInt(env('DAILY_AI_LIMIT', '30'), 10) || 30),
  // 모든 계정을 합친 하루 한도. 봇이 계정을 많이 만들어도 여기서 멈춘다. 0이면 없음.
  globalLimit: Math.max(0, parseInt(env('GLOBAL_DAILY_AI_LIMIT', '500'), 10) || 0),
  allowedEmails: env('ALLOWED_EMAILS').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  bucket: 'art-photos',
};

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/** 오류를 화면용 한국어 메시지로 바꿔 보낸다. 내부 사정(키, 스택)은 로그에만. */
export function fail(res, err) {
  const status = err instanceof HttpError ? err.status : 500;
  if (status >= 500) console.error('[api]', err);
  send(res, status, {
    error: err instanceof HttpError ? err.message : '서버에서 문제가 생겼어요. 잠시 뒤 다시 해 주세요.',
    code: err?.code || undefined,
  });
}

export function requireEnv(...keys) {
  const missing = keys.filter(k => !CONFIG[k]);
  if (missing.length) {
    console.error('[api] missing env', missing);
    throw new HttpError(500, '서버 설정(환경 변수)이 비어 있어요. Vercel 설정을 확인해 주세요.', 'env_missing');
  }
}

async function fetchWithTimeout(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  finally { clearTimeout(t); }
}

// ---------------------------------------------------------------------
// 로그인 확인: Supabase에 토큰을 보내 사용자를 받아 온다.
// ---------------------------------------------------------------------
export async function requireUser(req) {
  requireEnv('supabaseUrl', 'supabaseKey');
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token) throw new HttpError(401, '로그인이 필요해요.', 'no_token');

  const r = await fetchWithTimeout(`${CONFIG.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: CONFIG.supabaseKey, Authorization: `Bearer ${token}` },
  }, 10000);
  if (r.status === 401 || r.status === 403) throw new HttpError(401, '로그인이 만료됐어요. 다시 로그인해 주세요.', 'bad_token');
  if (!r.ok) throw new HttpError(502, '로그인 확인에 실패했어요.', 'auth_upstream');
  const user = await r.json();
  if (!user?.id) throw new HttpError(401, '로그인이 필요해요.', 'bad_token');

  if (CONFIG.allowedEmails.length && !CONFIG.allowedEmails.includes((user.email || '').toLowerCase())) {
    throw new HttpError(403, '이 계정은 AI 기능을 쓸 수 없어요.', 'not_allowed');
  }
  return { id: user.id, email: user.email, token };
}

// ---------------------------------------------------------------------
// 하루 사용량: 1 올리고, 한도면 429
// ---------------------------------------------------------------------
export async function useQuota(user) {
  const r = await fetchWithTimeout(`${CONFIG.supabaseUrl}/rest/v1/rpc/bump_ai_usage`, {
    method: 'POST',
    headers: {
      apikey: CONFIG.supabaseKey,
      Authorization: `Bearer ${user.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ p_limit: CONFIG.dailyLimit, p_global: CONFIG.globalLimit }),
  }, 10000);
  if (!r.ok) {
    console.error('[api] bump_ai_usage', r.status, await r.text().catch(() => ''));
    throw new HttpError(502, '사용량 확인에 실패했어요. SQL(01_tables.sql)을 실행했는지 확인해 주세요.', 'quota_upstream');
  }
  const n = await r.json();
  if (n === -2) {
    throw new HttpError(429, '오늘은 전체 AI 사용량이 다 찼어요. 내일 다시 쓸 수 있어요.', 'quota_global');
  }
  if (typeof n !== 'number' || n < 0) {
    throw new HttpError(429, `오늘 AI 사용량(${CONFIG.dailyLimit}회)을 다 썼어요. 내일 다시 쓸 수 있어요.`, 'quota');
  }
  return { used: n, limit: CONFIG.dailyLimit };
}

// ---------------------------------------------------------------------
// Storage에서 내 파일 받기 (사용자 토큰으로 → 버킷 정책이 본인 파일만 허용)
// ---------------------------------------------------------------------
export async function downloadOwnFile(user, path, maxBytes = 6 * 1024 * 1024) {
  if (typeof path !== 'string' || !path || path.length > 400 || path.includes('..') || !path.startsWith(`${user.id}/`)) {
    throw new HttpError(400, '사진 경로가 올바르지 않아요.', 'bad_path');
  }
  const url = `${CONFIG.supabaseUrl}/storage/v1/object/authenticated/${CONFIG.bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const r = await fetchWithTimeout(url, {
    headers: { apikey: CONFIG.supabaseKey, Authorization: `Bearer ${user.token}` },
  }, 20000);
  if (r.status === 404 || r.status === 400) throw new HttpError(404, '사진을 찾을 수 없어요.', 'no_file');
  if (!r.ok) throw new HttpError(502, '사진을 불러오지 못했어요.', 'storage_upstream');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw new HttpError(413, '사진이 너무 커요.', 'too_big');
  const mime = (r.headers.get('content-type') || 'image/jpeg').split(';')[0];
  return { mime, data: buf.toString('base64') };
}

// ---------------------------------------------------------------------
// Gemini 호출 (REST). schema가 있으면 JSON 형식을 고정한다.
// ---------------------------------------------------------------------
export async function gemini({ system, parts, schema, tools, temperature = 0.4, maxTokens = 2048, timeoutMs = 50000 }) {
  requireEnv('geminiKey');
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature, maxOutputTokens: maxTokens },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (schema) {
    body.generationConfig.responseMimeType = 'application/json';
    body.generationConfig.responseSchema = schema;
  }
  if (tools) body.tools = tools;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(CONFIG.geminiModel)}:generateContent`;
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': CONFIG.geminiKey },
        body: JSON.stringify(body),
      }, timeoutMs);
    } catch (e) {
      lastErr = new HttpError(504, 'AI 응답이 늦어요. 잠시 뒤 다시 해 주세요.', 'gemini_timeout');
      continue;
    }
    if (r.ok) {
      const data = await r.json();
      const cand = data?.candidates?.[0];
      const text = (cand?.content?.parts || []).filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('');
      if (!text) {
        const reason = cand?.finishReason || data?.promptFeedback?.blockReason || 'EMPTY';
        console.error('[gemini] empty', reason);
        throw new HttpError(502, reason === 'SAFETY' || reason === 'PROHIBITED_CONTENT'
          ? '이 사진은 AI가 해설하지 않았어요. 다른 사진으로 해 보세요.'
          : 'AI가 빈 답을 보냈어요. 다시 해 주세요.', 'gemini_empty');
      }
      return { text, grounding: cand?.groundingMetadata || null };
    }
    const errText = await r.text().catch(() => '');
    console.error('[gemini]', r.status, errText.slice(0, 500));
    if (r.status === 429) { lastErr = new HttpError(429, 'AI가 지금 바빠요(무료 사용량 한도). 1분 뒤 다시 해 주세요.', 'gemini_rate'); }
    else if (r.status >= 500) { lastErr = new HttpError(502, 'AI 서버가 잠시 불안정해요. 다시 해 주세요.', 'gemini_upstream'); }
    else if (r.status === 404) { throw new HttpError(500, `AI 모델(${CONFIG.geminiModel})을 찾을 수 없어요. GEMINI_MODEL 값을 확인해 주세요.`, 'gemini_model'); }
    else if (r.status === 400 || r.status === 403) { throw new HttpError(500, 'AI 요청이 거절됐어요. GEMINI_API_KEY와 모델 이름을 확인해 주세요.', 'gemini_bad'); }
    else { lastErr = new HttpError(502, 'AI 요청에 실패했어요.', 'gemini_other'); }
    if (r.status !== 429 && r.status < 500) break;
    await new Promise(ok => setTimeout(ok, 1200));
  }
  throw lastErr;
}

/** 모델이 ```json 으로 감싸거나 앞뒤에 말을 붙여도 JSON만 꺼낸다. */
export function parseJsonLoose(text) {
  try { return JSON.parse(text); } catch {}
  const s = text.replace(/```(?:json)?/gi, '');
  const start = s.search(/[\[{]/);
  if (start < 0) return null;
  const open = s[start], close = open === '{' ? '}' : ']';
  const end = s.lastIndexOf(close);
  if (end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

export const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

export function readBody(req) {
  const b = req.body;
  if (b && typeof b === 'object') return b;
  if (typeof b === 'string') { try { return JSON.parse(b); } catch { return {}; } }
  return {};
}
