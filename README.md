# 파머스영어 내신 리포트 (pamus-exam-report)

**학원 학부모 발송용 1장 영어 내신 분석 리포트 웹앱**

내신 시험 결과를 학부모님께 보내는 **A4 1장짜리 분석·코칭 리포트**를 빠르게 만들고, PDF/인쇄하거나 카톡 발송용 이미지(PNG)로 저장하는 웹앱입니다. 학생·시험 정보, 영역별 성취도, 핵심 오답노트, 보완 학습 전략과 가정 내 코칭 한 줄을 입력하면 오른쪽(모바일에서는 `1장 미리보기` 탭)에 완성된 리포트가 실시간으로 그려집니다. 시험지 사진을 올리고 **✨ AI 자동 분석**을 누르면 Gemini가 학생 정보·영역별 점수·오답노트·코칭 초안을 자동으로 채워 줍니다.

## 주요 기능

- **편집하기 / 1장 미리보기 탭** — 모바일에서는 탭으로 전환, 넓은 화면에서는 좌우 분할
- **시험지 사진 첨부 (최대 8장)** — 사진 여러 장을 올려 보면서 오답노트를 입력 (사진은 현재 브라우저 세션에서만 미리보기로 유지되며, `✨ AI 자동 분석`을 누른 경우에만 압축되어 서버와 Google Gemini API로 전송됨)
- **✨ AI 자동 분석 (Gemini)** — 시험지 사진을 분석해 학생·시험 정보, 영역별 맞은 수/전체 문항, 핵심 오답노트, 출제 경향·강점 칭찬·3단계 학습 로드맵, 보완 전략·가정 코칭 초안을 자동 입력. 결과는 수정 후 저장·PDF/PNG로 내보낼 수 있음
- **API 키 간편 설정 (BYOK)** — 무료 Gemini API 키를 앱 안에서 한 번 입력하면 이 브라우저(`localStorage`)에만 저장. 다른 학원 원장님도 각자 본인 키로 바로 사용 가능
- **학생 · 시험 기본 정보** — 이름, 학교, 학년, 시험 시기, 획득 점수/만점, 직전 대비 점수 변화
- **영역별 성취도** — 어휘 · 어법 · 독해 · 서술형의 맞은 수/전체 문항과 정답률 막대
- **⌨️ 버튼형 오답 선택 (원탭)** — 2단계 `핵심 오답노트` 카드 맨 위의 빠른 오답 그리드에서 객관식 `1~30번`(+`＋ 31~35번 더 보기`), 서술형 `서술형 1~6` 버튼을 탭하면 `state.wrongs`에 해당 문항이 자동 추가/제거되고 미리보기·리포트에 즉시 반영됩니다. 선택된 버튼은 Speak 코랄 레드로 표시되며, AI 분석 결과나 기존 오답 카드의 `문항` 입력을 직접 고쳐도 버튼 선택 상태가 실시간으로 맞춰집니다. 영역·원인·해설은 아래 오답 카드에서 그대로 편집합니다.
- **🔍 인식 오류 리포트 (선택)** — AI가 시험지를 잘못 읽었을 때(채점 기호 혼동 · 붉은펜 흐림/번짐 · 기울기/그림자 · 손글씨 오독 · 문항 번호 밀림 · 서술형 부분점수 · 페이지 누락/중복 · 기타 표기) 복수 선택 칩과 100자 이내 메모(개인정보 금지)로 익명 제보합니다. AI 원본 스냅샷(`aiBaseline`) 대비 교사 수정 차이(점수 차이·오답 번호 증감)만 함께 보내며, 학생 이름·학교·전화번호·시험지 사진·base64는 절대 포함하지 않습니다. 반복되는 유형·메모는 다음 AI 분석 프롬프트의 `[반복 인식 오류 주의사항]`(최대 6개 규칙)에 자동 반영됩니다.
- **🛡️ 업로드 사진 상단 이름 가리기 (기본 ON 12%)** — 사진을 AI로 보내기 직전(Canvas 리사이즈·JPEG 인코딩 단계)에 사진 맨 위 12%(프리셋 끄기/12%/18%, 슬라이더 0~25%)를 불투명 다크 박스로 덮어 이름·학교·반·번호 영역이 AI 서버로 넘어가지 않게 합니다. 썸네일에도 가림막 영역(`이름 가림`)을 표시하고, 업로드 카드 하단에 `🔒 시험지 사진 원본은 서버·DB에 저장되지 않으며, AI 분석 직후 바로 폐기됩니다.` 안내를 표시합니다.
- **🔐 AI 가명화** — AI 시스템 프롬프트·스키마는 학생 이름·학교를 추출하지 않으며, 서버(`/api/analyze`)가 응답의 `name`·`school`을 항상 빈 문자열로 강제 마스킹합니다. AI 분석을 다시 실행해도 선생님이 브라우저에 입력해 둔 `state.name`·`state.school`은 덮어쓰지 않고 보존되어, 미리보기·PNG·PDF·카톡 공유 때만 브라우저 로컬에서 실제 이름이 표기됩니다. `담당 선생님 한마디` 다듬기(`/api/polish-note`)도 실제 이름 대신 가명 토큰 `__STUDENT__`만 전송하고(메모 속 이름도 전송 전 토큰으로 치환), 서버가 다듬은 문장의 토큰을 브라우저에서만 받침에 맞는 실제 이름·조사(`김서준이가` / `김지수가`)로 복원합니다.
- **핵심 오답노트** — 문항, 영역, 오답 원인(개념 부족 · 지문 오독 · 서술형 감점 · 실수 등), 핵심 해설
- **🏫 시험 출제 경향 & 난이도 · 🌟 강점 칭찬** — 점수 아래 2열 카드로 표시(2~3줄). 비워 두면 해당 카드는 리포트에서 숨겨짐
- **📅 다음 내신까지 학습 로드맵** — `1단계 · 기초 다지기 → 2단계 · 유형 변형 → 3단계 · 실전 모의`처럼 3단계 체크리스트(단계명 + 내용)로 입력하며, 오답노트 아래에 3열 카드로 표시. 비워 두면 블록이 숨겨짐
- **보완 학습 전략 · 가정 내 코칭** — 프리셋 4종(어법 중심 · 서술형 중심 · 실수 주의 · 최상위 유지)으로 초안 채우기
- **✉️ 담당 선생님 한마디** — AI 분석보다 학부모님이 가장 반기는 따뜻한 편지 카드. 평소 수업 태도나 응원 한 줄을 1~2문장으로 직접 적거나, 말투 예시 칩 3종(칭찬·격려형 / 아쉬움·응원형 / 집중 관리형)을 눌러 `{이름}`이 학생 이름으로 자동 치환된 초안을 살짝 고쳐 씁니다. **✨ 말투에 맞게 다듬기** — 칩으로 말투를 고르고 짧은 메모(예: `어휘력이 향상했고 스피킹이 자연스러움`)를 적은 뒤 버튼을 누르면 `/api/polish-note`가 선택한 말투로 2~3문장(90~180자)을 자연스럽게 풀어 주고, 결과가 바로 `선생님 한마디` 칸과 실시간 미리보기에 들어갑니다. 메모 칸에 글이 있을 때 칩을 바꾸면 템플릿으로 덮어쓰지 않고 말투만 바뀝니다. **비워 두면 요약형·상세형·PNG·PDF 어디에도 자동으로 나오지 않으며**, AI 자동 분석은 이 칸을 지어내지 않고 빈 값으로 둡니다. 리포트에는 크림·피치 편지 카드(배경 `#FFF9F0`, 테두리 `#F5DFC0`, 포인트 `#D97706`)와 `— 담당 강사` 서명으로 표시됩니다(값은 학생 리포트 본문 `teacherNote`에 저장).
- **🎨 리포트 디자인** — 포인트 색상 5종(딥그린 `#123c2d` · 네이비 `#1e3a5f` · 인디고 `#3b2f63` · 버건디 `#6b2737` · 차콜 `#26292e`)과 디자인 타입 3종(모던 카드형 · 클래식 성적표형 · 매거진 코칭형)을 골라 리포트 미리보기·PDF·PNG에 바로 반영
- **🏫 학원 정보 설정** — 학원명, 지점·부제(선택), 문의 전화, 담당자·강사, 주소, 작성일을 한 번 입력하면 브라우저에 유지되고 리포트·PDF·PNG에 바로 반영. `기본값 복원` 버튼 제공
- **저장된 학생 리포트** — 학생별 리포트를 여러 건 저장·불러오기·삭제
- **1장 미리보기** — `1장 맞춤 압축` 토글로 내용을 한 장에 맞춰 표시, **PDF/인쇄** 및 **카톡용 이미지(PNG) 저장**
- **빈 화면 기본 시작 · 예시 채우기(선택)** — 첫 접속이나 **새 학생**으로 열면 예시 데이터 없이 빈 입력 상태로 시작합니다. 편집 화면 맨 위의 **예시 채우기** 버튼을 누르면 샘플 학생(김서준 · 길음중학교 · 중2 · 92점) 데이터로 미리보기·디자인을 바로 체험할 수 있습니다. 이미 입력 중인 내용이 있으면 확인 후 바꿉니다(저장해 둔 학생 리포트는 그대로 유지).
- **라이트/다크 모드 자동 대응**, 외부 CDN 없음 — 화면·저장·PDF/PNG는 단일 HTML 파일 안에서 오프라인으로 동작하고, 네트워크 요청은 `✨ AI 자동 분석`(`/api/analyze`)과 `✨ 말투에 맞게 다듬기`(`/api/polish-note`), 초대 코드 확인(`/api/verify-code`)을 눌렀을 때만 발생합니다.

## 사용 방법

1. 앱을 열면 빈 리포트로 시작합니다. 상단 **새 학생** 버튼으로 새 빈 리포트를 열고, 예시 데이터가 필요하면 편집 화면 맨 위의 **예시 채우기**로 샘플을 불러올 수 있습니다. 이미 저장해 둔 학생 기록이 있으면 그대로 보존되며 마지막에 보던 리포트를 다시 엽니다.
2. **시험지 사진** 카드에서 사진을 최대 8장까지 올리고, 처음 한 번은 **API 키 설정**에서 Gemini API 키를 입력한 뒤 **✨ AI 자동 분석**을 누르면 자동으로 초안이 채워집니다. (AI 초안은 확인 후 자유롭게 수정하세요.)
3. 편집 화면에서 학생·시험 정보, 영역별 맞은 수, 오답노트, 코칭 문구를 확인·수정합니다.
4. **저장**을 누르면 학생별로 저장되고, 왼쪽 아래 **저장된 학생 리포트** 목록에서 다시 불러올 수 있습니다.
5. **1장 미리보기** 탭에서 결과를 확인하고 **PDF / 인쇄** 또는 **카톡용 이미지(PNG) 저장**을 누릅니다.
6. 상단의 **🏫 학원 정보 설정**에서 학원명·주소·문의 전화·담당자를 바꾸면 리포트 위·아래와 PNG/PDF에 바로 반영되고 브라우저에 저장됩니다. **🎨 리포트 디자인**에서 포인트 색상과 디자인 타입(모던 카드형/클래식 성적표형/매거진 코칭형)을 고를 수 있으며, 선택값도 함께 저장됩니다.
7. 파일럿 학원에 링크를 보낼 때는 `?academy=OO영어학원`처럼 URL 쿼리 파라미터로 학원 정보를 미리 채울 수 있습니다(`academy`, `subtitle`/`branch`, `phone`, `address`, `teacher`, `theme`, `design`). 쿼리에 명시한 값은 저장값보다 우선 적용되고 이 브라우저에 저장된 뒤 주소창에서 정리됩니다.

### 기본 공개값 안내

이 저장소는 공개 배포용 빌드이므로, 연락처와 주소의 기본값은 실제 학원 정보가 아닌 공용 플레이스홀더로 들어 있습니다.

- 연락처 기본값: `02-0000-0000`
- 주소 기본값: 없음(빈 값) — 입력란에 예시 `○○시·도 ○○구·군 도로명 주소`가 표시됩니다

앱 안의 **🏫 학원 정보 설정 → 문의 전화 / 주소** 칸에서 실제 값으로 바꿔 사용하세요(입력한 값은 그 브라우저의 `localStorage`에만 저장됨).

### 저장 데이터 (`localStorage`)

| 키 | 내용 |
| --- | --- |
| `pamus_academy_cfg_v1` | 학원명 · 지점/부제 · 담당 강사 · 문의 전화 · 주소 · 포인트 색상(`theme`) · 디자인 타입(`design`) |
| `pamus_reports_index_v1` | 저장된 리포트 id 목록 |
| `pamus_report_v1_<id>` | 학생별 리포트 본문 |
| `pamus_current_id_v1` | 마지막으로 열어 둔 리포트 id |
| `pamus_gemini_key_v1` | 앱에서 입력한 Gemini API 키(이 브라우저에만 저장, 선택 입력) |
| `pamus_mask_ratio_v1` | 업로드 사진 상단 이름 가림 비율(0~25%, 기본 12) |
| `pamus_recognition_feedback_local_v1` | 서버 저장소 테이블 미생성·오프라인 시 브라우저에만 임시 보관한 익명 인식 오류 제보(최대 50건) |

브라우저 데이터를 지우면 저장된 리포트와 API 키도 함께 초기화됩니다. 같은 브라우저·같은 주소에서만 유지되며, 리포트 본문은 서버로 전송되지 않습니다. (AI 자동 분석을 실행할 때만 사진과 키가 `/api/analyze`로 전송됩니다.)

## 프로젝트 구조

```
pamus-exam-report/
├── index.html     # 앱 전체 (HTML + CSS + JS + 인라인 SVG 아이콘 스프라이트)
├── admin.html     # 관리자 페이지 (/admin) — 학원 초대 코드 발급·사용량 현황·인식 오류 통계
├── lib/
│   ├── privacy.js         # 사진 상단 가림 비율 계산 + 담당 선생님 한마디 가명 토큰(__STUDENT__) 치환·복원
│   ├── wrong-grid.js      # 버튼형 오답 선택 그리드 양방향 토글 순수 로직
│   └── feedback-client.js # 인식 오류 리포트: aiBaseline 스냅샷·차이 요약·익명 페이로드·localStorage 폴백
├── api/
│   ├── analyze.js      # Vercel Serverless Function — Gemini 시험지 분석 API (POST /api/analyze) · 인식 오류 규칙 자동 주입 · name/school 강제 마스킹
│   ├── polish-note.js  # Vercel Serverless Function — '담당 선생님 한마디' 말투 다듬기 API (POST /api/polish-note) · __STUDENT__ 가명 처리
│   ├── recognition-feedback.js # 인식 오류 익명 제보 저장(POST)·관리자 통계(GET) API
│   ├── _recognition.js # 오류 유형·기본 주의사항·프롬프트 규칙 조립·집계 헬퍼
│   ├── verify-code.js  # 학원 초대 코드 확인 API (POST /api/verify-code)
│   ├── admin.js        # 관리자 API (GET/POST/PATCH/DELETE /api/admin)
│   └── _supabase.js    # Supabase REST 헬퍼 (초대 코드·사용 로그)
├── sql/
│   ├── schema.sql      # pamus_academies · pamus_usage_logs 스키마 + RLS + 시드
│   └── recognition_feedback.sql # pamus_recognition_feedback 스키마 + RLS (신규 마이그레이션)
├── tests/
│   ├── analyze.test.js      # analyze.js 단위 테스트 (모델 폴백·재시도·시간 예산, fetch 모킹, 가명화)
│   ├── polish-note.test.js  # polish-note.js 단위·통합 테스트 (프롬프트·말투·폴백·초대 코드·로그·월 한도 분리, 가명화)
│   ├── academy.test.js      # 초대 코드·사용량 DB·관리자 API 통합 테스트
│   ├── wrong-grid.test.js   # 버튼형 오답 토글 양방향 동기화 단위 테스트
│   ├── privacy.test.js      # 상단 가림 비율·가명 토큰 치환/복원·가명 요청 페이로드 단위 테스트
│   └── recognition-feedback.test.js # 익명 페이로드·피드백 API·프롬프트 자동 주입·테이블 부재 폴백 테스트
├── vercel.json    # Serverless Function maxDuration·/admin rewrite 설정
├── package.json   # 로컬 미리보기·테스트 스크립트
└── README.md
```

- 프론트엔드는 빌드 과정이 없는 **정적 웹앱**이고, AI 분석만 Vercel Serverless Function(`api/analyze.js`, 의존성 없음)이 처리합니다.
- 아이콘은 외부 스프라이트가 아니라 `index.html` 안의 `<symbol id="glyph-*">` 정의를 `#glyph-...` 참조로 사용합니다. (Pickle 미니앱 런타임이 주입하던 아이콘 스프라이트를 독립 실행용으로 `index.html`에 그대로 포함했습니다.)
- 상단 브랜드 아이콘은 Pickle 내부 경로 이미지 대신 인라인 SVG 배지로 대체했습니다.
- `오비에게 채팅으로 시험지 사진 분석 맡기기` 버튼은 Pickle 앱 전용 `prompt:` 링크라서, 일반 웹 브라우저에서는 안내 토스트만 표시합니다.

## AI 자동 분석 API (`/api/analyze`)

- **엔드포인트**: `POST /api/analyze`
  - 요청 예: `{ "images": ["data:image/jpeg;base64,...", ...], "apiKey": "AIza..." }` (사진 최대 8장, `apiKey`는 선택)
  - `GET /api/analyze`는 함수 상태 확인용 JSON(`ok`, `model`, `hasServerKey` 등)을 반환합니다.
- **API 키 우선순위**: Vercel 환경변수 `GEMINI_API_KEY` → 요청 본문의 `apiKey`(앱에서 입력한 BYOK 키). 둘 다 없으면 `400` `{"ok":false,"code":"NO_API_KEY","error":"API 키를 설정해 주세요."}`를 반환합니다.
- **모델·자동 폴백**: 기본 `gemini-3.5-flash-lite` (환경변수 `GEMINI_MODEL`로 변경 가능) → Gemini가 일시적 과부하(503 high demand 등)·한도 초과(429 RESOURCE_EXHAUSTED)·모델 미제공(404)을 반환하면 약 0.9초 백오프 후 검증된 예비 모델로 자동 전환합니다: `gemini-3.1-flash-lite` → `gemini-flash-lite-latest` → `gemini-3.1-flash-lite-preview` (환경변수 `GEMINI_FALLBACK_MODELS`로 교체 가능). 전체 시도는 Vercel `maxDuration` 60초 안에 끝나도록 총 55초 예산·시도별 타임아웃(1차 38초, 폴백 28초, 남은 시간 기준 제한)으로 제한하고, 모든 모델이 실패했을 때만 한국어 안내(`503 GEMINI_UNAVAILABLE`)를 반환합니다.
  - Gemini 2.5 계열만 `thinkingBudget: 0`을 자동 적용하고, 3.x 이상에는 `thinkingConfig`를 보내지 않습니다.
  - 응답 `meta`: `model`(실제 성공 모델), `requestedModel`, `fallbackUsed`, `attemptedModels`, `attempts`(모델별 상태·소요 시간), `elapsedMs`
  - `GET /api/analyze`에 `fallbackModels`·`models`(기본 → 폴백 순서)가 표시됩니다.
- **응답 구조**: 앱의 리포트 상태와 1:1 — `name`, `school`, `grade`, `period`, `score`, `maxScore`, `delta`, `areas`(vocab·grammar·reading·writing 각 `correct`/`total`), `wrongs`(`num`·`area`·`reason`·`note`), `improve`, `homeCoach`, `examTrend`(출제 경향·난이도), `strengths`(강점 칭찬), `roadmap`(`step`·`detail` 3단계 배열), `teacherNote`(담당 선생님 한마디 — 선생님이 앱에서 직접 작성하는 선택 필드라 AI는 항상 빈 문자열 `""`로 반환). **개인정보 가명화**: 프롬프트가 학생 이름·학교·전화번호·반·번호 추출을 금지하고, 서버가 `name`·`school`을 항상 빈 문자열로 강제 마스킹합니다(`meta.recognitionRules`에 `source`·`ruleCount`·`topTypes` 포함).
- **반복 인식 오류 규칙 자동 주입**: 분석 시 `pamus_recognition_feedback`의 최근 제보를 읽어 유형 상위 3개 + 자주 쓰인 표기 메모 상위 2개 + 기본 내장 주의사항으로 `[반복 인식 오류 주의사항]` 섹션(최대 6개 규칙)을 시스템 프롬프트에 넣습니다. 테이블 부재·DB 미설정·조회 실패 시에도 기본 내장 주의사항(빨간 빗금 `/`·`∨`·`×` 오답 기호, `△`·`-1` 부분 감점, 답안지 없는 문제지, 번호 밀림, 흐림·기울기, 서술형 부분점수)만으로 정상 분석합니다.
- **용량 처리**: 프론트에서 사진을 최대 1400~1800px JPEG로 리사이즈·압축(8장 합계 원본 약 2.5MB 이하)해 요청 본문(base64 약 3.33MB)이 Vercel 4.5MB 한도 안에 들어가도록 맞춥니다. 서버도 base64 합계 4.3MB 초과 요청은 `413 PAYLOAD_TOO_LARGE`로 막습니다.
- **키 발급**: [Google AI Studio](https://aistudio.google.com/apikey)에서 무료 Gemini API 키를 발급받아 앱의 `API 키 설정`에 입력하거나, Vercel 프로젝트 환경변수에 `GEMINI_API_KEY`를 등록하면 모든 사용자가 키 입력 없이 바로 쓸 수 있습니다.

## 담당 선생님 한마디 AI 다듬기 API (`/api/polish-note`)

선생님이 짧게 적은 관찰 메모를 학부모님께 보내는 **담당 선생님 한마디** 2~3문장(90~180자)으로, 선택한 말투에 맞게 자연스럽게 풀어 다듬습니다. (`teacherNote`는 AI 자동 분석이 채우지 않고, 이 기능도 선생님이 누를 때만 동작합니다.)

- **엔드포인트**: `POST /api/polish-note`
  - 요청 예: `{ "memo": "어휘력이 향상했고 스피킹이 자연스러움", "tone": "praise", "studentName": "김서준", "grade": "중2", "academyCode": "pamus-gileum" }` (`apiKey`는 선택, BYOK)
  - `memo`: 필수, 2~400자 (없음/짧음 `400 MEMO_REQUIRED`, 초과 `400 MEMO_TOO_LONG`)
  - `tone`: `praise`(칭찬·격려형) | `encourage`(아쉬움·응원형) | `focus`(집중 관리형) — 칩 값 `cheer`/`care` 별칭도 허용
  - `GET /api/polish-note`는 함수 상태 확인용 JSON(`ok`, `model`, `models`, `tones`, `hasServerKey` 등)을 반환합니다.
- **응답**: `{ ok: true, polished: "...", meta: { model, requestedModel, fallbackUsed, attemptedModels, attempts, tone, keySource, academy, elapsedMs } }`
- **프롬프트 원칙**: 메모에 적힌 사실만 살려 풀어 쓰고, 메모에 없는 점수·등수·수업 사례 지어내기, 과한 미사여구(`빛나는 미래`, `무한한 가능성`, `열정적으로`), `~했음을 확인했습니다` 같은 보고서 말투, 이모지·불릿을 금지합니다.
- **가명화(`__STUDENT__`)**: 프론트엔드는 `studentName: "__STUDENT__"` 토큰만 보내고 메모 안의 실제 이름도 전송 전에 토큰으로 치환합니다(`lib/privacy.js`). 서버는 프롬프트에 실제 이름을 절대 넣지 않으며, 클라이언트가 실수로 실명을 보내도 메모 속 이름을 토큰으로 중립화합니다(`meta.privacy.nameNeutralized`). 브라우저가 응답의 `__STUDENT__`(+조사)를 받침에 맞는 실제 이름으로 로컬 복원(`김서준이가` / `김지수가`)합니다.
- **모델·폴백**: `/api/analyze`와 같은 체인과 규칙(`gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → `gemini-flash-lite-latest` → `gemini-3.1-flash-lite-preview`, `GEMINI_MODEL`/`GEMINI_FALLBACK_MODELS` 환경변수)을 쓰며, 텍스트 응답만 받아 코드 펜스·머리말·감싼 따옴표를 정리합니다. 전체 예산 25초(`vercel.json` `maxDuration: 30`).
- **API 키**: `/api/analyze`와 동일 — Vercel `GEMINI_API_KEY` 우선, 없으면 요청 본문 `apiKey`. 응답·오류 메시지에 키를 노출하지 않습니다.
- **초대 코드·사용 로그**: DB 설정 시 `academyCode` 검증(없음/오류 401, 중지 403 — `/api/analyze`와 동일, `REQUIRE_ACADEMY_CODE=false`로 해제). 확인된 요청은 `pamus_usage_logs`에 `image_count: 0`으로 기록해 시험지 AI 분석(`image_count ≥ 1`)과 구분하며, **월 한도(`monthly_limit`)는 시험지 AI 분석 성공 횟수만 집계**합니다(다듬기는 한도를 소모하지 않음). 로깅 실패는 응답에 영향을 주지 않습니다.

## 학원 초대 코드 · 사용량 DB · 관리자 페이지 (`/admin`)

학원별로 발급한 **초대 코드**로 AI 자동 분석 사용을 확인하고, 사용량을 Supabase에 기록한 뒤 `/admin`에서 현황을 봅니다. (기존 openbuild 갤러리 테이블과 분리된 `pamus_academies`, `pamus_usage_logs` 두 테이블만 사용)

- **DB 스키마**: [`sql/schema.sql`](sql/schema.sql) — Supabase SQL Editor에서 실행 (idempotent, RLS 활성화 + anon 접근 차단, 서비스 롤 전용). 초기 시드: `pamus-gileum` → `파머스영어 길음캠퍼스` (무제한)
- **초대 코드 흐름**
  - 학원 전용 링크 `https://pamus-exam-report.vercel.app/?code=pamus-gileum` 로 열면 코드를 자동 확인·저장하고, 기본 학원명이면 학원명을 자동으로 세팅합니다(주소창의 `code`는 정리됨).
  - 코드는 브라우저 `localStorage`(`pamus_academy_code_v1`)에 저장되어 다시 묻지 않습니다. 상단 왼쪽 작은 배지(`학원명 · 코드 변경`)로 바꿀 수 있고, 코드가 없으면 AI 자동 분석을 누를 때 입력 모달이 열립니다.
  - 저장된 학생 리포트 보기·수동 입력·`예시 채우기`는 코드 없이도 그대로 동작합니다.
- **API**
  - `POST /api/verify-code` `{ code }` → `{ ok, academy:{code,name}, usage:{monthCount, monthlyLimit, unlimited, remaining, limitReached} }` (없는 코드 401, 중지된 코드 403)
  - `POST /api/analyze` — 요청 본문의 `academyCode` 검증. DB 설정 시 필수(`REQUIRE_ACADEMY_CODE=false`로만 해제). 코드 없음/오류 401, 사용 중지 403, 월 한도 초과 429. 성공·실패 결과를 `pamus_usage_logs`에 기록(로깅 실패는 응답에 영향 없음). 기존 Gemini 자동 재시도·폴백 4종·8장 제한·BYOK는 그대로.
  - `POST /api/polish-note` — 같은 초대 코드 검증 규칙(401/403)을 적용하고 `image_count: 0`으로 사용 로그를 기록합니다. 월 한도 집계(`monthly_limit`)에는 포함되지 않습니다.
  - 월 한도(`monthly_limit`)는 `ok = true` 이면서 `image_count ≥ 1`인 시험지 AI 분석 성공 기록만 집계합니다.
  - `/api/admin` — 헤더 `x-admin-password` 또는 `Authorization: Bearer <ADMIN_PASSWORD>` (timingSafeEqual). `GET` 현황·집계·최근 로그 50건, `POST` 코드 발급, `PATCH` 중지/재개·이름·메모·월 한도 수정, `DELETE?code=...` 삭제.
- **관리자 페이지**: `/admin` → `admin.html` (비밀번호 로그인, KPI 카드, 새 학원 코드 발급, 학원별 현황·전용 링크 복사·사용 중지/재개·수정, 최근 분석 로그, 모바일 대응)
- **필요한 Vercel 환경변수**: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`(Supabase secret key), `ADMIN_PASSWORD`(관리자 비밀번호). 셋 다 서버에서만 쓰이며 브라우저에 노출되지 않습니다.

## 인식 오류 익명 피드백 API (`/api/recognition-feedback`)

AI 사진 인식 오류 유형·표기 메모를 개인정보 없이 누적해 AI 분석 프롬프트를 자동 보정합니다.

- **DB 스키마**: [`sql/recognition_feedback.sql`](sql/recognition_feedback.sql) — `pamus_recognition_feedback` (RLS 활성화 + anon 차단, 서비스 롤 전용). 열: `id`, `academy_code`, `types`(text[]), `memo`(≤100자), `had_baseline`, `score_diff`, `wrong_count_diff`, `wrong_added`(text[]), `wrong_removed`(text[]), `created_at`.
- **POST `/api/recognition-feedback`**
  - 요청: `{ types: ['문항 번호 밀림', ...], memo?: '빗금(/)을 정답으로 읽음', diff?: { hadBaseline, scoreDiff, wrongCountDiff, wrongAdded, wrongRemoved }, academyCode: 'pamus-gileum' }`
  - 초대 코드 검증은 `/api/analyze`와 동일(DB 설정 시 필수, `REQUIRE_ACADEMY_CODE=false`로 해제; 401/403).
  - 검증: 유형은 8종 화이트리스트만 허용, 메모 100자 이하, 전화번호·이메일·주민번호·긴 숫자열 같은 개인정보 패턴은 `400 PERSONAL_INFO`, 빈 제보는 `400 EMPTY_FEEDBACK`. `diff`의 오답 번호 라벨은 `9번`·`서술형 3` 형식만 저장합니다.
  - 저장: 화이트리스트 컬럼만 insert → `201 { ok: true, stored: true, id }`.
  - **안전한 폴백**: `pamus_recognition_feedback` 테이블이 없거나 저장에 실패하면 `202 { ok: true, stored: false, fallback: true, reason: 'TABLE_MISSING' | 'DB_ERROR' | 'DB_NOT_CONFIGURED', message, defaultRules }` 로 응답하며(500 아님), 클라이언트는 `localStorage`(`pamus_recognition_feedback_local_v1`)에 같은 익명 페이로드를 임시 보관합니다.
- **GET `/api/recognition-feedback`** — 관리자 인증(`x-admin-password` 또는 `Authorization: Bearer <ADMIN_PASSWORD>`). `{ ok: true, available: true, stats: { total, byType: [{ type, count }], memos: [{ memo, count, lastAt }], recentMemos } }`. 테이블 미생성 시 `200 { ok: true, available: false, reason: 'TABLE_MISSING', message }` 로 `/admin`에 안내를 표시합니다.
- **관리자 페이지 `/admin`**: 하단 `🔍 인식 오류 통계` 카드에 유형별 건수 막대와 자주 틀린 표기 메모(익명)를 표시합니다.

## 로컬에서 실행

`index.html`을 브라우저로 바로 열어도 되고, 아래 명령으로 로컬 정적 서버를 띄울 수도 있습니다.

```bash
npm run dev
# 또는
python3 -m http.server 4173
```

그다음 브라우저에서 `http://localhost:4173` 을 엽니다. 정적 서버만으로는 `/api/analyze`가 없어 AI 분석이 동작하지 않으므로, AI까지 로컬에서 시험하려면 Node.js가 설치된 환경에서 `npx vercel dev`를 실행하세요.

`api/analyze.js` 단위 테스트(외부 호출 없음, fetch 모킹)는 아래로 실행합니다.

```bash
npm test
```

## 배포 (Vercel)

- Vercel에 저장소를 Import → Framework Preset `Other` → Build Command 비움 → Output Directory 기본값이면 `index.html`과 `api/analyze.js`가 함께 배포됩니다.
- GitHub `main`에 푸시하면 Vercel 자동 배포가 이어집니다.
- 서버 공용 키를 쓰려면 Vercel 프로젝트 **Settings → Environment Variables**에 `GEMINI_API_KEY`를 추가하세요. (없으면 각 사용자가 앱의 `API 키 설정`에서 본인 키를 1회 입력해 사용합니다.)
- `vercel.json`에서 `api/analyze.js`의 `maxDuration`을 60초, `api/polish-note.js`를 30초로 설정했습니다. `/admin`, `/admin/`은 `admin.html`로 rewrite 됩니다.
- 학원 초대 코드·사용량 DB·관리자 페이지를 쓰려면 Vercel 환경변수 `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_PASSWORD`를 등록하고 Supabase에 `sql/schema.sql`을 적용하세요. 인식 오류 통계까지 쓰려면 `sql/recognition_feedback.sql`도 함께 실행하세요(미실행 시에도 202 폴백과 기본 내장 주의사항으로 앱·AI 분석은 정상 동작).
- 정적 호스팅(GitHub Pages, Netlify, Cloudflare Pages 등)에 올리면 화면과 저장·PDF/PNG 기능은 그대로 동작하지만, `/api/analyze` 서버리스 함수가 없어 AI 자동 분석은 동작하지 않습니다.

## 기술 스택

- Vanilla HTML / CSS / JavaScript (외부 라이브러리 없음)
- 반응형 모바일 우선 레이아웃, 넓은 화면에서 좌우 2단(`data-wide`)
- `prefers-color-scheme` 기반 다크 모드
- Canvas 2D 기반 PNG 이미지 내보내기
