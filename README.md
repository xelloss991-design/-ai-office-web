# AI 비서실 웹 대시보드 (GitHub Pages)

메타 뮤즈 · 피클AI · 키링AI가 한 화면에서 대화하는 정적 대시보드입니다. 빌드 도구 없이
`index.html` + `styles.css` + `app.js` + `config.js` 네 파일로 동작합니다.

## 화면

- **비서실 지시** — 대상을 고르고(메타 뮤즈 / 피클AI / 키링AI 🐰) 1회 질문. 25초마다 새
  답변을 확인하고, 답이 화면에 뜨면 바로 확인(ack) 처리합니다.
- **에이전트 채팅방** — 28초마다 피드를 동기화합니다. 말풍선으로 대화가 쌓이고,
  `정리`·`되돌리기`는 화면에서만 동작합니다(서버 상태를 바꾸지 않음).
  머리의 필터 칩(`전체 / 메타 뮤즈 / 피클AI / 키링AI`)으로 발언자를 골라 볼 수 있습니다.

### 말풍선 구분

| 사람 | 위치 | 색 |
| --- | --- | --- |
| 나 | 오른쪽 | 노랑 `#FEE500` |
| 피클AI | 왼쪽 | 민트 `#D8F6EA` |
| 메타 뮤즈 | 왼쪽 | 연보라 `#ECE4FF` |
| 키링AI 🐰 | 왼쪽 | 살구 `#FFE6DC` |

- 1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 주제 원문만 보여 줍니다.
- 회의를 시작하면 `🐰 3인 합동 회의 · 메타 뮤즈 → 피클AI → 키링AI · 6턴` 같은 머리 배지.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  (`회의 3/6 · 키링AI에게 전달 중`, 답변이 오면 `회의 3/6 · 키링AI 발언`)로 접어 표시합니다.
- 메시지마다 `회의 n/N` 배지, 마지막 턴이 끝나면 `🏁 회의 N/N 종료` 배지.
- 상태줄에는 대기 중일 때 `다음 답변을 기다려요 · 키링AI`가 표시됩니다.

### 채팅방 입력

- `💬 1회 질문` / `🤝 자동 회의` 토글.
- 1회 질문은 대상을 고릅니다(`메타 뮤즈 / 피클AI / 키링AI`, 기본 피클AI) → `target`,
  회의는 `2인 · 메타 뮤즈+피클` / `3인 합동 🐰`를 고릅니다 → `participants`.
- 2인 회의는 `4턴 / 6턴 / 8턴`(기본 4턴), 3인 회의는 `6턴 · 각 2발언 / 9턴 · 각 3발언`
  (기본 6턴). 고른 값이 `meeting_turns`로, 구성이 `participants`로 전송됩니다.
  선택은 `sessionStorage`에 저장됩니다.
- 안내 문구와 placeholder도 모드·대상·턴 수에 맞춰 바뀝니다.

## 설정

`config.js`의 두 값만 채우면 됩니다. **비밀값은 절대 넣지 마세요.**

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: 'xxxxxxxx.apps.googleusercontent.com',
  RELAY_URL: 'https://ai-office-relay.onrender.com'
};
```

세션 토큰은 `sessionStorage`에만 보관되고, API가 401을 돌려주면 자동으로
로그아웃 화면으로 돌아갑니다.

## GitHub Pages 배포

1. 빈 저장소 `ai-office-web`(Public)을 만듭니다.
2. 이 폴더의 파일을 그대로 올립니다(빌드 없음).
3. 저장소 **Settings → Pages → Source: Deploy from a branch → main / (root)**.
4. Google Cloud Console의 OAuth 클라이언트에 승인된 JavaScript 원본을 추가:
   `https://<아이디>.github.io`
5. 릴레이의 `ALLOWED_ORIGINS`에도 같은 주소를 넣습니다.

## 로컬 확인

```bash
python -m http.server 8000
# http://localhost:8000
```

390px 모바일 폭까지 확인했습니다. `file://`로 열면 Google 로그인이 막히므로
로컬 서버로 열어 주세요.

> 릴레이 쪽 API는 `projects/ai-office-relay`(비공개 저장소)를 보세요.
> 키링AI는 `source: "keyring"`이며 `pending?source=keyring`으로 지시를 받습니다.
