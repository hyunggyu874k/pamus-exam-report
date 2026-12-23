/**
 * 초대 코드 · 사용량 DB · 관리자 API 통합 테스트
 * - 로컬 HTTP 서버로 가짜 PostgREST(Supabase REST)를 띄워 실제 fetch 경로를 그대로 검증합니다.
 * - Gemini 호출은 global.fetch 래퍼에서 가짜 응답으로 대체합니다. 외부 네트워크 없음.
 * 실행: node --test tests/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.GEMINI_API_KEY = 'test-server-key';
process.env.GEMINI_RETRY_BACKOFF_MS = '10';
process.env.ADMIN_PASSWORD = 'admin-test-password-123';

const realFetch = globalThis.fetch;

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
    else if (value === 'is.null') filters.push((row) => row[key] === null);
    else if (value.startsWith('gte.')) {
      const raw = value.slice(4);
      if (/^-?\d+(\.\d+)?$/.test(raw)) filters.push((row) => Number(row[key]) >= Number(raw));
      else filters.push((row) => Date.parse(row[key]) >= Date.parse(raw));
    }
    else if (value.startsWith('gt.')) {
      const raw = value.slice(3);
      if (/^-?\d+(\.\d+)?$/.test(raw)) filters.push((row) => Number(row[key]) > Number(raw));
      else filters.push((row) => Date.parse(row[key]) > Date.parse(raw));
    }
    else if (value.startsWith('lt.')) filters.push((row) => Date.parse(row[key]) < Date.parse(value.slice(3)));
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
        const prefer = String(req.headers.prefer || '');
        const order = u.searchParams.get('order');
        const limit = Number(u.searchParams.get('limit') || 0);

        if (req.method === 'HEAD') {
          const count = matched.length;
          return send(res, 200, undefined, {
            'Content-Range': count ? `0-0/${count}` : '*/0'
          });
        }
        if (req.method === 'GET') {
          let rows = matched.slice();
          if (order) {
            const [col, dir] = order.split('.');
            rows.sort((a, b) => (dir === 'desc' ? -1 : 1) * String(a[col]).localeCompare(String(b[col])));
          }
          if (limit) rows = rows.slice(0, limit);
          return send(res, 200, rows, { 'Content-Range': `0-${Math.max(0, rows.length - 1)}/${matched.length}` });
        }
        if (req.method === 'POST') {
          const body = rawBody ? JSON.parse(rawBody) : {};
          if (table === 'pamus_academies') {
            if (db.academies.has(body.code)) {
              return send(res, 409, { code: '23505', message: 'duplicate key value violates unique constraint "pamus_academies_pkey"' });
            }
            const row = {
              code: body.code, name: body.name, memo: body.memo == null ? null : body.memo,
              active: body.active !== false, monthly_limit: body.monthly_limit == null ? null : body.monthly_limit,
              created_at: new Date().toISOString()
            };
            db.academies.set(row.code, row);
            return send(res, 201, prefer.includes('return=representation') ? [row] : undefined);
          }
          if (table === 'pamus_usage_logs') {
            if (forceLogFailure) return send(res, 500, { message: 'simulated log failure' });
            if (!db.academies.has(body.code)) {
              return send(res, 409, { code: '23503', message: 'insert or update on table "pamus_usage_logs" violates foreign key constraint' });
            }
            const row = {
              id: db.nextLogId++, code: body.code, academy_name: body.academy_name ?? null,
              image_count: body.image_count ?? null, model: body.model ?? null, ok: body.ok === true,
              status_code: body.status_code ?? null, elapsed_ms: body.elapsed_ms ?? null,
              created_at: new Date().toISOString()
            };
            db.logs.push(row);
            return send(res, 201, prefer.includes('return=representation') ? [row] : undefined);
          }
          return send(res, 405, { message: 'method not allowed' });
        }
        if (req.method === 'PATCH') {
          const patch = rawBody ? JSON.parse(rawBody) : {};
          const touched = [];
          matched.forEach((row) => {
            Object.assign(row, patch);
            touched.push(row);
          });
          return send(res, 200, prefer.includes('return=representation') ? touched : undefined);
        }
        if (req.method === 'DELETE') {
          if (table === 'pamus_academies') {
            const removed = matched.slice();
            removed.forEach((r) => {
              db.academies.delete(r.code);
              db.logs = db.logs.filter((l) => l.code !== r.code);
            });
            return send(res, 200, prefer.includes('return=representation') ? removed : undefined);
          }
          if (table === 'pamus_usage_logs') {
            db.logs = db.logs.filter((l) => !matched.includes(l));
            return send(res, 200, prefer.includes('return=representation') ? matched : undefined);
          }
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

// ---------- 가짜 Gemini + fetch 라우팅 ----------
const IMG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const REPORT = { name: '김서준', school: '길음중학교', grade: '중2', period: '2026년 2학기 기말고사', score: 85, maxScore: 100, delta: '', areas: { vocab: { correct: 8, total: 10 }, grammar: { correct: 6, total: 8 }, reading: { correct: 7, total: 9 }, writing: { correct: 3, total: 3 } }, wrongs: [], improve: '보완', homeCoach: '코칭', examTrend: '경향', strengths: '강점', roadmap: [] };
let geminiMode = 'ok';
let geminiCalls = 0;

function installFetch(env) {
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      geminiCalls++;
      if (geminiMode === 'fail503') {
        return new Response(JSON.stringify({ error: { code: 503, message: 'This model is currently experiencing high demand. Please try again later.' } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(REPORT) }] } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(url, init);
  };
}

function makeRes() {
  return {
    statusCode: null, headers: {}, body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(chunk) { this.body = chunk == null ? '' : String(chunk); }
  };
}

async function invoke(handler, req) {
  const res = makeRes();
  await handler(req, res);
  let json = null;
  try { json = res.body ? JSON.parse(res.body) : null; } catch (e) {}
  return { res, json };
}

function resetDb() {
  db.academies.clear();
  db.logs = [];
  db.nextLogId = 1;
  db.academies.set('pamus-gileum', {
    code: 'pamus-gileum', name: '파머스영어 길음캠퍼스', memo: null, active: true, monthly_limit: null,
    created_at: new Date().toISOString()
  });
  geminiMode = 'ok';
  geminiCalls = 0;
  forceLogFailure = false;
}

let analyzeHandler, verifyHandler, adminHandler, supabase;

test.before(async () => {
  await startFakeSupabase();
  installFetch();
  process.env.SUPABASE_URL = baseUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  delete process.env.REQUIRE_ACADEMY_CODE;
  analyzeHandler = require('../api/analyze.js');
  verifyHandler = require('../api/verify-code.js');
  adminHandler = require('../api/admin.js');
  supabase = require('../api/_supabase.js');
});

test.after(() => { if (server) server.close(); });

test.beforeEach(() => { resetDb(); delete process.env.REQUIRE_ACADEMY_CODE; });

test('GET /api/analyze 는 DB 설정과 초대 코드 필수 여부를 알려준다', async () => {
  const { res, json } = await invoke(analyzeHandler, { method: 'GET' });
  assert.equal(res.statusCode, 200);
  assert.equal(json.hasDatabase, true);
  assert.equal(json.requiresAcademyCode, true);
});

test('POST /api/verify-code: pamus-gileum 이면 학원명과 무제한 사용량을 반환', async () => {
  const { res, json } = await invoke(verifyHandler, { method: 'POST', body: { code: 'PAMUS-Gileum ' } });
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  assert.deepEqual(json.academy, { code: 'pamus-gileum', name: '파머스영어 길음캠퍼스' });
  assert.equal(json.usage.unlimited, true);
  assert.equal(json.usage.monthCount, 0);
});

test('POST /api/verify-code: 없는 코드는 401, 중지된 코드는 403 한국어 안내', async () => {
  const missing = await invoke(verifyHandler, { method: 'POST', body: { code: 'pamus-nope' } });
  assert.equal(missing.res.statusCode, 401);
  assert.match(missing.json.error, /초대 코드/);

  db.academies.get('pamus-gileum').active = false;
  const inactive = await invoke(verifyHandler, { method: 'POST', body: { code: 'pamus-gileum' } });
  assert.equal(inactive.res.statusCode, 403);
  assert.match(inactive.json.error, /사용이 중지된 초대 코드/);
});

test('POST /api/analyze: 초대 코드가 없으면 401, 잘못된 코드면 401 (Gemini 호출 안 함)', async () => {
  const none = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG] } });
  assert.equal(none.res.statusCode, 401);
  assert.equal(none.json.code, 'ACADEMY_CODE_REQUIRED');
  assert.match(none.json.error, /유효한 학원 초대 코드를 입력해 주세요/);

  const wrong = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-wrong' } });
  assert.equal(wrong.res.statusCode, 401);
  assert.match(wrong.json.error, /유효한 학원 초대 코드를 입력해 주세요/);
  assert.equal(geminiCalls, 0);
  assert.equal(db.logs.length, 0);
});

test('POST /api/analyze: 중지된 코드는 403, 월 한도 초과는 429', async () => {
  db.academies.get('pamus-gileum').active = false;
  const inactive = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  assert.equal(inactive.res.statusCode, 403);
  assert.equal(inactive.json.code, 'ACADEMY_INACTIVE');
  assert.match(inactive.json.error, /사용이 중지된 초대 코드/);

  db.academies.get('pamus-gileum').active = true;
  db.academies.get('pamus-gileum').monthly_limit = 2;
  db.logs.push(
    { id: 100, code: 'pamus-gileum', academy_name: '파머스영어 길음캠퍼스', image_count: 1, model: 'gemini-3.5-flash-lite', ok: true, status_code: 200, elapsed_ms: 100, created_at: new Date().toISOString() },
    { id: 101, code: 'pamus-gileum', academy_name: '파머스영어 길음캠퍼스', image_count: 1, model: 'gemini-3.5-flash-lite', ok: true, status_code: 200, elapsed_ms: 100, created_at: new Date().toISOString() },
    // 지난달(KST) 성공 기록은 이번 달 한도에 포함하지 않는다.
    { id: 102, code: 'pamus-gileum', academy_name: '파머스영어 길음캠퍼스', image_count: 1, model: 'gemini-3.5-flash-lite', ok: true, status_code: 200, elapsed_ms: 100, created_at: new Date(Date.parse(supabase.kstMonthStartIso(new Date())) - 1000).toISOString() }
  );
  const limited = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  assert.equal(limited.res.statusCode, 429);
  assert.equal(limited.json.code, 'MONTHLY_LIMIT_EXCEEDED');
  assert.match(limited.json.error, /한도를 초과/);
  assert.equal(geminiCalls, 0);
});

test('POST /api/analyze: pamus-gileum 코드로 AI 분석 200 성공 + 사용량 로그 1건 기록', async () => {
  const { res, json } = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  assert.equal(json.report.name, '');
  assert.equal(json.report.school, '');
  assert.deepEqual(json.meta.academy, { code: 'pamus-gileum', name: '파머스영어 길음캠퍼스' });

  assert.equal(db.logs.length, 1);
  const log = db.logs[0];
  assert.equal(log.code, 'pamus-gileum');
  assert.equal(log.academy_name, '파머스영어 길음캠퍼스');
  assert.equal(log.image_count, 1);
  assert.equal(log.model, 'gemini-3.5-flash-lite');
  assert.equal(log.ok, true);
  assert.equal(log.status_code, 200);
  assert.ok(Number.isInteger(log.elapsed_ms) && log.elapsed_ms >= 0);
});

test('POST /api/analyze: AI 분석 실패도 실패 로그(ok=false, status_code)로 남는다', async () => {
  geminiMode = 'fail503';
  const { res, json } = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  assert.equal(res.statusCode, 503);
  assert.equal(json.ok, false);
  assert.equal(db.logs.length, 1);
  assert.equal(db.logs[0].ok, false);
  assert.equal(db.logs[0].status_code, 503);
  assert.equal(db.logs[0].code, 'pamus-gileum');
});

test('REQUIRE_ACADEMY_CODE=false 면 코드 없이도 분석 가능(로깅 없음), 유효한 코드를 주면 기록', async () => {
  process.env.REQUIRE_ACADEMY_CODE = 'false';
  const noCode = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG] } });
  assert.equal(noCode.res.statusCode, 200);
  assert.equal(db.logs.length, 0);

  const withCode = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  assert.equal(withCode.res.statusCode, 200);
  assert.equal(db.logs.length, 1);
});

test('로깅(DB insert)이 실패해도 분석 응답은 정상 200', async () => {
  forceLogFailure = true;
  const { res, json } = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  forceLogFailure = false;
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  assert.equal(json.report.name, '');
  assert.equal(json.report.school, '');
  assert.equal(db.logs.length, 0);
});

test('/api/admin: 비밀번호 없음/오류 401, 정상 비밀번호 200 + 학원별 집계·KPI', async () => {
  const noPw = await invoke(adminHandler, { method: 'GET', headers: {} });
  assert.equal(noPw.res.statusCode, 401);
  const wrongPw = await invoke(adminHandler, { method: 'GET', headers: { 'x-admin-password': 'nope' } });
  assert.equal(wrongPw.res.statusCode, 401);

  // 사용량 로그 2건(오늘 성공), 1건(지난달)
  await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG, IMG], academyCode: 'pamus-gileum' } });

  const ok = await invoke(adminHandler, { method: 'GET', headers: { authorization: 'Bearer admin-test-password-123' } });
  assert.equal(ok.res.statusCode, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.totals.academyCount, 1);
  assert.equal(ok.json.totals.monthCount, 2);
  assert.equal(ok.json.totals.totalCount, 2);
  assert.equal(ok.json.totals.todayCount, 2);
  assert.equal(ok.json.academies.length, 1);
  const a = ok.json.academies[0];
  assert.equal(a.code, 'pamus-gileum');
  assert.equal(a.usage.monthCount, 2);
  assert.equal(a.usage.totalCount, 2);
  assert.equal(a.usage.monthlyLimit, null);
  assert.ok(a.usage.lastUsedAt);
  assert.equal(ok.json.recentLogs.length, 2);
  assert.equal(ok.json.recentLogs[0].code, 'pamus-gileum');
});

test('/api/admin CRUD: 발급(201) · 중복(409) · 수정(active/monthly_limit/name/memo) · 삭제', async () => {
  const headers = { 'x-admin-password': 'admin-test-password-123' };
  const created = await invoke(adminHandler, { method: 'POST', headers, body: { code: 'Pamus-Seoul', name: '파머스영어 서울캠퍼스', memo: '원장님 파일럿', monthly_limit: 10 } });
  assert.equal(created.res.statusCode, 201);
  assert.equal(created.json.academy.code, 'pamus-seoul');
  assert.equal(created.json.academy.monthly_limit, 10);

  const dup = await invoke(adminHandler, { method: 'POST', headers, body: { code: 'pamus-seoul', name: '중복' } });
  assert.equal(dup.res.statusCode, 409);
  assert.equal(dup.json.code, 'DUPLICATE_CODE');

  const badCode = await invoke(adminHandler, { method: 'POST', headers, body: { code: 'Bad Code!', name: 'x' } });
  assert.equal(badCode.res.statusCode, 400);

  const patched = await invoke(adminHandler, { method: 'PATCH', headers, body: { code: 'pamus-seoul', active: false, monthly_limit: null, name: '파머스영어 서울', memo: '' } });
  assert.equal(patched.res.statusCode, 200);
  assert.equal(patched.json.academy.active, false);
  assert.equal(patched.json.academy.monthly_limit, null);
  assert.equal(patched.json.academy.memo, null);

  const notFound = await invoke(adminHandler, { method: 'PATCH', headers, body: { code: 'pamus-ghost', active: false } });
  assert.equal(notFound.res.statusCode, 404);

  const del = await invoke(adminHandler, { method: 'DELETE', headers, query: { code: 'pamus-seoul' } });
  assert.equal(del.res.statusCode, 200);
  assert.equal(del.json.deleted, 'pamus-seoul');
  assert.equal(db.academies.has('pamus-seoul'), false);
});

test('RLS: anon 키로는 새 테이블에 접근할 수 없다 (서비스 키만 통과) — 로컬 가짜 서버에서는 헤더 규약만 확인)', async () => {
  // 실제 RLS 차단은 라이브 Supabase에서 curl로 검증했고, 여기서는 supabase 헬퍼가 apikey/Bearer 를 모두 보내는지 확인한다.
  let seen = null;
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen = init.headers; return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Range': '*/0' } }); };
  await supabase.countRows('pamus_usage_logs', { code: 'eq.x' });
  globalThis.fetch = orig;
  assert.equal(seen.apikey, 'test-service-role-key');
  assert.equal(seen.Authorization, 'Bearer test-service-role-key');
});
