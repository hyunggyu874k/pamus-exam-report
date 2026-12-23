/**
 * lib/privacy.js 단위 테스트
 * ① 업로드 사진 상단 이름 가림막 비율 계산 ② 담당 선생님 한마디 가명 토큰 치환·복원
 * 실행: node --test tests/*.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const P = require('../lib/privacy.js');

// ---------------------------------------------------------------------------
// 1) 상단 이름 가림막 비율
// ---------------------------------------------------------------------------
test('가림막 비율: 기본 12%, 0~25% 범위로 제한되고 %↔비율 변환이 왕복한다', () => {
  assert.equal(P.MASK_DEFAULT_RATIO, 0.12);
  assert.equal(P.MASK_MAX_RATIO, 0.25);
  assert.deepEqual(P.MASK_PRESETS, [0, 0.12, 0.18]);

  assert.equal(P.clampMaskRatio(0.12), 0.12);
  assert.equal(P.clampMaskRatio(0), 0);
  assert.equal(P.clampMaskRatio(-0.5), 0);
  assert.equal(P.clampMaskRatio(0.9), 0.25);
  assert.equal(P.clampMaskRatio('abc'), 0.12);
  assert.equal(P.clampMaskRatio(undefined), 0.12);

  assert.equal(P.percentToRatio(12), 0.12);
  assert.equal(P.percentToRatio(18), 0.18);
  assert.equal(P.percentToRatio(0), 0);
  assert.equal(P.percentToRatio(40), 0.25);
  assert.equal(P.percentToRatio(-3), 0);
  assert.equal(P.ratioToPercent(0.12), 12);
  assert.equal(P.ratioToPercent(0.18), 18);
  assert.equal(P.ratioToPercent(0.5), 25);
});

test('maskRect: 이미지 상단 비율만큼 불투명 박스 영역을 계산한다 (0%면 height 0)', () => {
  const r12 = P.maskRect(1400, 1800, 0.12);
  assert.deepEqual(r12, { x: 0, y: 0, width: 1400, height: 216, ratio: 0.12 });
  assert.equal(r12.height, Math.round(1800 * 0.12));

  const r18 = P.maskRect(800, 600, 0.18);
  assert.equal(r18.height, Math.round(600 * 0.18));

  const off = P.maskRect(800, 600, 0);
  assert.equal(off.height, 0);

  const clamped = P.maskRect(800, 600, 0.9);
  assert.equal(clamped.ratio, 0.25);
  assert.equal(clamped.height, 150);

  // 비율이 아주 작아도 최소 1px은 덮는다 (0%가 아닌 한)
  assert.equal(P.maskRect(100, 100, 0.001).height, 1);
  // 썸네일 오버레이 높이 문자열
  assert.equal(P.maskOverlayHeight(0.12), '12%');
  assert.equal(P.maskOverlayHeight(0.18), '18%');
  assert.equal(P.maskOverlayHeight(0), '0%');
});

// ---------------------------------------------------------------------------
// 2) 담당 선생님 한마디 가명 치환·복원
// ---------------------------------------------------------------------------
test('pseudonymizeText: 메모 속 전체 이름과 이름 부분을 __STUDENT__ 토큰으로 치환한다', () => {
  assert.equal(P.pseudonymizeText('김서준이가 어휘력이 향상했어요', '김서준'), '__STUDENT__이가 어휘력이 향상했어요');
  assert.equal(P.pseudonymizeText('서준이는 스피킹도 자연스러움', '김서준'), '__STUDENT__이는 스피킹도 자연스러움');
  assert.equal(P.pseudonymizeText('김서준 학생은 열심히 했습니다', '김서준'), '__STUDENT__ 학생은 열심히 했습니다');
  // 이름이 없으면 원문 그대로
  assert.equal(P.pseudonymizeText('어휘력이 향상했어요', ''), '어휘력이 향상했어요');
  // 일반 단어는 이름 부분 치환 규칙(조사·공백·문장부호 뒤)에 걸리지 않는다
  assert.equal(P.pseudonymizeText('지수함수 이야기는 어렵다', '김지수'), '지수함수 이야기는 어렵다');
});

test('restoreStudentName: __STUDENT__ 토큰(+조사)을 받침에 맞는 실제 이름으로 자연스럽게 복원한다', () => {
  // 받침 있는 이름: '김서준' → '서준이가' (앱 공통 호칭 규칙)
  assert.equal(P.restoreStudentName('__STUDENT__이가 요즘 어휘력이 향상되었습니다.', '김서준'), '김서준이가 요즘 어휘력이 향상되었습니다.');
  assert.equal(P.restoreStudentName('__STUDENT__가 수업에 열심히 참여합니다.', '김서준'), '김서준이가 수업에 열심히 참여합니다.');
  assert.equal(P.restoreStudentName('__STUDENT__는 스피킹이 자연스러워졌습니다.', '김서준'), '김서준은 스피킹이 자연스러워졌습니다.');
  assert.equal(P.restoreStudentName('__STUDENT__를 많이 칭찬해 주세요.', '김서준'), '김서준을 많이 칭찬해 주세요.');
  assert.equal(P.restoreStudentName('__STUDENT__의 집중력이 좋아졌습니다.', '김서준'), '김서준의 집중력이 좋아졌습니다.');
  assert.equal(P.restoreStudentName('__STUDENT__(이)가 잘했어요.', '김서준'), '김서준이가 잘했어요.');
  assert.equal(P.restoreStudentName('__STUDENT__ 학생은 열심히 했습니다.', '김서준'), '김서준 학생은 열심히 했습니다.');

  // 받침 없는 이름: '김지수' → '지수가'
  assert.equal(P.restoreStudentName('__STUDENT__가 요즘 스피킹이 자연스러워졌습니다.', '김지수'), '김지수가 요즘 스피킹이 자연스러워졌습니다.');
  assert.equal(P.restoreStudentName('__STUDENT__이가 열심히 했습니다.', '김지수'), '김지수가 열심히 했습니다.');
  assert.equal(P.restoreStudentName('__STUDENT__는 어휘력이 좋아졌습니다.', '김지수'), '김지수는 어휘력이 좋아졌습니다.');
  assert.equal(P.restoreStudentName('__STUDENT__을 칭찬합니다.', '김지수'), '김지수를 칭찬합니다.');

  // 조사 없이 이름만 쓰인 경우, 이름 뒤 일반 단어가 붙어도 공백을 삼키지 않는다
  assert.equal(P.restoreStudentName('__STUDENT__ 이번에 많이 성장했습니다.', '김서준'), '김서준 이번에 많이 성장했습니다.');

  // 학생 이름이 비어 있으면 중립 표기 '학생'으로 복원
  assert.equal(P.restoreStudentName('__STUDENT__이가 열심히 했습니다.', ''), '학생이 열심히 했습니다.');
  assert.equal(P.restoreStudentName('__STUDENT__는 밝습니다.', ''), '학생은 밝습니다.');
});

test('왕복 변환: 메모 가명화 → 응답 복원 시 원래 이름과 자연스러운 조사로 돌아온다', () => {
  const name = '김서준';
  const memo = '김서준이가 어휘력이 향상했고 서준이는 스피킹이 자연스러워짐';
  const pseudo = P.pseudonymizeText(memo, name);
  assert.ok(!pseudo.includes('김서준'));
  assert.ok(!pseudo.includes('서준'));
  assert.equal(pseudo, '__STUDENT__이가 어휘력이 향상했고 __STUDENT__이는 스피킹이 자연스러워짐');
  // 메모에 남은 원래 조사가 붙은 토큰도 복원 시 받침에 맞는 조사로 바뀐다
  assert.equal(P.restoreStudentName(pseudo, name), '김서준이가 어휘력이 향상했고 김서준은 스피킹이 자연스러워짐');

  // AI가 토큰을 그대로 살려 문장을 다듬었다고 가정
  const aiOut = '__STUDENT__이가 요즘 어휘력이 많이 향상되었고, __STUDENT__는 스피킹도 한결 자연스러워졌습니다.';
  const restored = P.restoreStudentName(aiOut, name);
  assert.equal(restored, '김서준이가 요즘 어휘력이 많이 향상되었고, 김서준은 스피킹도 한결 자연스러워졌습니다.');
  assert.ok(!restored.includes('__STUDENT__'));
});

test('buildPolishRequestPayload: /api/polish-note 요청 페이로드에 실제 학생 이름이 어디에도 없다', () => {
  const payload = P.buildPolishRequestPayload({
    memo: '김서준이가 어휘력이 향상했고 서준이는 스피킹이 자연스러움',
    name: '김서준',
    tone: 'praise',
    grade: '중2',
    academyCode: 'pamus-gileum'
  });
  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes('김서준'));
  assert.ok(!serialized.includes('서준')); // 이름 부분도 없음
  assert.equal(payload.studentName, '__STUDENT__');
  assert.equal(payload.memo, '__STUDENT__이가 어휘력이 향상했고 __STUDENT__이는 스피킹이 자연스러움');
  assert.equal(payload.tone, 'praise');
  assert.equal(payload.grade, '중2');
  assert.equal(payload.academyCode, 'pamus-gileum');

  // 이름이 없는 리포트면 중립 표기(빈 문자열)
  const noName = P.buildPolishRequestPayload({ memo: '어휘력 향상', name: '', tone: 'focus', grade: '' });
  assert.equal(noName.studentName, '');
  assert.equal(noName.memo, '어휘력 향상');
  assert.ok(!('academyCode' in noName));
});
