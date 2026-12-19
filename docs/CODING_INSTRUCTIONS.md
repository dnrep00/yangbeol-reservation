# 양벌 테니스 돔 자동 예약 프로그램 — 코딩 지시문

> 이 문서는 구현을 맡을 개발자(또는 AI 코딩 에이전트)에게 주는 지시문이다.
> 2026-12-17에 예약 사이트를 직접 조사한 결과를 바탕으로 작성했다. 로그인한 상태에서 신청서 작성 페이지까지 확인했고, 최종 제출은 하지 않았다.
> **예약은 선착순 접수다** (사용자 확인).

---

## 1. 목표

- Node.js 프로그램이 원하는 **날짜 + 시간 목록**을 입력받아 광주시스포츠통합센터 예약 사이트에서 양벌 테니스 돔 코트(1~12번)를 예약한다.
- 계정/비밀번호는 별도 설정 파일에서 읽어 로그인한다.
- **캡차는 사람이 입력한다.** 프로그램은 캡차 입력란에 포커스를 두고 기다리다가, 사람이 입력하면 이어서 그 건의 예약을 끝내고 다음 건으로 넘어간다.
- 매월 18일 09:00(KST)에 다음 달 예약이 열린다. 프로그램을 미리 실행해 로그인한 상태로 대기하다가, 09:00이 되면 바로 예약을 시작한다.

## 2. 가능성 검토 결론

**가능하다.** 근거:

| 항목 | 확인 결과 |
|---|---|
| 페이지 구조 | URL 파라미터만으로 센터/시설/코트/날짜를 지정할 수 있다 (아래 3장). |
| 빈 시간 조회 | 로그인 없이 호출할 수 있는 JSON REST API가 있다 (`place_time_state_list`). 브라우저 클릭 없이 12개 코트를 빠르게 훑을 수 있다. |
| 캡차 | 이미지 캡차(`/Captcha/String`, 최대 6자)다. reCAPTCHA 같은 봇 탐지가 아니므로, 사람이 보이는 브라우저 창에 직접 입력하는 방식으로 충분히 처리할 수 있다. |
| 신청 흐름 | 시간 체크 → 캡차 ① → [대관신청] → 서버 검증(`rent_reservation_check`) → 신청서 작성(`action=write`) → 캡차 ② → [시설예약신청](`write_proc`). 브라우저 자동화(Playwright)로 그대로 따라갈 수 있다. |

**한계 / 주의:**

1. **예약 1건마다 캡차를 2번 입력해야 한다** (확인됨).
   - ① 시간 선택 화면에서 [대관신청]을 누를 때 (`&captcha=`로 넘어감)
   - ② 신청서 작성 화면에서 [시설예약신청]을 누를 때 (writeForm의 `captcha` 필드)

   그래서 10건을 예약하면 사람이 20번 입력해야 한다. 프로그램이 할 일은 캡차 이외의 모든 단계(시간 체크, 신청서 입력, 동의 체크)를 자동으로 끝내 두어, 사람이 하는 일을 "캡차 입력 + Enter" 두 번으로 줄이는 것이다.
2. **신청서 화면에 들어가도 자리가 잡히지 않는다** (확인됨). 신청서 화면을 띄운 상태에서도 그 시간은 계속 `use_yn: "N"`(예약 가능)이었다. **실제 선점은 최종 제출(`write_proc`) 순간에 결정된다.** 두 번째 캡차를 빨리 입력할수록 유리하다.
3. **캡차는 한 탭씩 순차 처리한다.** 캡차는 세션에 묶여 있어서, 같은 세션에서 다른 탭이 캡차 이미지를 새로 불러오면 앞의 값이 무효가 될 가능성이 높다(미확인). 여러 탭을 동시에 쓰는 방식은 넣지 않는다.
4. **로그인 세션은 25~30분이면 자동으로 만료된다** (로그인 화면 안내). 미리 로그인하고 대기하려면 세션 유지(keep-alive)가 꼭 필요하다.
5. 한 번의 신청으로 **같은 코트·같은 날짜의 연속된 회차**를 함께 신청할 수 있다 (`time_no`를 `|`로 이어 붙임, 사이트가 "연속된 시간을 선택해주세요"라고 검증함). 서로 다른 날짜나 코트는 따로 신청해야 한다.
6. 1인당 월 예약 횟수 제한, 같은 날 중복 제한이 있을 수 있다. `rent_reservation_check`의 오류 메시지(`data.description`)를 그대로 기록하고 다음 건으로 넘어간다.
7. 사이트 이용약관에 자동화 관련 조항이 있는지 사용자가 확인한다. 캡차 자동 풀이(OCR, 외부 풀이 서비스)는 **절대 구현하지 않는다.**

## 3. 사이트에서 확인한 사실 (2026-12-17 기준)

### 3.1 식별자

- 기본 URL: `https://gjcenter.gjcs.or.kr`
- 센터: `center=GJCS03` (시민체육관&양벌 테니스 돔). REST API에서는 `company_code`.
- 시설: `part=10` (양벌 테니스 돔 대관). REST API에서는 `part_code`.
- 신청 목적: `rent_type=1001`
- 코트 → `place` 코드:

| 코트 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| place | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 | 33 | 34 | 35 | 36 |

(코트 번호 = place − 24. 코드는 하드코딩하되 시작할 때 `/rest/common/place?company_code=GJCS03&group_cd=&part_code=10`으로 검증한다.)

### 3.2 페이지 URL

- 특정 날짜·코트의 시간 선택 화면:
  `/fmcs/3?facilities_type=T&base_date=YYYYMMDD&rent_type=1001&center=GJCS03&part=10&place=25`
  (`facilities_type=T`이면 그 날짜의 시간표가 곧바로 표시된다.)
- 신청서 작성 페이지: [대관신청] 클릭 시 사이트 JS가 다음 URL을 만든다:
  `/fmcs/3` + `WRITE_LINK_URL`(= `?facilities_type=C&center=GJCS03&part=10&base_date=…&action=write&place=…`)
  `&comcd=GJCS03&part_cd=10&place_cd=25&time_no=1031|1032&rent_type=1001&rent_date=YYYYMMDD&captcha=XXXXXX`
  → **URL을 직접 만들지 말고 반드시 화면에서 버튼을 클릭한다.** 사이트의 검증 호출(`check_login.jsp`, `rent_reservation_check`)을 그대로 거치게 하기 위해서다.

### 3.3 REST API (조회 전용, GET, JSON)

| 용도 | 경로 | 주요 파라미터 |
|---|---|---|
| 월 달력 상태 | `/rest/facilities/place_month_state_list` | company_code, part_code, place_code, base_date, rent_type, mem_no |
| 하루 시간표 | `/rest/facilities/place_time_state_list` | 위와 같음 (base_date = 해당 날짜) |
| 로그인 확인 | `/tools/check_login.jsp` | — (`ISLOGIN`, `LOGIN_URL` 반환) |
| 신청 사전검증 | `/rest/facilities/rent_reservation_check` | company_code, part_code, place_code, start_date, mem_no, time_datas (사이트 JS가 호출, 직접 호출 금지) |

하루 시간표 응답 항목 예 (개인정보 필드 `detail`은 저장·출력하지 말 것):

```json
{ "date":"2026-12-22", "place_cd":"25", "place_nm":"1번 코트",
  "time_no":"1031", "time_nm":"1부", "start_time":"06:00", "end_time":"08:00",
  "use_yn":"N", "rent_amt":55000 }
```

- `use_yn: "N"` = 예약 가능, `"Y"` = 예약됨.
- 평일 회차 예: 1부 06–08, 2부 08–10, 3부 11–13, 4부 13–15, 5부 15–17, 6부 18–20, … (주말·요일별로 다를 수 있으므로 하드코딩 금지, 항상 API로 매칭)
- 월 달력 `state_cd`: 10 예약가능, 11/15 신청 가능 계열(15 = 추첨접수), 20 예약완료, 30 휴관일 등.

### 3.4 시간 선택 화면 DOM

- 시간 체크박스: `.proc_list .list .regist_list input[name="time"]`, id `checkbox_time_N`
  - value 형식: `"1031;1부;0600;0800;1"` (= time_no;회차명;시작HHmm;종료HHmm;1). value의 첫 토큰으로 time_no를 매칭한다.
  - 예약완료 행은 `value=""`, `disabled`, `display:none`
- 신청 목적 라디오: `input[name="rent_type"]` — `1001` 체육경기(기본 선택) / `2001` 체육이외경기
- 캡차 확인 API: `GET /Captcha/Check/{입력값}?time=…` → `{error, equals}`. 이 API가 캡차를 소진하는지는 확인하지 않았으므로 **호출하지 않는다.** 틀리면 서버 오류 메시지를 받아 다시 입력하게 한다.
- 캡차 이미지: `img#captcha_string_image` (src `/Captcha/String`)
- 캡차 입력: `input#captcha[name="captcha"]` (maxlength 6)
- 캡차 새로고침 버튼: `button.process_captcha_reload` / 음성듣기: `button.process_captcha_audio`
- 신청 버튼: `button.action_application`
- 사이트는 오류를 `alert()`로 알린다 → Playwright `page.on('dialog')`로 메시지를 잡아 기록한 뒤 닫는다. 로그인 유도 `confirm()`은 dismiss하고 재로그인 루틴을 탄다.

### 3.5 로그인

- 로그인 페이지: `/fmcs/18` (`check_login.jsp`의 `LOGIN_URL`)
- 폼: `form#memberLoginForm` (POST `/fmcs/18`)
  - `input#user_id[name="user_id"]`, `input#user_password[name="user_password"]`
  - hidden `SecurityToken`(페이지마다 새로 발급) → **폼에 직접 입력하고 버튼을 클릭**한다. POST를 직접 만들지 않는다.
  - 제출 버튼: `form#memberLoginForm button[type="submit"]`
- 로그인 화면에는 캡차가 없다.
- 로그인 확인: `GET /tools/check_login.jsp` → `{"ISLOGIN":true,"LOGIN_URL":"/fmcs/18"}` (응답 앞에 줄바꿈이 붙으므로 trim 후 JSON 파싱)
- 로그인하면 페이지 전역 변수 `MEM_NO`가 채워진다.

### 3.6 신청서 작성 페이지 (`action=write`)

- URL 예: `/fmcs/3?facilities_type=T&center=GJCS03&part=10&base_date=20261222&action=write&place=25&comcd=GJCS03&part_cd=10&place_cd=25&time_no=1031;1부;0600;0800;1&rent_type=1001&rent_date=20261222&captcha=XXXXXX`
- 폼: `form#writeForm`, POST, action `?action=write_proc`
- hidden 필드(페이지가 채움, 건드리지 않음): `SecurityToken, type, company_code, part_code, place_code, guest_yn, mem_no, team_no, type_cd, start_date, start_time, end_date, end_time, time_datas, total_amount`
- 사용자 입력 필드 (`*` = 사이트 JS에서 필수 검사):

| name / id | 라벨 | 비고 |
|---|---|---|
| `mem_nm` * | 신청자명 | 회원 정보로 **미리 채워져 있음** |
| `team_nm` * | 대표자(또는 단체명) | 비어 있음 → 설정값 입력 |
| `team_yn` * | 단체/개인 구분 (radio `Y` 단체 / `N` 개인) | 기본 `N` |
| `users` * | 참가인원(명) | 숫자, 비어 있음. 안내문: "코트당 2~8명" |
| `mobile_tel` * | 휴대전화번호 | 회원 정보로 **미리 채워져 있음** |
| `tel` | 전화번호 | 선택 |
| `title` | 행사(경기)명 | 선택 |
| `purpose` * | 이용목적 | maxlength 50, 비어 있음 |
| `agree_use` * | 시설사용 조건 및 운영조례 동의 (checkbox `Y`) | 체크 필요 |
| `agree_private` * | 개인정보 수집·이용 동의 (checkbox `Y`) | 체크 필요 |
| `captcha` * | **두 번째 캡차** | 사람이 입력 |

- 제출 버튼: `form#writeForm button[type="submit"]` (텍스트 "시설예약신청")
- 사이트 JS의 submit 검증 순서: mem_nm → team_nm → team_yn → users → mobile_tel → purpose → agree_use → agree_private → captcha(빈 값만 검사, 정답 여부는 서버에서 검사)
- 요금: 회차별 금액(예: 평일 06–18시 55,000원, 18시 이후 66,000원)이 표시된다. 신청서에는 결제 화면이 없다.
- **결제는 신청 후 별도로 한다** (확인됨): `GET /rest/facilities/rent_pay_delay_message?company_code=GJCS03`의 안내 문구는 "※ 시설이용료는 접수일시 기준 48시간 이내 입금되지 않으면 자동취소 처리됩니다."이지만, **실제 운영은 관리자가 승인(심의)한 뒤 48시간 안에 입금하는 방식이다** (사용자 확인, 2026-12-19). → 프로그램은 **신청까지만** 한다. 결과 요약에 "승인 후 48시간 안에 입금 필요" 안내를 출력하고, 사이트 안내 문구는 화면에 쓰지 않는다. 입금은 사람이 직접 한다.
- 내 예약 목록: `GET /rest/facilities/rent_list?company_code=GJCS03&mem_no={MEM_NO}&type=&page=1&page_size=10&call_date={ms}` → `{result_values:[…], total_count, result_code, result_message}`. 예약이 없는 계정으로만 확인해서 `result_values` 항목의 필드 구조와 `type` 코드의 의미는 미확인이다.
- **신청서 화면 진입만으로는 자리가 잡히지 않는다.**
- **캡차 ② 입력란에서 Enter를 눌러도 제출되지 않는다** (시험 예약에서 확인). 반드시 `button[type="submit"]`("시설예약신청")을 클릭해야 한다.
- 시설 승인 방식은 `place_detail` API 기준 "심의승인"이다.

### 3.7 제출 결과와 취소 (2026-12-17 시험 예약으로 확인)

시험 예약: 2026-12-29 1번 코트 1부 → 접수 → 바로 취소.

- **제출 성공 시** 다음 화면으로 이동한다:
  `/fmcs/3?rent_no={접수번호}&comcd=GJCS03&_reg_end=Y&action=reg_read`
  - 제목: "대관신청(대관 내역 상세)"
  - 본문 첫 문구: "시설대관 예약 신청완료" / "아래 시설에 대한 시설대관 예약이 완료되었습니다."
  - 표의 `대관상태` = "심의중(신청)", `접수번호` = rent_no
  - 화면에 회원 이름·휴대폰이 나오므로 스크린샷은 마스킹한다
- **제출 직후 조회:** 해당 슬롯 `use_yn`이 `"Y"`로 바뀌었다. `rent_list`(type 빈 값)에 항목이 생겼다.
- `rent_list` 항목 필드: `comcd, comnm, rent_no, part_cd, part_nm, place_cd, place_nm, reg_date, mem_no, mem_nm, user_nm, user_tel, team_nm, purpose, users, rent_date("2026-12-29"), rent_time("06:00 ~ 08:00"), state_cd, state_nm, notice_refund, agree_personinfo, agree_use, agree_refund, sale_amt, rent_gbn_cd, rent_gbn_nm, total_count`
  - `state_cd`: `"10"` 심의중(신청), `"40"` 예약취소 (그 밖의 코드는 미확인. 승인 시 바뀔 것으로 보임)
  - `type=1/2/3`으로는 아무것도 나오지 않았다. 빈 값(`type=`)을 사용한다.
- **성공 판정 (확정):** URL이 `action=reg_read`이고 `rent_no`가 있으면 성공이다. 그리고 `rent_list`에서 같은 `rent_date`·`place_cd`·`rent_time`이면서 `state_cd !== "40"`인 항목이 있는지 확인한다.
- **취소:** 상세 화면(`action=reg_read`)의 `a.action_cancel` "예약취소" 링크를 누른다.
  - 링크: `?rent_no={rent_no}&comcd=GJCS03&_reg_end=Y&action=cancel`
  - 누르면 `confirm('예약 취소를 하시겠습니까?')`이 뜨고, 취소되면 `alert('신청 취소가 완료되었습니다.')`가 뜬다.
  - 취소 후 대관상태가 "예약취소"(`state_cd "40"`)로 바뀌고, 슬롯은 즉시 `use_yn: "N"`으로 돌아온다.
  - 입금 전 본인 취소에 불이익이 있는지는 규정상 불분명하다. 프로그램에는 **자동 취소 기능을 넣지 않는다.**
- **결제:** 관리자 승인 후 48시간 안에 입금하지 않으면 자동 취소된다. 조례 제16조에 따르면 사용료 미납 시 사용허가 취소와 함께 **최대 30일간 사용이 제한될 수 있다.** 그래서 결과 요약에 "승인 후 48시간 안에 입금하거나, 쓰지 않을 예약은 직접 취소하세요"를 강조해서 출력한다.

## 4. 기술 스택

- Node.js 20+ (현재 PC: v24), ESM
- **Playwright** (`playwright`, Chromium, `headless: false`) — 사람이 캡차를 볼 수 있어야 하므로 화면이 보이는 브라우저
- 조회 API 호출은 Playwright 컨텍스트의 `page.request` 또는 `context.request`를 써서 같은 쿠키를 공유한다
- 기타: `dayjs`(+timezone 플러그인), `zod`(설정 검증), `pino` 또는 단순 콘솔 로거
- 테스트: `node:test` 또는 `vitest` (매칭 로직 단위 테스트)

## 5. 파일 구조

```
yangbeol-reservation/
├─ package.json
├─ .gitignore                # config/account.json, logs/, .auth/ 포함
├─ config/
│  ├─ account.example.json   # 커밋용 예시
│  ├─ account.json           # 실제 계정 (git 제외)
│  ├─ settings.json          # 동작 설정
│  └─ requests.json          # 예약 희망 목록
├─ src/
│  ├─ index.js               # CLI 진입점
│  ├─ config.js              # 설정 로드 + zod 검증
│  ├─ site.js                # 상수(URL, 코드표), REST 조회 함수
│  ├─ auth.js                # 로그인, 세션 유지, 로그인 확인
│  ├─ planner.js             # 희망 목록 → 예약 후보(코트/time_no) 매칭
│  ├─ reserver.js            # 한 건 예약 (페이지 이동 → 체크 → 캡차 대기 → 신청 → 신청서 제출)
│  ├─ captcha.js             # 사람 입력 대기 로직
│  ├─ scheduler.js           # 서버 시각 동기화, 09:00 대기
│  └─ logger.js
├─ logs/                     # 실행 로그, 스크린샷
└─ test/planner.test.js
```

## 6. 설정 파일

### 6.1 `config/account.json` (git 제외)

```json
{ "userId": "아이디", "password": "비밀번호" }
```

- 환경변수 `YB_USER_ID`, `YB_PASSWORD`가 있으면 그 값을 우선한다.
- 비밀번호는 절대 로그에 남기지 않는다.

### 6.2 `config/settings.json`

```json
{
  "openAt": "auto",              // "auto" = 매월 18일 09:00:00 KST, 또는 ISO 시각 지정
  "preLoginMinutes": 10,         // 오픈 몇 분 전에 로그인할지
  "keepAliveSeconds": 120,       // 세션 유지용 check_login 주기
  "dryRun": true,                // true면 신청서 최종 제출 직전에 멈춤
  "captchaTimeoutSeconds": 120,  // 캡차 입력 대기 최대 시간
  "maxRetriesPerItem": 2,
  "courtPreference": [1,2,3,4,5,6,7,8,9,10,11,12],
  "slowMo": 0,
  "application": {               // 신청서(writeForm) 입력값
    "teamName": "홍길동",         // team_nm (대표자 또는 단체명)
    "teamYn": "N",               // N 개인 / Y 단체
    "users": 4,                  // 참가인원 (2~8)
    "purpose": "테니스 동호회 운동", // 이용목적 (50자 이내)
    "title": "",                 // 행사명 (선택)
    "tel": ""                    // 전화번호 (선택)
    // mem_nm, mobile_tel은 회원 정보로 미리 채워지므로 비어 있을 때만 덮어씀
  }
}
```

### 6.3 `config/requests.json` — 예약 희망 목록

우선순위는 배열 순서다.

```json
[
  { "date": "2027-01-09", "start": "08:00", "courts": "any", "count": 1 },
  { "date": "2027-01-09", "start": "10:00", "courts": [5, 6, 7], "count": 1 },
  { "date": "2027-01-16", "start": ["08:00", "10:00"], "courts": "any", "sameCourt": true },
  { "date": "2027-01-23", "part": "2부", "courts": "any" }
]
```

- `start`: 회차 시작 시각(문자열 또는 연속 회차 배열). `part`(예: "2부")로 지정해도 된다.
- `courts`: `"any"`이면 `settings.courtPreference` 순서로 찾고, 배열이면 그 순서로 찾는다.
- `count`: 같은 날짜·시간에 코트 몇 면을 잡을지 (기본 1).
- `sameCourt`: 연속 회차를 같은 코트로 한 번에 신청 (기본 true).
- CLI 인자로도 받을 수 있게 한다: `--req "2027-01-09 08:00 any"` (여러 개 가능).

## 7. 실행 흐름

```
npm start                 # 설정대로 오픈 대기 → 예약
npm start -- --now        # 대기 없이 바로 실행 (취소분 잡기용)
npm start -- --dry-run    # 최종 제출 직전까지만
npm run check             # 로그인·조회만 테스트 (예약 안 함)
```

### 7.1 시작 단계

1. 설정을 로드하고 검증한다. 희망 날짜가 오픈 대상 월(다음 달)인지 확인한다.
2. Chromium을 `headless:false`로 띄운다. `launchPersistentContext('.auth/profile')`로 쿠키를 유지해도 된다.
3. **서버 시각 동기화**: 예약 사이트에 HEAD/GET 요청을 몇 번 보내 `Date` 헤더와 로컬 시계의 차이(offset)를 구한다. 이후 대기는 `로컬시각 + offset` 기준으로 한다.

### 7.2 사전 로그인 (오픈 `preLoginMinutes`분 전)

1. `/fmcs/18`로 이동해 `#user_id`, `#user_password`를 채우고 제출 버튼을 클릭한다 (3.5).
2. 예상하지 못한 화면(비밀번호 변경 안내, 추가 인증 등)이 나오면 터미널에 안내를 띄우고 사람이 처리하기를 기다린다.
3. `check_login.jsp`의 `ISLOGIN === true`로 성공을 확인한다.
4. `keepAliveSeconds`마다 세션을 유지하는 요청을 보낸다. 끊기면 다시 로그인한다. 세션은 25~30분이면 만료된다.
   - `check_login.jsp` 호출만으로 만료 시간이 연장되는지는 미확인이다. 그래서 구현 초기에 실험한다: 35분 동안 check_login만 호출한 뒤 `ISLOGIN`이 유지되는지 본다. 연장되지 않으면 대기 화면 페이지를 다시 불러오는(reload) 방식으로 바꾼다.
   - 오픈 1분 전에 `ISLOGIN`을 한 번 더 확인하고, 필요하면 다시 로그인한다.
5. 첫 번째 대상 페이지(`facilities_type=T`, 첫 희망 날짜, 첫 후보 코트)를 미리 열어 둔다.

### 7.3 오픈 대기

- 서버 기준 09:00:00이 되기 전까지 대기한다. 마지막 몇 초는 짧은 간격으로 확인한다.
- 대기 중 터미널에 남은 시간을 표시한다.
- 09:00:00 이후 `place_month_state_list`로 목표 월이 열렸는지 확인한다. 아직 안 열렸으면 0.5–1초 간격, 최대 60초까지 다시 확인한다(과도한 요청 금지).

### 7.4 계획 수립 (`planner.js`, 오픈 직후 1회 + 건마다 갱신)

1. 희망 날짜별로 12개 코트의 `place_time_state_list`를 **병렬**로 조회한다(날짜당 12요청).
2. 각 요청 항목을 `{date, place, courtNo, time_no[]}` 후보 목록으로 바꾼다. 조건:
   - `start_time` 또는 `time_nm`이 일치하고 `use_yn === "N"`
   - 연속 회차는 같은 코트에서 모두 비어 있어야 함
   - 코트 선호 순서를 따름
3. 이미 확보했거나 다른 항목이 차지한 (날짜, 코트, time_no)는 제외한다.
4. 순수 함수로 작성하고 단위 테스트를 붙인다.

### 7.5 한 건 예약 (`reserver.js`)

1. 대상 URL(`facilities_type=T&base_date=…&place=…`)로 이동한다.
2. 목표 체크박스(`input[name="time"]` 중 value가 `"<time_no>;"`로 시작하는 것)를 클릭해 체크한다. 연속 회차는 위에서부터 순서대로 체크한다. 체크박스가 없거나 비활성이면 → 다른 사람이 먼저 잡은 것이므로 다음 후보 코트로 넘어간다.
3. **캡차 대기 ① (`captcha.js`)** — 시간 선택 화면의 캡차
   - 브라우저 창을 앞으로 가져오고 캡차 입력란을 스크롤해 보이게 한 뒤 `focus()`한다.
   - 터미널에 `[3/8] 2027-01-09 08:00 5번 코트 — 브라우저에서 캡차를 입력하고 Enter` 안내를 띄우고 비프음을 낸다.
   - 사람이 할 일은 **입력란에 글자를 치고 Enter** 하나뿐이다. 프로그램은 `page.exposeFunction` + 입력란의 `keydown(Enter)` 리스너로 제출 신호를 받는다. 백업으로 터미널에서 Enter를 눌러도 되게 한다.
   - 사람이 캡차 새로고침 버튼을 눌러도 동작이 깨지지 않게 한다.
   - `captchaTimeoutSeconds`가 지나면 그 건을 건너뛰고 기록한다.
4. 제출 신호를 받으면 `button.action_application`을 클릭한다.
5. `dialog` 이벤트를 처리한다:
   - "선택하신 신청시간이 없습니다" / 사전검증 오류 메시지 → 기록하고, 이미 예약된 경우면 다음 후보로, 캡차 오류면 캡차를 다시 받는다(최대 `maxRetriesPerItem`회).
   - 로그인 `confirm` → dismiss하고 재로그인한 뒤 이 건을 다시 시도한다.
   - 주의: 사람이 캡차 입력란에서 Enter를 누르면 사이트가 직접 [대관신청]을 처리해 신청서 화면으로 넘어갈 수 있다(조사 중 실제로 그렇게 됨). 그래서 프로그램이 버튼을 누르기 전에 URL이 `action=write`로 바뀌었는지 먼저 확인하고, 바뀌었으면 클릭을 건너뛴다. 버튼을 두 번 누르지 않게 한다.
6. 신청서 작성 페이지(`action=write`)에 들어가면 **즉시** 3.6의 필드를 채운다:
   - `team_nm`, `team_yn`, `users`, `purpose`, (선택) `title`, `tel` ← `settings.application`
   - `mem_nm`, `mobile_tel`은 비어 있을 때만 채운다
   - `agree_use`, `agree_private` 체크
   - 일자, 이용상세내역, 금액을 읽어 요청과 일치하는지 검증한다. 다르면 중단한다.
7. **캡차 대기 ②** — 신청서 화면의 `#captcha`에 포커스를 두고 3단계와 같은 방식으로 기다린다.
   - `dryRun`이면 캡차를 기다리지 않는다. 스크린샷을 찍고 다음 건으로 넘어간다(제출 안 함).
   - 아니면 사람이 캡차 입력란에서 Enter를 누르는 즉시 프로그램이 `button[type="submit"]`을 클릭한다. 사이트는 Enter로 제출하지 않으므로 프로그램이 클릭해야 한다. Enter keydown의 기본 동작은 막지 않아도 된다.
8. `write_proc` 응답을 처리한다 (3.7):
   - 성공: URL에 `action=reg_read`와 `rent_no`가 있다 → `rent_list`로 한 번 더 확인하고 rent_no를 기록한다.
   - 그 밖의 경우: URL, 제목, `article` 텍스트, alert 메시지, 마스킹한 스크린샷을 기록한다.
     - 신청서 화면이 그대로 남아 있고 캡차 오류로 보이면 → 캡차 ②만 다시 받는다.
     - "이미 예약됨" 같은 메시지 → 다음 후보 코트로 넘어간다(처음부터 다시).
     - 처음 보는 응답 → 멈추고 사람의 판단을 기다린다.
   - 캡차를 틀렸을 때의 메시지와 이미 예약된 경우의 메시지는 아직 모른다. 처음 겪을 때 기록해서 이 문서에 추가한다.
9. 결과(성공/실패/사유)를 `logs/result-YYYYMMDD-HHmm.json`에 남기고 화면 스크린샷을 저장한다.

### 7.6 전체 루프

- 우선순위 순서대로 진행한다. 각 건이 끝나면 다음 건 대상 페이지로 **곧바로 이동**해서, 사람이 캡차를 입력할 때까지 시간표 화면 준비를 끝내 둔다.
- 실패한 건은 남은 후보 코트로 재계획해 다시 시도한다.
- 모두 끝나면 요약 표를 출력한다: 요청 / 확보 코트 / 실패 사유. 성공한 건이 있으면 "관리자 승인 후 48시간 안에 입금하지 않으면 자동 취소됩니다"를 함께 출력한다.

### 7.7 시험 예약 없이 검증하는 방법 (관찰 모드)

성공 화면은 3.7에서 확인했다. 오류 응답들은 아직 모르므로 다음 원칙을 지킨다. 시험 예약은 다시 하지 않는다.

1. **성공 판정은 URL과 조회 두 가지로 한다.** 제출 후 URL이 `action=reg_read`이고 `rent_no`가 있는지 본다. 그리고 `rent_list`에 `state_cd !== "40"`인 해당 항목이 있는지 확인한다. 화면 문구가 바뀌어도 동작한다.
   - `use_yn`이 `"Y"`인데 `rent_list`에 없으면 → 다른 사람이 먼저 잡은 것이다. 실패로 처리하고 다음 후보로 넘어간다.
   - 판정이 애매하면(조회 오류 등) 같은 슬롯을 다시 신청하지 않고 "확인 필요"로 표시한 뒤 다음 건으로 넘어간다. 중복 신청을 막기 위해서다.
2. **관찰 모드(`--observe`, 첫 실사용 때 권장):** 실제로 원하는 예약을 그대로 진행하되 다음을 한다.
   - 제출 직후 응답 화면의 URL, 제목, 본문 텍스트, alert, 네트워크 응답(`write_proc`)을 `logs/observe/`에 저장한다. 개인정보 영역은 마스킹한다.
   - 결과를 출력하고 **사람이 Enter를 눌러야 다음 건으로 넘어간다.** 화면을 눈으로 확인할 수 있게 하기 위해서다.
   - 이렇게 모은 응답 화면으로 3.6과 7.5의 8단계(성공·실패 문구 처리)를 보강한다.
3. **처음 보는 화면이나 alert가 나오면 멈춘다.** 브라우저를 그대로 둔 채 터미널에 안내하고, 사람이 직접 마무리하거나 "계속/건너뛰기"를 고를 때까지 기다린다. 프로그램이 모르는 상황에서도 사람이 그 화면에서 손으로 예약을 마칠 수 있으므로 기회를 놓치지 않는다.
4. 첫 실사용 전에 `--dry-run`으로 처음부터 끝까지(로그인 → 대기 → 시간 선택 → 캡차 ① → 신청서 자동 입력, 제출 직전까지) 한 번 돌려서 제출 이전 단계가 모두 동작하는지 확인한다.

## 8. Phase 0 조사 결과 (2026-12-17 완료)

로그인한 상태에서 시간 선택 → 캡차 ① → 대관신청 → 신청서 화면까지 진행했다. 최종 제출은 하지 않았다.

**확인함**
- 로그인 폼 구조, 로그인 화면에 캡차 없음 (3.5)
- 신청서 화면의 모든 필드, 필수값, 동의 체크박스, 제출 버튼, 사이트 JS 검증 순서 (3.6)
- 신청서 화면에 **두 번째 캡차**가 있음
- 신청서 화면에 들어가도 자리가 잡히지 않음 (최종 제출 때 선점이 결정됨)
- 선착순 접수 (사용자 확인)
- 세션은 25~30분이면 자동 로그아웃

- 결제: 관리자 승인 후 48시간 안에 입금하지 않으면 자동 취소된다

- 시험 예약 1건을 접수한 뒤 바로 취소했다(사용자 승인). 제출 성공 화면, `rent_list` 구조, 취소 흐름을 확인했다 (3.7).

**남은 미확인 사항** → 실사용 중 처음 겪을 때 기록한다(관찰 모드, 7.7)
- 캡차를 틀렸을 때의 서버 메시지
- 이미 예약된 슬롯을 제출했을 때의 메시지
- 1인당 월 예약 한도, 같은 날 중복 제한 메시지
- `check_login.jsp` 호출만으로 세션이 연장되는지 (제출 없이 시험할 수 있음 — 마일스톤 3)

## 9. 구현 순서 (마일스톤)

1. 프로젝트 초기화, 설정 로더와 검증, `.gitignore`
2. `site.js` 조회 API와 `planner.js` 매칭 + 단위 테스트 (로그인 없이 실제 데이터로 확인할 수 있음)
3. `auth.js` 로그인과 세션 유지 (`npm run check`)
4. `reserver.js` + `captcha.js`를 `dryRun`으로 작동 (신청서 화면에서 멈춤)
5. 신청서 작성·제출, 그리고 성공 판정(3.7)과 관찰 모드(7.7). 추가 시험 예약은 하지 않는다. `--dry-run`으로 제출 직전까지 검증하고, 첫 실사용은 `--observe`로 실행한다.
6. `scheduler.js` 서버 시각 동기화와 오픈 대기
7. 결과 로그, 요약, 알림음

## 10. 지켜야 할 원칙

- 캡차를 자동으로 풀지 않는다 (OCR, 외부 풀이 서비스, 음성 캡차 인식 모두 금지).
- 서버 부하 배려: 조회 폴링은 최소 0.5초 간격으로 하고, 오픈 확인 폴링은 최대 60초까지만 한다. 예약 루프 밖에서는 반복 조회하지 않는다.
- 사이트 JS의 검증 흐름을 우회하지 않는다 (신청 URL을 직접 만들어 호출하지 않음).
- 계정 정보와 개인정보를 로그에 남기지 않는다. API 응답의 `detail` 필드, 신청서 화면의 회원 이름·생년월일·주소·휴대폰·이메일 영역이 여기에 해당한다. 스크린샷을 저장할 때 그 영역(신청서 하단 "체육시설 사용 신청서" 미리보기)은 가리거나 잘라 낸다.
- 예상하지 못한 화면이나 alert가 나오면 추측해서 진행하지 말고, 멈춘 뒤 스크린샷과 안내를 남기고 사람의 판단을 기다린다.
- 기본값은 `dryRun: true`. 실제 제출은 사용자가 명시적으로 바꿨을 때만 한다.

## 11. 참고: 기존 조회 사이트

`https://dnrep.dothome.co.kr/yangbeol-courts`(사용자 제작)는 같은 `place_time_state_list` 데이터로 12개 코트를 한 화면에 보여 준다. 이 프로그램과 직접 연동할 필요는 없다. 다만 `planner.js`의 회차 매칭 결과를 그 화면과 비교하면 검증에 쓸 수 있다.
