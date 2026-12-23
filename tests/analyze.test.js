/**
 * api/analyze.js 단위 테스트 (외부 네트워크 호출 없음 — global.fetch 모킹)
 * 실행: npm test  (node --test tests/)
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.GEMINI_API_KEY = 'test-server-key';
process.env.GEMINI_RETRY_BACKOFF_MS = '30';

const handler = require('../api/analyze.js');

const PRIMARY = 'gemini-3.5-flash-lite';
const FALLBACKS = ['gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite-preview'];
const CHAIN = [PRIMARY, ...FALLBACKS];

// 1x1 PNG (base64, 40자 이상 + 허용 mime)
const IMG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

const REPORT = {
  name: '김서준',
  school: '길음중학교',
  grade: '중2',
  period: '2026년 2학기 기말고사',
  score: 85,
  maxScore: 100,
  delta: '+6점',
  areas: {
    vocab: { correct: 8, total: 10 },
    grammar: { correct: 6, total: 8 },
    reading: { correct: 7, total: 9 },
    writing: { correct: 3, total: 3 }
  },
  wrongs: [{ num: '9번', area: '독해', reason: '지문 오독', note: '접속사의 의미를 문맥으로 판단하는 연습이 필요합니다.' }],
  improve: '앞으로 2~4주간 독해 지문의 접속사·연결어를 중심으로 학습하겠습니다.',
  homeCoach: '틀린 문항을 함께 살펴보며 스스로 고쳐 본 과정을 칭찬해 주세요.',
  examTrend: '이번 길음중 시험은 지문 길이가 길고 추론 문항 비중이 높았습니다.',
  strengths: '어휘 문항에서 안정적인 정답률을 보였습니다.',
  roadmap: [
    { step: '1단계 · 기초 다지기', detail: '접속사 의미를 정리합니다.' },
    { step: '2단계 · 유형 변형', detail: '추론 문항을 반복 연습합니다.' },
    { step: '3단계 · 실전 모의', detail: '실전 모의고사를 풉니다.' }
  ]
};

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

function geminiOk(report = REPORT) {
  return jsonResponse(200, {
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(report) }] } }]
  });
}

function geminiHighDemand() {
  return jsonResponse(503, {
    error: {
      code: 503,
      message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
      status: 'UNAVAILABLE'
    }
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

async function callPost(body = { images: [IMG] }) {
  const res = makeRes();
  await handler({ method: 'POST', body }, res);
  return { res, json: res.body ? JSON.parse(res.body) : null };
}

function resetEnv() {
  delete process.env.GEMINI_MODEL;
  delete process.env.GEMINI_FALLBACK_MODELS;
  delete process.env.GEMINI_TOTAL_BUDGET_MS;
  delete process.env.GEMINI_FIRST_TIMEOUT_MS;
  delete process.env.GEMINI_FALLBACK_TIMEOUT_MS;
  delete process.env.GEMINI_MIN_ATTEMPT_MS;
  process.env.GEMINI_RETRY_BACKOFF_MS = '30';
}

test.beforeEach(() => resetEnv());
test.afterEach(() => { resetEnv(); });

test('GET /api/analyze 는 기본 모델과 검증된 예비 모델 목록을 반환한다', async () => {
  const res = makeRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.model, PRIMARY);
  assert.deepEqual(body.fallbackModels, FALLBACKS);
  assert.deepEqual(body.models, CHAIN);
  assert.equal(body.maxImages, 8);
});

test('1차 모델이 503 high demand 를 반환하면 백오프 후 2차 모델로 자동 폴백해 200 성공', async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    const model = modelFromUrl(url);
    calls.push({ model, url, init, body: JSON.parse(init.body) });
    if (model === PRIMARY) return geminiHighDemand();
    return geminiOk();
  };

  const t0 = Date.now();
  const { res, json } = await callPost();
  const elapsed = Date.now() - t0;

  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  // 개인정보 보호(가명화): Gemini가 이름·학교를 반환해도 서버가 빈 문자열로 강제 마스킹합니다.
  assert.equal(json.report.name, '');
  assert.equal(json.report.school, '');
  assert.equal(json.report.score, 85);
  assert.equal(json.report.roadmap.length, 3);
  assert.equal(json.meta.model, 'gemini-3.1-flash-lite');
  assert.equal(json.meta.requestedModel, PRIMARY);
  assert.equal(json.meta.fallbackUsed, true);
  assert.deepEqual(json.meta.attemptedModels, [PRIMARY, 'gemini-3.1-flash-lite']);
  assert.equal(json.meta.attempts.length, 2);
  assert.equal(json.meta.attempts[0].status, 503);
  assert.equal(json.meta.attempts[0].ok, false);
  assert.equal(json.meta.attempts[1].ok, true);
  assert.ok(typeof json.meta.elapsedMs === 'number' && json.meta.elapsedMs >= 0);
  assert.ok(elapsed >= 25, `백오프(30ms)가 적용되어야 합니다 (elapsed=${elapsed}ms)`);

  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.model), [PRIMARY, 'gemini-3.1-flash-lite']);
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'test-server-key');
  assert.ok(calls[0].url.endsWith(':generateContent'));
  // 3.x 계열에는 thinkingConfig를 보내지 않는다.
  assert.equal(calls[0].body.generationConfig.thinkingConfig, undefined);
  assert.equal(calls[1].body.generationConfig.thinkingConfig, undefined);
  assert.equal(calls[0].body.generationConfig.responseMimeType, 'application/json');
  assert.ok(calls[0].body.generationConfig.responseSchema);
  assert.equal(calls[0].body.contents[0].parts.length, 2); // 프롬프트 + 이미지 1장
});

test('429 RESOURCE_EXHAUSTED 가 연달아 나도 다음 예비 모델에서 성공하면 200', async () => {
  const calls = [];
  global.fetch = async (url) => {
    const model = modelFromUrl(url);
    calls.push(model);
    if (model === PRIMARY || model === 'gemini-3.1-flash-lite') return geminiQuota();
    return geminiOk();
  };

  const { res, json } = await callPost();
  assert.equal(res.statusCode, 200);
  assert.equal(json.meta.model, 'gemini-flash-lite-latest');
  assert.equal(json.meta.fallbackUsed, true);
  assert.deepEqual(json.meta.attemptedModels, [PRIMARY, 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest']);
  assert.equal(calls.length, 3);
});

test('404 (모델 제공 종료) 는 다음 예비 모델로 넘어간다', async () => {
  const calls = [];
  global.fetch = async (url) => {
    const model = modelFromUrl(url);
    calls.push(model);
    if (model === PRIMARY) {
      return jsonResponse(404, { error: { code: 404, message: 'models/gemini-3.5-flash-lite is no longer available to new users.' } });
    }
    return geminiOk();
  };

  const { res, json } = await callPost();
  assert.equal(res.statusCode, 200);
  assert.equal(json.meta.model, 'gemini-3.1-flash-lite');
  assert.equal(json.meta.attempts[0].status, 404);
  assert.equal(calls.length, 2);
});

test('모든 모델이 503 high demand 로 실패하면 마지막에 깔끔한 한국어 안내(503 GEMINI_UNAVAILABLE)를 반환', async () => {
  const calls = [];
  global.fetch = async (url) => {
    calls.push(modelFromUrl(url));
    return geminiHighDemand();
  };

  const { res, json } = await callPost();
  assert.equal(res.statusCode, 503);
  assert.equal(json.ok, false);
  assert.equal(json.code, 'GEMINI_UNAVAILABLE');
  assert.deepEqual(calls, CHAIN);
  assert.deepEqual(json.meta.attemptedModels, CHAIN);
  assert.equal(json.meta.attempts.length, CHAIN.length);
  assert.equal(json.meta.fallbackUsed, true);
  assert.ok(json.meta.attempts.every((a) => a.ok === false && a.status === 503));
  // 사용자 안내에는 영문 원문이 그대로 노출되지 않는다.
  assert.match(json.message, /[가-힣]/);
  assert.doesNotMatch(json.message, /high demand|UNAVAILABLE|Please try again later/i);
  assert.doesNotMatch(json.error, /high demand|UNAVAILABLE/i);
});

test('모든 모델이 429 면 429 GEMINI_QUOTA 로 안내', async () => {
  global.fetch = async () => geminiQuota();
  const { res, json } = await callPost();
  assert.equal(res.statusCode, 429);
  assert.equal(json.code, 'GEMINI_QUOTA');
  assert.match(json.message, /여러 Gemini 모델로 자동 재시도/);
});

test('API 키 오류(401/INVALID_API_KEY)는 재시도하지 않고 즉시 401로 종료', async () => {
  let calls = 0;
  global.fetch = async (_url, init) => {
    calls++;
    return jsonResponse(400, {
      error: { code: 400, message: `API key not valid. Please pass a valid API key. key=${init.headers['x-goog-api-key']}` }
    });
  };

  const { res, json } = await callPost();
  assert.equal(res.statusCode, 401);
  assert.equal(json.code, 'INVALID_API_KEY');
  assert.equal(calls, 1);
  assert.equal(json.meta.attemptedModels.length, 1);
  // 응답 어디에도 키 원문이 남지 않는다.
  assert.ok(!res.body.includes('test-server-key'));
});

test('네트워크 오류(fetch reject) 후 예비 모델로 전환해 성공', async () => {
  const calls = [];
  global.fetch = async (url) => {
    const model = modelFromUrl(url);
    calls.push(model);
    if (model === PRIMARY) throw new TypeError('fetch failed');
    return geminiOk();
  };

  const { res, json } = await callPost();
  assert.equal(res.statusCode, 200);
  assert.equal(json.meta.model, 'gemini-3.1-flash-lite');
  assert.equal(json.meta.attempts[0].kind, 'network');
  assert.equal(calls.length, 2);
});

test('시도별 타임아웃으로 1차 모델을 끊고(AbortError) 예비 모델로 전환해 성공', async () => {
  process.env.GEMINI_FIRST_TIMEOUT_MS = '60';
  const calls = [];
  global.fetch = async (url, init) => {
    const model = modelFromUrl(url);
    calls.push(model);
    if (model === PRIMARY) {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    return geminiOk();
  };

  const { res, json } = await callPost();
  assert.equal(res.statusCode, 200);
  assert.equal(json.meta.model, 'gemini-3.1-flash-lite');
  assert.equal(json.meta.attempts[0].status, 504);
  assert.equal(json.meta.attempts[0].kind, 'timeout');
  assert.equal(json.meta.attempts[0].retryable, true);
  assert.equal(calls.length, 2);
});

function hangingFetch(calls) {
  return async (url, init) => {
    calls.push(modelFromUrl(url));
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };
}

test('시도별 타임아웃이 남은 예산 안으로 제한되고, 전체 예산을 넘기지 않고 504 GEMINI_TIMEOUT 으로 종료', async () => {
  process.env.GEMINI_TOTAL_BUDGET_MS = '3000';
  process.env.GEMINI_FIRST_TIMEOUT_MS = '150';
  process.env.GEMINI_MIN_ATTEMPT_MS = '1000';
  process.env.GEMINI_RETRY_BACKOFF_MS = '30';
  const calls = [];
  global.fetch = hangingFetch(calls);

  const t0 = Date.now();
  const { res, json } = await callPost();
  const elapsed = Date.now() - t0;
  assert.equal(res.statusCode, 504);
  assert.equal(json.code, 'GEMINI_TIMEOUT');
  assert.equal(calls.length, 2, '첫 시도(150ms) 뒤 남은 예산으로 예비 모델 1회만 더 시도한다');
  assert.deepEqual(json.meta.attemptedModels, [PRIMARY, 'gemini-3.1-flash-lite']);
  assert.ok(elapsed < 3000, `전체 예산 안에서 끝나야 합니다 (elapsed=${elapsed}ms)`);
  process.env.GEMINI_TOTAL_BUDGET_MS = '4000';
});

test('남은 예산이 최소 시도 시간보다 짧으면 새 모델을 부르지 않고 종료', async () => {
  process.env.GEMINI_TOTAL_BUDGET_MS = '2600';
  process.env.GEMINI_FIRST_TIMEOUT_MS = '150';
  process.env.GEMINI_MIN_ATTEMPT_MS = '1000';
  process.env.GEMINI_RETRY_BACKOFF_MS = '30';
  const calls = [];
  global.fetch = hangingFetch(calls);

  const { res, json } = await callPost();
  assert.equal(res.statusCode, 504);
  assert.equal(json.code, 'GEMINI_TIMEOUT');
  assert.equal(calls.length, 1);
  assert.deepEqual(json.meta.attemptedModels, [PRIMARY]);
  process.env.GEMINI_TOTAL_BUDGET_MS = '4000';
});

test('GEMINI_MODEL=gemini-2.5-flash-lite 이면 2.5 계열에만 thinkingBudget: 0 을 보낸다(3.x 폴백에는 안 보냄)', async () => {
  process.env.GEMINI_MODEL = 'gemini-2.5-flash-lite';
  const bodies = [];
  global.fetch = async (url, init) => {
    const model = modelFromUrl(url);
    bodies.push({ model, body: JSON.parse(init.body) });
    if (model === 'gemini-2.5-flash-lite') return geminiHighDemand();
    return geminiOk();
  };

  const { res, json } = await callPost();
  assert.equal(res.statusCode, 200);
  assert.equal(json.meta.model, 'gemini-3.1-flash-lite');
  assert.deepEqual(bodies.map((b) => b.model), ['gemini-2.5-flash-lite', 'gemini-3.1-flash-lite']);
  assert.deepEqual(bodies[0].body.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.equal(bodies[1].body.generationConfig.thinkingConfig, undefined);
});

test('200 이지만 빈 응답이면 재시도 없이 EMPTY_RESPONSE 로 종료', async () => {
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return jsonResponse(200, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] });
  };
  const { res, json } = await callPost();
  assert.equal(res.statusCode, 502);
  assert.equal(json.code, 'EMPTY_RESPONSE');
  assert.equal(calls, 1);
});

test('개인정보 가명화: 프롬프트에 이름·학교 추출 금지가 명시되고, 응답 name·school 은 항상 빈 문자열이다', async () => {
  let promptSeen = '';
  global.fetch = async (_url, init) => {
    promptSeen = JSON.parse(init.body).contents[0].parts[0].text;
    return geminiOk(); // REPORT에는 name '김서준', school '길음중학교' 가 들어 있음
  };
  const { res, json } = await callPost();
  assert.equal(res.statusCode, 200);
  assert.equal(json.report.name, '');
  assert.equal(json.report.school, '');
  // 프롬프트: 개인정보 추출 금지 + 가림막 영역 추측 금지 + 반복 인식 오류 주의사항 기본 내장
  assert.match(promptSeen, /개인정보는 절대 추출하지 말고/);
  assert.match(promptSeen, /name과 school은 항상 빈 문자열/);
  assert.match(promptSeen, /가림막/);
  assert.match(promptSeen, /\[반복 인식 오류 주의사항\]/);
  assert.match(promptSeen, /빗금\(\/\)/);
  assert.match(promptSeen, /△/);
  // 응답 본문 어디에도 학생 이름·학교가 남지 않는다.
  assert.ok(!res.body.includes('김서준'));
  assert.ok(!res.body.includes('길음중학교'));
});

test('normalizeReport: 어떤 입력이 와도 name·school 은 빈 문자열로 강제된다', () => {
  const out = handler.normalizeReport({ name: '홍길동', school: '아무고등학교', grade: '중2', score: 90, maxScore: 100, areas: {}, wrongs: [] });
  assert.equal(out.name, '');
  assert.equal(out.school, '');
  assert.equal(out.grade, '중2');
  assert.equal(out.score, 90);
});

test('BYOK 요청 키는 서버 키가 없을 때 사용되고, 응답에는 노출되지 않는다', async () => {
  delete process.env.GEMINI_API_KEY;
  let seenKey = '';
  global.fetch = async (_url, init) => {
    seenKey = init.headers['x-goog-api-key'];
    return geminiOk();
  };
  const { res, json } = await callPost({ images: [IMG], apiKey: 'byok-client-key-123' });
  assert.equal(res.statusCode, 200);
  assert.equal(seenKey, 'byok-client-key-123');
  assert.equal(json.meta.keySource, 'client');
  assert.ok(!res.body.includes('byok-client-key-123'));
  process.env.GEMINI_API_KEY = 'test-server-key';
});
