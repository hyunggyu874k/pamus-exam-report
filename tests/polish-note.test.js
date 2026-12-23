/**
 * api/polish-note.js 단위·통합 테스트 (외부 네트워크 호출 없음 — global.fetch 모킹 + 로컬 가짜 Supabase)
 * 실행: node --test tests/*.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.GEMINI_API_KEY = 'test-server-key';
process.env.GEMINI_POLISH_RETRY_BACKOFF_MS = '20';

const handler = require('../api/polish-note.js');
const analyzeHandler = require('../api/analyze.js');

const PRIMARY = 'gemini-3.5-flash-lite';
const FALLBACKS = ['gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite-preview'];
const CHAIN = [PRIMARY, ...FALLBACKS];

const MEMO = '어휘력이 향상했고 스피킹이 자연스러움';
const POLISHED = '서준이가 요즘 어휘력이 많이 향상되었고, 스피킹도 한결 자연스러워졌습니다. 수업에서 자신 있게 말하는 모습이 보여 다음 시간이 더 기대됩니다.';

function makeRes() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(chunk) { this.body = chunk == null ? '' : String(chunk); }
  };
}

function jsonResponse(status, obj) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
}

function geminiOk(text = POLISHED) {
  return jsonResponse(200, {
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }]
  });
}

function geminiHighDemand() {
  return jsonResponse(503, {
    error: { code: 503, message: 'This model is currently experiencing high demand. Please try again later.', status: 'UNAVAILABLE' }
  });
}

function geminiQuota() {
  return jsonResponse(429, {
    error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' }
  });
}

function modelFromUrl(url) {
  return decodeURIComponent(url.split('/models/')[1].split(':')[0]);
}

async function callPost(body = { memo: MEMO, tone: 'praise' }) {
  const res = makeRes();
  await handler({ method: 'POST', body }, res);
  return { res, json: res.body ? JSON.parse(res.body) : null };
}

function resetEnv() {
  delete process.env.GEMINI_MODEL;
  delete process.env.GEMINI_FALLBACK_MODELS;
  delete process.env.GEMINI_POLISH_TOTAL_BUDGET_MS;
  delete process.env.GEMINI_POLISH_FIRST_TIMEOUT_MS;
  delete process.env.GEMINI_POLISH_FALLBACK_TIMEOUT_MS;
  delete process.env.GEMINI_POLISH_MIN_ATTEMPT_MS;
  process.env.GEMINI_POLISH_RETRY_BACKOFF_MS = '20';
  process.env.GEMINI_API_KEY = 'test-server-key';
}

// ---------- 가짜 Supabase(PostgREST) 서버 ----------
const db = { academies: new Map(), logs: [], nextLogId: 1 };
let server;
let baseUrl;
let forceLogFailure = false;

function parseFilters(params) {
  const filters = [];
  params.forEach((value, key) => {
    if (['select', 'order', 'limit', 'offset', 'columns'].includes(key)) return;
    if (value.startsWith('eq.')) filters.push((row) => String(row[key]) === value.slice(3));
    else if (value === 'is.true') filters.push((row) => row[key] === true);
    else if (value === 'is.false') filters.push((row) => row[key] === false);
    else if (value.startsWith('gte.')) {
      const raw = value.slice(4);
      if (/^-?\d+(\.\d+)?$/.test(raw)) filters.push((row) => Number(row[key]) >= Number(raw));
      else filters.push((row) => Date.parse(row[key]) >= Date.parse(raw));
    } else if (value.startsWith('gt.')) {
      const raw = value.slice(3);
      if (/^-?\d+(\.\d+)?$/.test(raw)) filters.push((row) => Number(row[key]) > Number(raw));
      else filters.push((row) => Date.parse(row[key]) > Date.parse(raw));
    }
  });
  return filters;
}

function tableRows(table) {
  if (table === 'pamus_academies') return Array.from(db.academies.values());
  if (table === 'pamus_usage_logs') return db.logs;
  return null;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function startFakeSupabase() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const u = new URL(req.url, 'http://localhost');
        const m = /^\/rest\/v1\/([a-z_]+)$/.exec(u.pathname);
        if (!m) return send(res, 404, { message: 'not found' });
        const table = m[1];
        const all = tableRows(table);
        if (!all) return send(res, 404, { message: 'unknown table' });
        const filters = parseFilters(u.searchParams);
        const matched = all.filter((row) => filters.every((f) => f(row)));
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const limit = Number(u.searchParams.get('limit') || 0);

        if (req.method === 'HEAD') {
          return send(res, 200, undefined, { 'Content-Range': matched.length ? `0-0/${matched.length}` : '*/0' });
        }
        if (req.method === 'GET') {
          let rows = matched.slice();
          if (limit) rows = rows.slice(0, limit);
          return send(res, 200, rows, { 'Content-Range': `0-${Math.max(0, rows.length - 1)}/${matched.length}` });
        }
        if (req.method === 'POST' && table === 'pamus_usage_logs') {
          if (forceLogFailure) return send(res, 500, { message: 'simulated log failure' });
          if (!db.academies.has(rawBody ? JSON.parse(rawBody).code : '')) {
            return send(res, 409, { code: '23503', message: 'foreign key constraint' });
          }
          const body = JSON.parse(rawBody);
          const row = {
            id: db.nextLogId++, code: body.code, academy_name: body.academy_name ?? null,
            image_count: body.image_count ?? null, model: body.model ?? null, ok: body.ok === true,
            status_code: body.status_code ?? null, elapsed_ms: body.elapsed_ms ?? null,
            created_at: new Date().toISOString()
          };
          db.logs.push(row);
          return send(res, 201);
        }
        return send(res, 405, { message: 'unsupported' });
      });
    });
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}

const realFetch = globalThis.fetch;

function installFetch() {
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      return jsonResponse(500, { error: { message: 'gemini mock not configured for this test' } });
    }
    return realFetch(url, init);
  };
}

function resetDb() {
  db.academies.clear();
  db.logs = [];
  db.nextLogId = 1;
  db.academies.set('pamus-gileum', {
    code: 'pamus-gileum', name: '파머스영어 길음캠퍼스', memo: null, active: true, monthly_limit: null,
    created_at: new Date().toISOString()
  });
  forceLogFailure = false;
}

test.before(async () => {
  await startFakeSupabase();
  installFetch();
});

test.after(() => { if (server) server.close(); });

test.beforeEach(() => {
  resetDb();
  resetEnv();
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.REQUIRE_ACADEMY_CODE;
});

test.afterEach(() => { resetEnv(); });

// ---------------------------------------------------------------------------
// 순수 도우미
// ---------------------------------------------------------------------------
test('nameWithJosa: 받침 유무에 맞는 한국어 조사(서준이가 / 지수가)', () => {
  assert.equal(handler.nameWithJosa('김서준'), '김서준이가');
  assert.equal(handler.nameWithJosa('김지수'), '김지수가');
  assert.equal(handler.nameWithJosa('박별'), '박별이가');
  assert.equal(handler.nameWithJosa(''), '');
});

test('normalizeTone: 칩 별칭(cheer/care)을 정식 tone(encourage/focus)으로 매핑하고 모르면 praise', () => {
  assert.equal(handler.normalizeTone('praise'), 'praise');
  assert.equal(handler.normalizeTone('cheer'), 'encourage');
  assert.equal(handler.normalizeTone('care'), 'focus');
  assert.equal(handler.normalizeTone('ENCOURAGE'), 'encourage');
  assert.equal(handler.normalizeTone('focus'), 'focus');
  assert.equal(handler.normalizeTone('이상한값'), 'praise');
  assert.equal(handler.normalizeTone(''), 'praise');
});

test('buildPrompt: 메모·말투 방향·이름 조사·AI 티 금지 규칙이 들어간다', () => {
  const p = handler.buildPrompt({ memo: MEMO, tone: 'praise', studentName: '김서준', grade: '중2' });
  assert.match(p, /한국 학원의 따뜻한 영어 담당 선생님/);
  assert.match(p, /2~3문장\(공백 포함 90~180자\)/);
  assert.match(p, /어휘력이 향상했고 스피킹이 자연스러움/);
  assert.match(p, /칭찬·격려형/);
  // 가명화: 실제 이름은 프롬프트에 절대 들어가지 않고 __STUDENT__ 토큰만 쓰입니다.
  assert.doesNotMatch(p, /김서준/);
  assert.match(p, /__STUDENT__/);
  assert.match(p, /딱 1회만 부르고/);
  assert.match(p, /학년: 중2/);
  // AI 티 금지 규칙
  assert.match(p, /빛나는 미래/);
  assert.match(p, /무한한 가능성/);
  assert.match(p, /열정적으로/);
  assert.match(p, /확인했습니다/);
  assert.match(p, /이모지/);
  assert.match(p, /지어내지 않습니다/);
  assert.match(p, /어머님/);
  assert.match(p, /호칭이나 인사말로 시작하지 않고/);

  const cheer = handler.buildPrompt({ memo: MEMO, tone: 'encourage', studentName: '김지수' });
  assert.match(cheer, /아쉬움·응원형/);
  assert.doesNotMatch(cheer, /김지수/);
  assert.match(cheer, /__STUDENT__/);
  assert.doesNotMatch(cheer, /학년:/);

  const focus = handler.buildPrompt({ memo: MEMO, tone: 'focus' });
  assert.match(focus, /집중 관리형/);
  assert.match(focus, /학생 이름: 없음/);
});

test('cleanPolished: 감싼 따옴표·머리말·불릿·굵게를 벗기고 빈 값을 처리한다', () => {
  assert.equal(handler.cleanPolished('"서준이가 요즘 스피킹이 자연스러워졌습니다."'), '서준이가 요즘 스피킹이 자연스러워졌습니다.');
  assert.equal(handler.cleanPolished('“서준이가 요즘 스피킹이 자연스러워졌습니다.”'), '서준이가 요즘 스피킹이 자연스러워졌습니다.');
  assert.equal(handler.cleanPolished('선생님 한마디: 서준이가 요즘 스피킹이 자연스러워졌습니다.'), '서준이가 요즘 스피킹이 자연스러워졌습니다.');
  assert.equal(handler.cleanPolished('- **서준이**가 요즘 스피킹이 자연스러워졌습니다.'), '서준이가 요즘 스피킹이 자연스러워졌습니다.');
  assert.equal(handler.cleanPolished('   '), '');
  assert.equal(handler.cleanPolished(null), '');
  // 400자를 넘으면 문장 경계에서 자름
  const long = '가'.repeat(300) + ' 문장입니다. ' + '나'.repeat(200) + ' 끝.';
  const cleaned = handler.cleanPolished(long);
  assert.ok(cleaned.length <= 400);
  assert.ok(!cleaned.endsWith('나'));
});

// ---------------------------------------------------------------------------
// 기본 검증 · 성공 경로
// ---------------------------------------------------------------------------
test('GET /api/polish-note 는 모델 체인과 상태 정보를 반환한다', async () => {
  const res = makeRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.service, 'pamus-exam-report-polish-note');
  assert.equal(body.model, PRIMARY);
  assert.deepEqual(body.fallbackModels, FALLBACKS);
  assert.deepEqual(body.models, CHAIN);
  assert.deepEqual(body.tones, ['praise', 'encourage', 'focus']);
});

test('메모가 없거나 너무 짧으면 400 MEMO_REQUIRED, 400자를 넘으면 400 MEMO_TOO_LONG (Gemini 호출 없음)', async () => {
  let calls = 0;
  global.fetch = async (url, init) => { if (String(url).includes('generativelanguage')) calls++; return realFetch(url, init); };

  const none = await callPost({ tone: 'praise' });
  assert.equal(none.res.statusCode, 400);
  assert.equal(none.json.code, 'MEMO_REQUIRED');
  assert.match(none.json.error, /메모/);

  const short = await callPost({ memo: ' 어 ' });
  assert.equal(short.res.statusCode, 400);
  assert.equal(short.json.code, 'MEMO_REQUIRED');

  const tooLong = await callPost({ memo: '가'.repeat(401), tone: 'praise' });
  assert.equal(tooLong.res.statusCode, 400);
  assert.equal(tooLong.json.code, 'MEMO_TOO_LONG');
  assert.equal(calls, 0);
});

test('API 키가 없으면 400 NO_API_KEY', async () => {
  delete process.env.GEMINI_API_KEY;
  const { res, json } = await callPost({ memo: MEMO, tone: 'praise' });
  assert.equal(res.statusCode, 400);
  assert.equal(json.code, 'NO_API_KEY');
});

test('POST /api/polish-note: 메모와 말투로 Gemini 를 호출해 다듬은 문장을 200 으로 반환한다', async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      calls.push({ model: modelFromUrl(url), url, init, body: JSON.parse(init.body) });
      return geminiOk(`"${POLISHED}"`);
    }
    return realFetch(url, init);
  };

  const { res, json } = await callPost({ memo: MEMO, tone: 'praise', studentName: '김서준', grade: '중2' });
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  // 전체를 감싼 따옴표는 서버에서 제거됩니다.
  assert.equal(json.polished, POLISHED);
  assert.equal(json.meta.model, PRIMARY);
  assert.equal(json.meta.fallbackUsed, false);
  assert.equal(json.meta.tone, 'praise');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, PRIMARY);
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'test-server-key');
  assert.ok(calls[0].url.endsWith(':generateContent'));
  const prompt = calls[0].body.contents[0].parts[0].text;
  assert.match(prompt, /어휘력이 향상했고 스피킹이 자연스러움/);
  assert.match(prompt, /__STUDENT__/);
  assert.doesNotMatch(prompt, /김서준/); // 실명이 실수로 와도 프롬프트에 남지 않음
  assert.match(prompt, /칭찬·격려형/);
  assert.equal(json.meta.privacy.nameNeutralized, true);
  // 텍스트 응답: JSON 스키마/responseMimeType 없이 본문만 받습니다.
  assert.equal(calls[0].body.generationConfig.responseMimeType, undefined);
  assert.equal(calls[0].body.generationConfig.responseSchema, undefined);
  assert.ok(calls[0].body.generationConfig.maxOutputTokens >= 256);
  assert.ok(!res.body.includes('test-server-key'));
});

test('tone encourage / focus 와 별칭 cheer / care 모두 해당 말투 프롬프트로 호출된다', async () => {
  const prompts = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      prompts.push(JSON.parse(init.body).contents[0].parts[0].text);
      return geminiOk(POLISHED);
    }
    return realFetch(url, init);
  };

  const e1 = await callPost({ memo: MEMO, tone: 'encourage', studentName: '김서준' });
  assert.equal(e1.res.statusCode, 200);
  assert.equal(e1.json.meta.tone, 'encourage');
  assert.match(prompts[0], /아쉬움·응원형/);

  const f1 = await callPost({ memo: MEMO, tone: 'care', studentName: '김서준' });
  assert.equal(f1.res.statusCode, 200);
  assert.equal(f1.json.meta.tone, 'focus');
  assert.match(prompts[1], /집중 관리형/);

  const c1 = await callPost({ memo: MEMO, tone: 'cheer' });
  assert.equal(c1.json.meta.tone, 'encourage');
  assert.match(prompts[2], /아쉬움·응원형/);
});

// ---------------------------------------------------------------------------
// 폴백 · 오류 처리 (/api/analyze 와 같은 규칙)
// ---------------------------------------------------------------------------
test('1차 모델이 503 high demand 면 다음 예비 모델로 자동 폴백해 200 성공', async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      const model = modelFromUrl(url);
      calls.push(model);
      return model === PRIMARY ? geminiHighDemand() : geminiOk();
    }
    return realFetch(url, init);
  };

  const t0 = Date.now();
  const { res, json } = await callPost({ memo: MEMO, tone: 'praise' });
  const elapsed = Date.now() - t0;
  assert.equal(res.statusCode, 200);
  assert.equal(json.polished, POLISHED);
  assert.equal(json.meta.model, 'gemini-3.1-flash-lite');
  assert.equal(json.meta.fallbackUsed, true);
  assert.deepEqual(json.meta.attemptedModels, [PRIMARY, 'gemini-3.1-flash-lite']);
  assert.equal(json.meta.attempts[0].status, 503);
  assert.equal(json.meta.attempts[1].ok, true);
  assert.ok(elapsed >= 15, `백오프가 적용되어야 합니다 (elapsed=${elapsed}ms)`);
});

test('모든 모델이 503 이면 503 GEMINI_UNAVAILABLE 한국어 안내, 모두 429 면 429 GEMINI_QUOTA', async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      calls.push(modelFromUrl(url));
      return geminiHighDemand();
    }
    return realFetch(url, init);
  };
  const down = await callPost({ memo: MEMO, tone: 'praise' });
  assert.equal(down.res.statusCode, 503);
  assert.equal(down.json.code, 'GEMINI_UNAVAILABLE');
  assert.deepEqual(calls, CHAIN);
  assert.match(down.json.message, /[가-힣]/);
  assert.doesNotMatch(down.json.message, /high demand|UNAVAILABLE|Please try again later/i);

  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) return geminiQuota();
    return realFetch(url, init);
  };
  const quota = await callPost({ memo: MEMO, tone: 'praise' });
  assert.equal(quota.res.statusCode, 429);
  assert.equal(quota.json.code, 'GEMINI_QUOTA');
});

test('API 키 오류(400 API key not valid)는 재시도 없이 401 INVALID_API_KEY 로 끝나고 키를 노출하지 않는다', async () => {
  let calls = 0;
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      calls++;
      return jsonResponse(400, { error: { code: 400, message: `API key not valid. key=${init.headers['x-goog-api-key']}` } });
    }
    return realFetch(url, init);
  };
  const { res, json } = await callPost({ memo: MEMO, tone: 'praise' });
  assert.equal(res.statusCode, 401);
  assert.equal(json.code, 'INVALID_API_KEY');
  assert.equal(calls, 1);
  assert.ok(!res.body.includes('test-server-key'));
});

test('빈 응답이면 재시도 없이 502 EMPTY_RESPONSE', async () => {
  let calls = 0;
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      calls++;
      return jsonResponse(200, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] });
    }
    return realFetch(url, init);
  };
  const { res, json } = await callPost({ memo: MEMO, tone: 'praise' });
  assert.equal(res.statusCode, 502);
  assert.equal(json.code, 'EMPTY_RESPONSE');
  assert.equal(calls, 1);
});

test('서버 키가 없으면 BYOK(apiKey)로 호출하고 응답에 키를 노출하지 않는다', async () => {
  delete process.env.GEMINI_API_KEY;
  let seenKey = '';
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      seenKey = init.headers['x-goog-api-key'];
      return geminiOk();
    }
    return realFetch(url, init);
  };
  const { res, json } = await callPost({ memo: MEMO, tone: 'praise', apiKey: 'byok-client-key-123' });
  assert.equal(res.statusCode, 200);
  assert.equal(seenKey, 'byok-client-key-123');
  assert.equal(json.meta.keySource, 'client');
  assert.ok(!res.body.includes('byok-client-key-123'));
});

// ---------------------------------------------------------------------------
// 가명화(개인정보 차단) — 서버 이중 안전장치
// ---------------------------------------------------------------------------
test('가명화: studentName "__STUDENT__" + 이름이 든 메모 → 프롬프트에는 토큰만 남고 실명·이름 부분은 사라진다', async () => {
  let promptSeen = '';
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      promptSeen = JSON.parse(init.body).contents[0].parts[0].text;
      return geminiOk('__STUDENT__이가 요즘 어휘력이 많이 향상되었고, 스피킹도 한결 자연스러워졌습니다.');
    }
    return realFetch(url, init);
  };

  const { res, json } = await callPost({
    // 실제 클라이언트(lib/privacy.js buildPolishRequestPayload)가 이름을 토큰으로 바꿔 보내는 본문
    memo: '__STUDENT__이가 어휘력이 향상했고 __STUDENT__이는 스피킹도 자연스러워짐',
    tone: 'praise',
    studentName: '__STUDENT__',
    grade: '중2'
  });
  assert.equal(res.statusCode, 200);
  assert.ok(!promptSeen.includes('김서준'));
  assert.ok(!promptSeen.includes('서준'));
  assert.match(promptSeen, /__STUDENT__이가 어휘력이 향상했고/);
  assert.match(promptSeen, /학생 이름: __STUDENT__/);
  // 응답에는 토큰이 그대로 남아 브라우저가 이름으로 복원할 수 있습니다.
  assert.match(json.polished, /__STUDENT__이가/);
  assert.equal(json.meta.privacy.placeholderUsed, true);
  assert.ok(!res.body.includes('김서준')); // 응답 본문에도 실명 없음
});

test('가명화 이중 안전장치: 클라이언트가 실수로 실명(studentName)을 보내도 프롬프트·응답에 실명이 남지 않는다', async () => {
  let promptSeen = '';
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      promptSeen = JSON.parse(init.body).contents[0].parts[0].text;
      return geminiOk('__STUDENT__가 수업에 열심히 참여했습니다.');
    }
    return realFetch(url, init);
  };
  const { res, json } = await callPost({
    memo: '김지수가 수업에 열심히 참여함',
    tone: 'praise',
    studentName: '김지수'
  });
  assert.equal(res.statusCode, 200);
  assert.ok(!promptSeen.includes('김지수'));
  assert.ok(!promptSeen.includes('지수'));
  assert.match(promptSeen, /__STUDENT__/);
  assert.equal(json.meta.privacy.nameNeutralized, true);
  assert.equal(json.meta.privacy.placeholderUsed, true);
  assert.ok(!res.body.includes('김지수'));
});

// ---------------------------------------------------------------------------
// 학원 초대 코드 · 사용 로그 · 월 한도 분리
// ---------------------------------------------------------------------------
function enableDb() {
  process.env.SUPABASE_URL = baseUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
}

test('초대 코드 검증: DB 설정 시 없음/형식 오류/없는 코드 401, 중지 403 (Gemini 호출·로그 없음)', async () => {
  enableDb();
  let calls = 0;
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) { calls++; return geminiOk(); }
    return realFetch(url, init);
  };

  const none = await callPost({ memo: MEMO, tone: 'praise' });
  assert.equal(none.res.statusCode, 401);
  assert.equal(none.json.code, 'ACADEMY_CODE_REQUIRED');

  const badFormat = await callPost({ memo: MEMO, tone: 'praise', academyCode: 'x' });
  assert.equal(badFormat.res.statusCode, 401);
  assert.equal(badFormat.json.code, 'INVALID_ACADEMY_CODE');

  const unknown = await callPost({ memo: MEMO, tone: 'praise', academyCode: 'pamus-nope' });
  assert.equal(unknown.res.statusCode, 401);
  assert.equal(unknown.json.code, 'INVALID_ACADEMY_CODE');

  db.academies.get('pamus-gileum').active = false;
  const inactive = await callPost({ memo: MEMO, tone: 'praise', academyCode: 'pamus-gileum' });
  assert.equal(inactive.res.statusCode, 403);
  assert.equal(inactive.json.code, 'ACADEMY_INACTIVE');

  assert.equal(calls, 0);
  assert.equal(db.logs.length, 0);
});

test('초대 코드가 유효하면 200 + 사용 로그 1건(image_count 0, ok true)이 남는다', async () => {
  enableDb();
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) return geminiOk();
    return realFetch(url, init);
  };

  const { res, json } = await callPost({ memo: MEMO, tone: 'praise', academyCode: 'PAMUS-Gileum ' });
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  assert.deepEqual(json.meta.academy, { code: 'pamus-gileum', name: '파머스영어 길음캠퍼스' });
  assert.equal(db.logs.length, 1);
  const log = db.logs[0];
  assert.equal(log.code, 'pamus-gileum');
  assert.equal(log.image_count, 0);
  assert.equal(log.ok, true);
  assert.equal(log.status_code, 200);
  assert.equal(log.model, PRIMARY);
});

test('다듬기 실패도 실패 로그(image_count 0, ok false)로 남고, 로깅 실패는 응답을 망가뜨리지 않는다', async () => {
  enableDb();
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) return geminiHighDemand();
    return realFetch(url, init);
  };
  const fail = await callPost({ memo: MEMO, tone: 'praise', academyCode: 'pamus-gileum' });
  assert.equal(fail.res.statusCode, 503);
  assert.equal(db.logs.length, 1);
  assert.equal(db.logs[0].ok, false);
  assert.equal(db.logs[0].status_code, 503);
  assert.equal(db.logs[0].image_count, 0);

  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) return geminiOk();
    return realFetch(url, init);
  };
  forceLogFailure = true;
  const ok = await callPost({ memo: MEMO, tone: 'praise', academyCode: 'pamus-gileum' });
  forceLogFailure = false;
  assert.equal(ok.res.statusCode, 200);
  assert.equal(ok.json.ok, true);
});

test('REQUIRE_ACADEMY_CODE=false 면 코드 없이도 다듬기 가능(로깅 없음)', async () => {
  enableDb();
  process.env.REQUIRE_ACADEMY_CODE = 'false';
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) return geminiOk();
    return realFetch(url, init);
  };
  const noCode = await callPost({ memo: MEMO, tone: 'praise' });
  assert.equal(noCode.res.statusCode, 200);
  assert.equal(db.logs.length, 0);
});

test('월 한도(monthly_limit)는 시험지 AI 분석(image_count ≥ 1)만 집계 — 다듬기(image_count 0)는 한도를 잡아먹지 않는다', async () => {
  enableDb();
  db.academies.get('pamus-gileum').monthly_limit = 1;
  const IMG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const REPORT = {
    name: '김서준', school: '길음중학교', grade: '중2', period: '2026년 2학기 기말고사', score: 85, maxScore: 100, delta: '',
    areas: { vocab: { correct: 8, total: 10 }, grammar: { correct: 6, total: 8 }, reading: { correct: 7, total: 9 }, writing: { correct: 3, total: 3 } },
    wrongs: [], improve: '보완', homeCoach: '코칭', examTrend: '경향', strengths: '강점', roadmap: []
  };
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      const u = String(url);
      if (u.includes('polish') || JSON.parse(init.body).contents[0].parts[0].text.includes('담당 선생님 한마디')) return geminiOk();
      return jsonResponse(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(REPORT) }] } }] });
    }
    return realFetch(url, init);
  };

  // 1) 다듬기 3번 성공 → 로그 3건(image_count 0)
  for (let i = 0; i < 3; i++) {
    const p = await callPost({ memo: MEMO, tone: 'praise', academyCode: 'pamus-gileum' });
    assert.equal(p.res.statusCode, 200);
  }
  assert.equal(db.logs.length, 3);
  assert.ok(db.logs.every((l) => l.image_count === 0 && l.ok === true));

  // 2) 시험지 분석 1차 성공 (한도 1회 중 0회 사용 상태여야 함)
  const res1 = makeRes();
  await analyzeHandler({ method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } }, res1);
  assert.equal(res1.statusCode, 200);
  assert.equal(db.logs.length, 4);
  assert.equal(db.logs[3].image_count, 1);

  // 3) 시험지 분석 2차는 월 한도 초과 429
  const res2 = makeRes();
  await analyzeHandler({ method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } }, res2);
  assert.equal(res2.statusCode, 429);
  assert.equal(JSON.parse(res2.body).code, 'MONTHLY_LIMIT_EXCEEDED');

  // 4) 한도를 다 써도 다듬기는 계속 사용 가능
  const p2 = await callPost({ memo: MEMO, tone: 'focus', academyCode: 'pamus-gileum' });
  assert.equal(p2.res.statusCode, 200);
});
