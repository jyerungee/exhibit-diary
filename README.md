# 전시 다이어리

혼자 보는 전시의 도슨트. 작품과 설명판을 찍으면 Gemini가 해설과 감상 질문을 주고, 내 답(글·음성)과 감상을 쌓아 둔다.
Supabase(로그인·DB·사진) + GitHub + Vercel(배포·서버 함수) + Gemini API.

## 폴더 구성

```
index.html  style.css  app.js  config.js
manifest.webmanifest  icon.svg  icon-180.png  icon-512.png
api/_lib.js  api/artwork.js  api/exhibitions.js
sql/01_tables.sql  sql/02_check.sql
vercel.json  package.json  .gitignore  .env.example  README.md
```

## 1. Supabase

1. supabase.com에서 새 프로젝트를 만든다 (지역: Northeast Asia (Seoul)).
2. **SQL Editor**에 `sql/01_tables.sql` 전체를 붙여 넣고 Run.
3. 이어서 `sql/02_check.sql`을 Run → 10줄 모두 ✅ OK인지 확인.
4. **Authentication → Sign In / Providers → Email**에서 *Confirm email* 끄기 (가입 즉시 로그인).
   같은 화면에서 *Minimum password length*를 **8**로 올린다 (화면도 8자 이상만 받는다).
5. **Project Settings → API**에서 *Project URL*과 *publishable key*를 복사한다.
   - `config.js`의 `SUPABASE_URL`, `SUPABASE_KEY`에 넣는다 (공개돼도 되는 값).
   - 같은 두 값을 Vercel 환경 변수 `SUPABASE_URL`, `SUPABASE_KEY`에도 넣는다.
   - **secret key는 어디에도 넣지 않는다.**

## 2. 키 받기

| 키 | 어디서 | 필수 |
| --- | --- | --- |
| `GEMINI_API_KEY` | Google AI Studio → Get API key. 새 키는 `AQ.`로 시작해도 정상 | 예 |
| `SEOUL_API_KEY` | 서울 열린데이터광장 → 인증키 신청 → **일반 인증키 신청** (서울시 통합회원 가입 필요) → 우측 상단 인증키 관리에서 확인 | 전시 검색용 |
| `DATA_GO_KR_KEY` | 공공데이터포털 로그인 → "한국문화정보원_한눈에보는문화정보조회서비스" 검색 → **활용신청** → 마이페이지에서 일반 인증키(Decoding) 복사 | 전시 검색용 |

- 공공 API 키가 없으면 그 검색만 건너뛰고, 직접 입력은 그대로 된다.
- 공공데이터포털은 승인까지 시간이 걸릴 수 있다(자동 승인이 아니면 보통 2~3일). 승인 메일이 오면 키를 넣는다.
- [웹에서 찾기]는 Gemini의 구글 검색 연동을 쓰는데, 무료 키에서는 이 기능만 막혀 있을 수 있다(해설은 되는데 웹 찾기만 429). 그때는 직접 입력한다.

## 3. GitHub → Vercel

1. GitHub에 새 저장소를 만들고 이 폴더 전체를 올린다. `.env`는 `.gitignore`에 있어서 올라가지 않는다.
2. vercel.com → Add New → Project → 저장소 선택. Framework Preset은 **Other**, Build Command·Output Directory는 비워 둔다.
3. **Settings → Environment Variables**에 넣는다:

| 이름 | 값 |
| --- | --- |
| `GEMINI_API_KEY` | AI Studio 키 |
| `GEMINI_MODEL` | `gemini-3.6-flash` (비우면 이 값) |
| `SUPABASE_URL` | Project URL |
| `SUPABASE_KEY` | publishable key |
| `SEOUL_API_KEY` | (선택) |
| `DATA_GO_KR_KEY` | (선택) |
| `ALLOWED_EMAILS` | (선택) 쉼표로 구분. 비우면 모든 계정 허용 |

하루 AI 한도(계정당 30회, 전체 500회)는 환경 변수가 아니라 Supabase **Table Editor → app_settings** 표의 value로 바꾼다. 사용자가 한도를 건드릴 수 없게 DB 안에만 둔다.

4. Deploy. 환경 변수를 바꾼 뒤에는 **Redeploy**해야 반영된다.
5. 휴대폰으로 배포 주소(https://….vercel.app)를 열고 공유 → **홈 화면에 추가**하면 앱처럼 쓴다.

> 카메라와 마이크는 HTTPS에서만 켜진다. PC에서 index.html 파일을 그냥 열면 서버 함수가 없어서 AI 기능이 안 된다. 반드시 Vercel 주소로 확인한다.

## 4. 보안 점검

여러 사람이 가입해서 쓰는 사이트라서 아래가 들어 있다.

| 위험 | 막는 방법 |
| --- | --- |
| 남의 기록·사진·녹음 보기 | 모든 표 RLS(본인 행만), 버킷 정책(자기 폴더만), 작품은 내 전시에만 붙일 수 있음 |
| 키 유출 | Gemini·공공 API 키는 Vercel 환경 변수에만. 브라우저에는 publishable key만. secret key는 쓰지 않음 |
| 비밀번호 | Supabase가 해시로 저장. 가입 시 8자 이상, 쉬운 비밀번호 거절 |
| 악성 스크립트(XSS) | 화면에 넣는 글은 모두 textContent. 링크는 http(s)만(DB 제약). CSP 헤더로 허용한 곳의 스크립트만 실행 |
| 남의 사이트에 끼워 넣기(클릭재킹) | `frame-ancestors 'none'`, `X-Frame-Options: DENY` |
| 봇 대량 가입으로 Gemini 사용량 고갈 | 계정당 하루 30회 + 전체 하루 500회 한도. 한도 값은 사용자가 못 읽는 app_settings 표에만 있음 |
| 저장 공간 채우기 | 파일당 5MB, 이미지·녹음 형식만, 계정당 파일 3000개 |
| 개인정보 | 가입 시 'Gemini로 전송·구글 서비스 개선에 쓰일 수 있음' 동의, [계정] → 계정 삭제로 기록·파일 전부 삭제 |
| 서버 함수 악용 | 로그인 토큰 확인 후에만 동작, 사진 경로는 본인 폴더만, 사진은 사용자 토큰으로 받아 버킷 정책이 한 번 더 확인 |

추가로 하면 좋은 것
- Gemini 키는 **결제를 연결하지 않은 무료 키**로 쓴다. 결제를 연결했다면 Google Cloud에서 예산 알림을 건다.
- 봇 가입이 보이면 Supabase **Authentication → Attack Protection**에서 CAPTCHA(Cloudflare Turnstile)를 켠다. 켜면 가입 화면에 위젯을 붙이는 코드가 더 필요하다.
- Supabase **Advisors → Security Advisor**를 한 번 돌려 경고가 없는지 본다.
- Supabase를 커스텀 도메인으로 쓰면 `vercel.json`의 CSP에 그 주소를 더한다.

## 5. 수용 기준 점검표

- [ ] 휴대폰에서 전시 등록 → 작품 1점 촬영 → 해설 받기까지 1분 안
- [ ] 외국어 설명판을 같이 찍으면 제목·작가가 설명판과 같고 한국어 번역이 붙음
- [ ] 알 수 없는 작품은 '확실하지 않음' + [고치기]로 직접 수정, 다시 해설해도 유지
- [ ] 두 번째 계정으로 로그인하면 첫 계정의 전시·작품·사진·녹음이 하나도 안 보임
- [ ] GitHub 저장소 검색: `AIza`, `sb_secret`, 공공 API 키 문자열이 없음
- [ ] 작품 5점 연속 촬영 → [완료] → [5점 등록] 한 번으로 모두 해설. 중간에 앱을 닫아도 찍은 사진이 '등록 안 된 사진'으로 남음
- [ ] 아이폰 Safari, 갤럭시 Chrome(또는 삼성 인터넷)에서 음성 답변 녹음 → 재생 → 받아쓰기
- [ ] "웨인 티보" 검색 → 장소·기간이 채워짐
- [ ] [달력] → [한 해 돌아보기]에 전시 수, 월별 관람, 좋아요 작품이 나옴

## 6. 막혔을 때

| 증상 | 확인할 것 |
| --- | --- |
| 로그인 화면에 "config.js에 … 넣어 주세요" | `config.js` 두 값 |
| "DB 표가 없어요" | `01_tables.sql` 실행 |
| "서버 설정(환경 변수)이 비어 있어요" | Vercel 환경 변수 → Redeploy |
| "AI 모델을 찾을 수 없어요" | `GEMINI_MODEL` 이름 (AI Studio의 모델 목록과 같게) |
| "AI가 지금 바빠요" | 무료 Gemini의 분당 한도. 1분 뒤 다시 |
| 카메라 대신 "휴대폰 카메라로 한 장씩" | 카메라 권한 거부 또는 HTTP 주소. 설정 → 사이트 권한 |
| 녹음 버튼이 권한 오류 | 아이폰: 설정 → Safari → 마이크 / 갤럭시: 주소창 자물쇠 → 권한 |
| "전체 AI 사용량이 다 찼어요" | app_settings 표의 `global_daily_ai_limit` 올리기 (무료 Gemini 하루 한도 안에서) |
| 화면이 하얗고 콘솔에 CSP 오류 | `vercel.json`의 Content-Security-Policy에 막힌 주소 추가 |
| 전시 검색이 비어 있음 | Vercel → Logs에서 `[exhibitions]` 줄 확인 (키 승인 대기, 키 형식) |

## 7. 프롬프트 다듬기 (PRD 5장 4단계)

`api/artwork.js` 맨 위 `DOCENT_SYSTEM`이 해설 규칙이다. 실제 사진으로 시험하면서 이렇게 고친다.
- 해설이 너무 길면 `description: 4~6문장`을 `3~4문장`으로.
- 유명하지 않은 작품에 이름을 붙이면 3번 규칙을 더 엄하게 (서버는 confidence가 low면 이름을 지운다).
- 질문이 퀴즈 같으면 `questions` 줄에 좋은 예시 질문 2개를 넣는다.
