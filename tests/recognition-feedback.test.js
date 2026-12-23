/**
 * 인식 오류 익명 피드백 · 프롬프트 자동 보정 통합 테스트
 * - lib/feedback-client.js (클라이언트 순수 로직): 개인정보 미포함 페이로드 검증
 * - api/recognition-feedback.js (POST/GET): 저장·폴백·관리자 통계
 * - api/analyze.js: [반복 인식 오류 주의사항] 프롬프트 자동 주입 + 테이블 부재 시 기본 규칙 폴백
 * 로컬 가짜 PostgREST 서버를 띄워 실제 fetch 경로를 검증합니다. 외부 네트워크 없음.
 * 실행: node --test tests/*.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.GEMINI_API_KEY = 'test-server-key';
process.env.GEMINI_RETRY_BACKOFF_MS = '10';
process.env.ADMIN_PASSWORD = 'admin-test-password-123';

const realFetch = globalThis.fetch;

const FB = require('../lib/feedback-client.js');
const recognition = require('../api/_recognition.js');
const feedbackHandler = require('../api/recognition-feedback.js');
const analyzeHandler = require('../api/analyze.js');

const IMG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const REPORT = {
  name: '김서준', school: '길음중학교', grade: '중2', period: '2026년 2학기 기말고사', score: 85, maxScore: 100, delta: '',
  areas: { vocab: { correct: 8, total: 10 }, grammar: { correct: 6, total: 8 }, reading: { correct: 7, total: 9 }, writing: { correct: 3, total: 3 } },
  wrongs: [], improve: '보완', homeCoach: '코칭', examTrend: '경향', strengths: '강점', roadmap: []
};

// ---------- 가짜 Supabase(PostgREST) 서버 ----------
const db = {
  academies: new Map(),
  feedback: [],
  logs: [],
  nextFeedbackId: 1,
  missingTable: false
};
let server;
let baseUrl;
let geminiCalls = [];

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
        const rawBody = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = rawBody ? JSON.parse(rawBody) : null; } catch (e) { body = null; }

        if (table === 'pamus_academies') {
          if (req.method === 'GET') {
            const codeFilter = u.searchParams.get('code');
            let rows = Array.from(db.academies.values());
            if (codeFilter && codeFilter.startsWith('eq.')) rows = rows.filter((r) => r.code === codeFilter.slice(3));
            return send(res, 200, rows);
          }
          return send(res, 405, { message: 'unsupported' });
        }

        if (table === 'pamus_usage_logs') {
          if (req.method === 'POST') {
            const row = { id: db.logs.length + 1, ...(body || {}), created_at: new Date().toISOString() };
            db.logs.push(row);
            return send(res, 201);
          }
          return send(res, 200, []);
        }

        if (table === 'pamus_recognition_feedback') {
          if (db.missingTable) {
            return send(res, 404, {
              code: 'PGRST205',
              message: "Could not find the table 'public.pamus_recognition_feedback' in the schema cache"
            });
          }
          if (req.method === 'GET') {
            let rows = db.feedback.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
            const limit = Number(u.searchParams.get('limit') || 0);
            if (limit) rows = rows.slice(0, limit);
            return send(res, 200, rows);
          }
          if (req.method === 'POST') {
            const row = { id: db.nextFeedbackId++, created_at: new Date().toISOString(), ...(body || {}) };
            db.feedback.push(row);
            return send(res, 201, [row]);
          }
          return send(res, 405, { message: 'unsupported' });
        }
        return send(res, 404, { message: 'unknown table' });
      });
    });
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}

// ---------- fetch 라우팅: Gemini는 목 응답, 나머지는 로컬 가짜 서버 ----------
function installFetch() {
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      geminiCalls.push({ url: u, body: init && init.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(REPORT) }] } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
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
  db.feedback = [];
  db.logs = [];
  db.nextFeedbackId = 1;
  db.missingTable = false;
  geminiCalls = [];
  db.academies.set('pamus-gileum', {
    code: 'pamus-gileum', name: '파머스영어 길음캠퍼스', memo: null, active: true,
    monthly_limit: null, created_at: new Date().toISOString()
  });
}

function seedFeedback(rows) {
  rows.forEach((r) => {
    db.feedback.push({
      id: db.nextFeedbackId++,
      academy_code: 'pamus-gileum',
      had_baseline: true,
      score_diff: null,
      wrong_count_diff: null,
      wrong_added: [],
      wrong_removed: [],
      created_at: new Date().toISOString(),
      ...r
    });
  });
}

test.before(async () => {
  await startFakeSupabase();
  installFetch();
});
test.after(() => { if (server) server.close(); });

test.beforeEach(() => {
  resetDb();
  process.env.SUPABASE_URL = baseUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  delete process.env.REQUIRE_ACADEMY_CODE;
});

// ---------------------------------------------------------------------------
// 0) 클라이언트·서버 유형 목록 계약
// ---------------------------------------------------------------------------
test('오류 유형 8종은 클라이언트(lib/feedback-client.js)와 서버(api/_recognition.js)가 정확히 같다', () => {
  const expected = [
    '채점 기호 혼동(V/빗금/세모)',
    '붉은펜 흐림·번짐',
    '기울기·그림자',
    '손글씨 오독',
    '문항 번호 밀림',
    '서술형 부분점수',
    '페이지 누락/중복',
    '기타 표기'
  ];
  assert.deepEqual(FB.FEEDBACK_TYPES, expected);
  assert.deepEqual(recognition.ERROR_TYPES, expected);
});

// ---------------------------------------------------------------------------
// 1) 클라이언트 순수 로직 — 개인정보 미포함 페이로드
// ---------------------------------------------------------------------------
test('createBaseline: AI 원본 스냅샷에는 점수·문항 번호만 담기고 이름·학교·전화번호·사진은 없다', () => {
  const baseline = FB.createBaseline({
    name: '김서준', school: '길음중학교', phone: '010-1234-5678',
    score: 85, maxScore: 100,
    wrongs: [{ num: '9번' }, { num: '서술형 3번' }],
    photos: ['data:image/jpeg;base64,AAAA']
  });
  assert.equal(baseline.score, 85);
  assert.equal(baseline.maxScore, 100);
  assert.deepEqual(baseline.wrongNums, ['9번', '서술형 3']);
  const json = JSON.stringify(baseline);
  assert.ok(!json.includes('김서준'));
  assert.ok(!json.includes('길음중학교'));
  assert.ok(!json.includes('010-1234-5678'));
  assert.ok(!json.includes('data:image'));
});

test('computeDiff: aiBaseline 대비 점수 차이와 오답 번호 증감을 계산한다', () => {
  const baseline = FB.createBaseline({ score: 85, maxScore: 100, wrongs: [{ num: '9번' }, { num: '서술형 3' }] });
  const current = {
    score: 82, maxScore: 100,
    wrongs: [{ num: '9번' }, { num: '14번' }, { num: '서술형 3' }]
  };
  const diff = FB.computeDiff(baseline, current);
  assert.equal(diff.hadBaseline, true);
  assert.equal(diff.scoreDiff, -3);
  assert.equal(diff.wrongCountBefore, 2);
  assert.equal(diff.wrongCountAfter, 3);
  assert.equal(diff.wrongCountDiff, 1);
  assert.deepEqual(diff.wrongAdded, ['14번']);
  assert.deepEqual(diff.wrongRemoved, []);

  // 표기 차이('서술형 3번' ↔ '서술형 3')는 같은 문항으로 본다
  const diff2 = FB.computeDiff(baseline, { score: 85, wrongs: [{ num: '9' }, { num: '서술형 3' }] });
  assert.deepEqual(diff2.wrongAdded, []);
  assert.deepEqual(diff2.wrongRemoved, []);
  assert.equal(diff2.wrongCountDiff, 0);

  // 기준 스냅샷이 없으면 hadBaseline=false
  const noBase = FB.computeDiff(null, current);
  assert.equal(noBase.hadBaseline, false);
  assert.equal(noBase.scoreDiff, null);
});

test('buildFeedbackPayload: 익명 페이로드에 학생 이름·학교·전화번호·사진(base64)이 절대 포함되지 않는다', () => {
  const baseline = FB.createBaseline({ score: 85, maxScore: 100, wrongs: [{ num: '9번' }] });
  const current = {
    name: '김서준', school: '길음중학교', phone: '010-9876-5432', period: '2026년 2학기 기말고사',
    score: 82, maxScore: 100,
    wrongs: [{ num: '9번' }, { num: '14번' }],
    improve: '김서준 학생의 독해 보완이 필요합니다.',
    photos: ['data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAAAAAA']
  };
  const built = FB.buildFeedbackPayload({
    types: ['문항 번호 밀림', '붉은펜 흐림·번짐'],
    memo: '빗금(/)을 정답으로 읽음',
    baseline, current, academyCode: 'pamus-gileum'
  });
  assert.equal(built.ok, true);
  const payload = built.payload;
  assert.deepEqual(Object.keys(payload).sort(), ['academyCode', 'diff', 'memo', 'types']);
  assert.deepEqual(Object.keys(payload.diff).sort(), ['hadBaseline', 'scoreDiff', 'wrongAdded', 'wrongCountDiff', 'wrongRemoved']);
  assert.equal(payload.diff.scoreDiff, -3);
  assert.equal(payload.diff.wrongCountDiff, 1);
  assert.deepEqual(payload.diff.wrongAdded, ['14번']);

  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes('김서준'));
  assert.ok(!serialized.includes('길음중학교'));
  assert.ok(!serialized.includes('010-9876-5432'));
  assert.ok(!serialized.includes('data:image'));
  assert.ok(!serialized.includes('base64'));
});

test('validateDraft: 빈 입력·100자 초과·전화번호/이메일/학생 이름이 든 메모를 막는다', () => {
  assert.equal(FB.validateDraft({ types: [], memo: '' }).code, 'EMPTY_FEEDBACK');
  assert.equal(FB.validateDraft({ types: [], memo: '가'.repeat(101) }).code, 'MEMO_TOO_LONG');
  assert.equal(FB.validateDraft({ types: [], memo: '전화 010-1234-5678로 연락' }).code, 'PERSONAL_INFO');
  assert.equal(FB.validateDraft({ types: [], memo: '메일 test@example.com' }).code, 'PERSONAL_INFO');
  assert.equal(FB.validateDraft({ types: [], memo: '1234567890' }).code, 'PERSONAL_INFO');
  assert.equal(FB.validateDraft({ types: [], memo: '서준이가 틀려서 고침', studentName: '김서준' }).code, 'STUDENT_NAME');
  // 유효한 입력
  const ok = FB.validateDraft({ types: ['기타 표기', '없는 유형'], memo: '빗금을 정답으로 읽음' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.types, ['기타 표기']);
  // 100자는 허용
  assert.equal(FB.validateDraft({ types: ['기타 표기'], memo: '가'.repeat(100) }).ok, true);
});

test('localStorage 폴백 누적: 서버 저장 실패 시 브라우저에만 익명 제보를 임시 보관한다', () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k)
  };
  const payload = { types: ['기울기·그림자'], memo: '기울어져서 9를 6으로 읽음', diff: { hadBaseline: true, scoreDiff: -1, wrongCountDiff: 1, wrongAdded: ['9번'], wrongRemoved: [] } };
  FB.appendLocalFeedback(storage, payload, { reason: 'TABLE_MISSING' });
  FB.appendLocalFeedback(storage, payload, { reason: 'OFFLINE' });
  const list = FB.loadLocalFeedback(storage);
  assert.equal(list.length, 2);
  assert.equal(list[0].reason, 'OFFLINE');
  assert.deepEqual(list[0].types, ['기울기·그림자']);
  assert.ok(mem.get(FB.LOCAL_KEY).length > 0);
  assert.ok(!mem.get(FB.LOCAL_KEY).includes('김서준'));
});

// ---------------------------------------------------------------------------
// 2) 서버 API — POST/GET · 폴백 · 관리자 인증
// ---------------------------------------------------------------------------
test('POST /api/recognition-feedback: 초대 코드 없음/오류 401, 중지 403', async () => {
  const none = await invoke(feedbackHandler, { method: 'POST', body: { types: ['기타 표기'] } });
  assert.equal(none.res.statusCode, 401);
  assert.equal(none.json.code, 'ACADEMY_CODE_REQUIRED');

  const wrong = await invoke(feedbackHandler, { method: 'POST', body: { types: ['기타 표기'], academyCode: 'pamus-wrong' } });
  assert.equal(wrong.res.statusCode, 401);
  assert.equal(wrong.json.code, 'INVALID_ACADEMY_CODE');

  db.academies.get('pamus-gileum').active = false;
  const inactive = await invoke(feedbackHandler, { method: 'POST', body: { types: ['기타 표기'], academyCode: 'pamus-gileum' } });
  assert.equal(inactive.res.statusCode, 403);
  assert.equal(inactive.json.code, 'ACADEMY_INACTIVE');
  assert.equal(db.feedback.length, 0);
});

test('POST /api/recognition-feedback: 익명 패턴을 201로 저장하고, 화이트리스트 필드만 DB에 들어간다', async () => {
  const { res, json } = await invoke(feedbackHandler, {
    method: 'POST',
    body: {
      academyCode: 'pamus-gileum',
      types: ['문항 번호 밀림', '서술형 부분점수', '알 수 없는 유형'],
      memo: '빗금(/)을 정답으로 읽음',
      diff: {
        hadBaseline: true,
        scoreDiff: -3,
        wrongCountDiff: 1,
        wrongAdded: ['14번', '서술형 3', '김서준'], // 임의 텍스트는 라벨 형식이 아니라 버려짐
        wrongRemoved: ['9번']
      },
      // 클라이언트가 실수로 보내도 저장되지 않는 필드들
      name: '김서준', school: '길음중학교', phone: '010-1234-5678', images: ['data:image/jpeg;base64,AAAA'], memoRaw: '원문'
    }
  });
  assert.equal(res.statusCode, 201);
  assert.equal(json.ok, true);
  assert.equal(json.stored, true);
  assert.equal(db.feedback.length, 1);
  const row = db.feedback[0];
  assert.equal(row.academy_code, 'pamus-gileum');
  assert.deepEqual(row.types, ['문항 번호 밀림', '서술형 부분점수']);
  assert.equal(row.memo, '빗금(/)을 정답으로 읽음');
  assert.equal(row.had_baseline, true);
  assert.equal(row.score_diff, -3);
  assert.equal(row.wrong_count_diff, 1);
  assert.deepEqual(row.wrong_added, ['14번', '서술형 3']);
  assert.deepEqual(row.wrong_removed, ['9번']);
  // 화이트리스트 외 필드는 저장되지 않는다
  const rowJson = JSON.stringify(row);
  assert.ok(!rowJson.includes('김서준'));
  assert.ok(!rowJson.includes('길음중학교'));
  assert.ok(!rowJson.includes('010-1234-5678'));
  assert.ok(!rowJson.includes('data:image'));
  assert.ok(!('name' in row) && !('school' in row) && !('images' in row));
});

test('POST /api/recognition-feedback: 개인정보가 든 메모(전화번호/이메일)는 400 PERSONAL_INFO, 빈 제보는 400', async () => {
  const phone = await invoke(feedbackHandler, {
    method: 'POST',
    body: { academyCode: 'pamus-gileum', types: [], memo: '연락처 010-1234-5678 로 알려줌' }
  });
  assert.equal(phone.res.statusCode, 400);
  assert.equal(phone.json.code, 'PERSONAL_INFO');

  const email = await invoke(feedbackHandler, {
    method: 'POST',
    body: { academyCode: 'pamus-gileum', memo: '학부모 메일 parent@example.com' }
  });
  assert.equal(email.res.statusCode, 400);
  assert.equal(email.json.code, 'PERSONAL_INFO');

  const empty = await invoke(feedbackHandler, {
    method: 'POST',
    body: { academyCode: 'pamus-gileum', types: ['알 수 없는 유형'], memo: '   ' }
  });
  assert.equal(empty.res.statusCode, 400);
  assert.equal(empty.json.code, 'EMPTY_FEEDBACK');

  const long = await invoke(feedbackHandler, {
    method: 'POST',
    body: { academyCode: 'pamus-gileum', memo: '가'.repeat(101) }
  });
  assert.equal(long.res.statusCode, 400);
  assert.equal(long.json.code, 'MEMO_TOO_LONG');
  assert.equal(db.feedback.length, 0);
});

test('POST /api/recognition-feedback: 테이블이 없어도 500이 아니라 202 폴백 + 기본 규칙을 반환한다', async () => {
  db.missingTable = true;
  const { res, json } = await invoke(feedbackHandler, {
    method: 'POST',
    body: { academyCode: 'pamus-gileum', types: ['채점 기호 혼동(V/빗금/세모)'], memo: '빗금을 정답으로 읽음', diff: { hadBaseline: true, scoreDiff: -2, wrongCountDiff: 0, wrongAdded: [], wrongRemoved: [] } }
  });
  assert.equal(res.statusCode, 202);
  assert.equal(json.ok, true);
  assert.equal(json.stored, false);
  assert.equal(json.fallback, true);
  assert.equal(json.reason, 'TABLE_MISSING');
  assert.match(json.message, /임시 보관/);
  assert.ok(Array.isArray(json.defaultRules) && json.defaultRules.length >= 3);
  assert.ok(json.defaultRules.some((r) => r.includes('빗금(/)')));
  assert.equal(json.defaultRuleCount, json.defaultRules.length);
});

test('POST /api/recognition-feedback: Supabase 환경변수가 없어도 202 DB_NOT_CONFIGURED 폴백', async () => {
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { res, json } = await invoke(feedbackHandler, {
    method: 'POST',
    body: { types: ['손글씨 오독'], memo: '숫자 5를 S로 읽음' }
  });
  assert.equal(res.statusCode, 202);
  assert.equal(json.ok, true);
  assert.equal(json.stored, false);
  assert.equal(json.reason, 'DB_NOT_CONFIGURED');
  assert.ok(Array.isArray(json.defaultRules));
});

test('GET /api/recognition-feedback: 관리자 인증 없으면 401, 맞으면 유형별 TOP·자주 틀린 메모 집계', async () => {
  seedFeedback([
    { types: ['문항 번호 밀림'], memo: '번호가 한 칸 밀려 보임' },
    { types: ['문항 번호 밀림', '채점 기호 혼동(V/빗금/세모)'], memo: '빗금(/)을 정답으로 읽음' },
    { types: ['문항 번호 밀림'], memo: '빗금(/)을 정답으로 읽음' },
    { types: ['서술형 부분점수'], memo: null }
  ]);

  const noPw = await invoke(feedbackHandler, { method: 'GET', headers: {} });
  assert.equal(noPw.res.statusCode, 401);
  const wrongPw = await invoke(feedbackHandler, { method: 'GET', headers: { 'x-admin-password': 'nope' } });
  assert.equal(wrongPw.res.statusCode, 401);

  const ok = await invoke(feedbackHandler, { method: 'GET', headers: { 'x-admin-password': 'admin-test-password-123' } });
  assert.equal(ok.res.statusCode, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.available, true);
  const stats = ok.json.stats;
  assert.equal(stats.total, 4);
  assert.equal(stats.byType[0].type, '문항 번호 밀림');
  assert.equal(stats.byType[0].count, 3);
  assert.equal(stats.byType[1].type, '채점 기호 혼동(V/빗금/세모)');
  assert.equal(stats.byType[1].count, 1);
  assert.equal(stats.memos[0].memo, '빗금(/)을 정답으로 읽음');
  assert.equal(stats.memos[0].count, 2);
  assert.equal(stats.memos.length, 2);
  assert.equal(stats.recentMemos.length, 3);
});

test('GET /api/recognition-feedback: 테이블이 없으면 200 available:false + 안내 메시지 (500 아님)', async () => {
  db.missingTable = true;
  const r = await invoke(feedbackHandler, { method: 'GET', headers: { authorization: 'Bearer admin-test-password-123' } });
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.available, false);
  assert.equal(r.json.reason, 'TABLE_MISSING');
  assert.match(r.json.message, /pamus_recognition_feedback|SQL/);
  assert.equal(r.json.stats.total, 0);
});

// ---------------------------------------------------------------------------
// 3) 프롬프트 자동 보정 (api/analyze.js)
// ---------------------------------------------------------------------------
test('buildRecognitionPromptSection: 기본 내장 주의사항(빗금·∨·×·△·답지 없는 문제지)이 최대 6개 규칙으로 들어간다', () => {
  const section = recognition.buildRecognitionPromptSection(null);
  assert.match(section, /^\[반복 인식 오류 주의사항\]/);
  const lineCount = section.split('\n').filter((l) => l.startsWith('- ')).length;
  assert.equal(lineCount, 6);
  assert.match(section, /빗금\(\/\)/);
  assert.match(section, /∨/);
  assert.match(section, /×/);
  assert.match(section, /△/);
  assert.match(section, /답안지/);
});

test('collectPromptRules: 상위 반복 유형(최대 3) + 자주 쓰인 표기 메모(최대 2)를 우선 반영하고 총 6개를 넘지 않는다', () => {
  const stats = recognition.aggregateFeedback([
    { types: ['문항 번호 밀림'], memo: '빗금(/)을 정답으로 읽음' },
    { types: ['문항 번호 밀림'], memo: '빗금(/)을 정답으로 읽음' },
    { types: ['문항 번호 밀림', '손글씨 오독'], memo: null },
    { types: ['손글씨 오독'], memo: null },
    { types: ['붉은펜 흐림·번짐'], memo: null },
    { types: ['기울기·그림자'], memo: null }
  ]);
  const rules = recognition.collectPromptRules(stats);
  assert.equal(rules.length, 6);
  assert.ok(rules[0].includes('페이지 경계에서 문항 번호가 밀려 보이면')); // '문항 번호 밀림' 유형 규칙
  assert.ok(rules.some((r) => r.includes('빗금(/)을 정답으로 읽음')));
  assert.ok(rules.some((r) => r.includes('0/O'))); // '손글씨 오독' 유형 규칙
  // 4번째 유형(기울기·그림자) 규칙은 상위 3개 밖이라 들어가지 않는다
  assert.ok(!rules.some((r) => r.includes('그림자가 진 부분')));

  const section = recognition.buildRecognitionPromptSection(stats);
  assert.equal(section.split('\n').filter((l) => l.startsWith('- ')).length, 6);
});

test('POST /api/analyze: 누적 피드백 상위 규칙을 [반복 인식 오류 주의사항] 섹션으로 프롬프트에 자동 주입한다', async () => {
  seedFeedback([
    { types: ['문항 번호 밀림'], memo: '빗금(/)을 정답으로 읽음' },
    { types: ['문항 번호 밀림'], memo: '빗금(/)을 정답으로 읽음' },
    { types: ['문항 번호 밀림', '서술형 부분점수'], memo: null }
  ]);
  const { res, json } = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  assert.equal(json.meta.recognitionRules.source, 'supabase');
  assert.equal(json.meta.recognitionRules.ruleCount, 6);
  assert.equal(geminiCalls.length, 1);
  const prompt = geminiCalls[0].body.contents[0].parts[0].text;
  assert.match(prompt, /\[반복 인식 오류 주의사항\]/);
  assert.match(prompt, /페이지 경계에서 문항 번호가 밀려 보이면/); // '문항 번호 밀림' 유형 규칙
  assert.match(prompt, /서술형은 문항별 부분 감점/);             // '서술형 부분점수' 유형 규칙
  assert.match(prompt, /교사 제보 표기 오류 \(2회 반복\): "빗금\(\/\)을 정답으로 읽음"/); // 상위 메모
  const section = prompt.split('[반복 인식 오류 주의사항]')[1].split('[작성 규칙]')[0];
  assert.ok(section.split('\n').filter((l) => l.startsWith('- ')).length <= 6);
  // 개인정보 가명화 지시도 함께 유지
  assert.match(prompt, /name과 school은 항상 빈 문자열/);
  assert.equal(json.report.name, '');
  assert.equal(json.report.school, '');
});

test('POST /api/analyze: 피드백 테이블이 없어도 실패 없이 기본 내장 주의사항으로 200 분석을 진행한다', async () => {
  db.missingTable = true;
  const started = Date.now();
  const { res, json } = await invoke(analyzeHandler, { method: 'POST', body: { images: [IMG], academyCode: 'pamus-gileum' } });
  const elapsed = Date.now() - started;
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  assert.equal(json.meta.recognitionRules.source, 'default');
  assert.ok(elapsed < 3000, `테이블 부재 폴백이 분석을 지연시키지 않아야 합니다 (elapsed=${elapsed}ms)`);
  const prompt = geminiCalls[0].body.contents[0].parts[0].text;
  assert.match(prompt, /\[반복 인식 오류 주의사항\]/);
  assert.match(prompt, /빗금\(\/\)/);
  assert.match(prompt, /△/);
  assert.match(prompt, /답안지/);
});
