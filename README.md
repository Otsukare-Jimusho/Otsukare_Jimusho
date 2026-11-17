<div align="center">

<img src="packs/quest-guild/ui/logo.png" alt="오츠카레 사무소 (Otukare! Jimusho)" width="420">

**한국어** | [English](README.en.md)

### 터미널 속 Claude Code 에이전트들, 이제 픽셀 RPG 파티로 지켜보세요

동료를 고용하고, 과업을 의뢰하고, 그들이 몬스터(=하위 작업)와 싸우는 모습을 구경하세요.<br>
도구를 쓸 때마다 공격하고, 승인이 필요하면 손을 들고, 일을 마치면 환호합니다.

![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-5fa04e?logo=nodedotjs&logoColor=white)
![Claude Code](https://img.shields.io/badge/Claude_Code-CLI-d97757)
![Local only](https://img.shields.io/badge/127.0.0.1-로컬_전용-46574b)
![Pixel art](https://img.shields.io/badge/16--bit-pixel_art-8b5cf6)

<img src="docs/images/demo.gif" alt="에이전트 네 명이 각자 과업을 받아 몬스터와 싸우고, 소환수를 부르고, 승인을 요청하고, 일을 마치는 장면" width="100%">

</div>

---

## 이런 분께 추천해요

- **Claude Code 창을 여러 개 띄워 두고 "지금 누가 뭘 하지?"를 매번 확인하는 분.** 한 화면에서 모두 보입니다.
- **권한 요청을 늦게 발견해 에이전트가 한참 멈춰 있던 적이 있는 분.** `❗` 하나로 바로 알 수 있습니다.
- **기다리는 시간이 지루한 분.** 에이전트가 일하는 동안 파티가 싸우는 모습을 볼 수 있습니다.

오츠카레 사무소는 내 PC에서만 도는 대시보드입니다. 진짜 `claude` CLI를 직접 실행하고, Claude Code **hooks**로 상태를 받아 게임 화면으로 바꿔 보여 줍니다. 터미널 출력을 긁어 읽지 않아서 상태가 정확합니다. 언제든 원래 터미널을 열어 직접 개입할 수도 있습니다.

<p align="center"><img src="docs/images/dashboard.png" alt="대시보드 전체 화면: 위쪽은 길드와 전장, 아래쪽은 파티·의뢰·실시간 로그 패널" width="100%"></p>

## 주요 기능

### 🛡️ 동료 고용 = Claude Code 세션 하나

길드 건물을 누르면 동료를 고용할 수 있습니다. 직업(시스템 프롬프트), 캐릭터(모습), 추가 지시, 작업 폴더를 정하면 그 동료 전용 `claude` 세션이 뜹니다. git worktree를 따로 만들어 줄 수도 있습니다.

직업과 캐릭터는 따로 고릅니다. 기본 직업(리서처·애널리스트·개발자·라이터) 외에 **직접 만들기**로 직업 이름과 지시를 자유롭게 적을 수 있고, **내 직업 목록**에 저장해 다음 고용 때 다시 고를 수 있습니다. 캐릭터는 직업과 상관없이 팩의 아무 모습이나 고를 수 있습니다. 고용한 뒤에도 의뢰 패널의 **✏️ 정보 수정**으로 이름·직업·캐릭터·추가 지시를 바꿀 수 있습니다(모습은 바로, 지시는 다음 출근부터 적용).

<table>
  <tr>
    <td align="center"><img src="packs/quest-guild/portraits/scout.png" width="80"><br><b>리서처</b><br><sub>자료 조사 · 출처 정리</sub></td>
    <td align="center"><img src="packs/quest-guild/portraits/mage.png" width="80"><br><b>애널리스트</b><br><sub>데이터 분석 · 인사이트</sub></td>
    <td align="center"><img src="packs/quest-guild/portraits/tinkerer.png" width="80"><br><b>개발자</b><br><sub>구현 · 실행 · 테스트</sub></td>
    <td align="center"><img src="packs/quest-guild/portraits/guardian.png" width="80"><br><b>라이터</b><br><sub>문서 · 보고서</sub></td>
  </tr>
</table>

퇴근시켰다가 다시 출근시키면 `--resume`으로 이전 대화를 그대로 이어 갑니다.

### ⚔️ 도구 호출이 곧 전투

에이전트가 도구를 쓰는 순간 영웅이 공격하고, 그 도구가 무엇을 하는지에 따라 몬스터가 바뀝니다. 로그에는 "auth.js 파일을 고치고 있어요"처럼 사람이 읽기 쉬운 문장이 남습니다.

<p align="center"><img src="packs/quest-guild/atlases/monsters.png" alt="조사 슬라임, 구현 골렘, 테스트 나방, 문서화 미믹" width="384"></p>

| 몬스터 | 언제 나오나요 |
|---|---|
| 조사 슬라임 | 파일 읽기, 검색, 웹 조사 |
| 구현 골렘 | 코드 수정, 일반 명령 실행 |
| 테스트 나방 | 테스트·빌드·린트 명령 |
| 문서화 미믹 | `.md`·`.txt` 같은 문서 작성 |

영웅도 상황마다 다른 포즈를 취합니다. 생각하거나 기억을 정리할 때는 주문을 외우고, 도구가 실패하면 맞고 휘청이고, 일을 마치면 환호합니다. 퇴근하면 잠이 듭니다.

<p align="center"><img src="packs/quest-guild/atlases/adventurer_poses.png" alt="네 영웅의 시전·피격·환호·수면 포즈" width="384"></p>

### ❗ 확인이 필요하면 바로 알려 줘요

권한 요청, 질문, 계획 승인, 외부 도구(MCP)의 입력 요청이 오면 영웅 머리 위에 말풍선이 뜨고, 상단 `확인 필요` 숫자가 올라갑니다. 요청 내용은 `Bash: git push origin …`처럼 구체적으로 보이고, 브라우저에서 바로 **승인·거절**할 수 있습니다.

<p align="center"><img src="docs/images/permission.png" alt="'Bash: git push origin feat/token-refresh — 실행을 허용할까요?' 확인 카드와 승인·거절 버튼" width="620"></p>

### ❤️ HP = 남은 컨텍스트, 🧚 소환수 = 서브에이전트

영웅 머리 위 HP 바는 **컨텍스트 창이 얼마나 남았는지**를 보여 줍니다. 초록에서 노랑, 빨강으로 변하니, 대화가 꽉 차기 전에 미리 알 수 있습니다.

에이전트가 서브에이전트를 부르면 그 캐릭터의 소환수가 영웅 곁에 나타나 함께 싸우고, 일을 마치면 연기와 함께 사라집니다. 여럿을 부르면 `×2`처럼 숫자가 붙습니다.

<p align="center"><img src="docs/images/battle.png" alt="HP 바가 각자 다른 영웅들, 마법사 곁의 룬 올빼미 소환수, 오른쪽의 몬스터들" width="100%"></p>

<p align="center"><img src="packs/quest-guild/atlases/summons.png" alt="바람여우, 태엽 게, 룬 올빼미, 방패거북" width="384"><br><sub>바람여우(리서처) · 태엽 게(개발자) · 룬 올빼미(애널리스트) · 방패거북(라이터)</sub></p>

### 📜 결과 검토와 보상

실행이 끝나면 결과 탭에 **에이전트의 마지막 요약**과 **이번 과업에서 쓰거나 고친 파일 목록**이 쌓입니다. 파일은 바로 내려받을 수 있습니다. 내용을 확인하고 `의뢰 완료`를 누르면 경험치 +5가 지급됩니다. 실행 종료와 사람의 확인을 구분하기 때문에, 확인하지 않은 결과는 상단 `결과 검토`에 남아 있습니다.

<p align="center"><img src="docs/images/results.png" alt="결과 확인 필요 카드: 과업 제목, 에이전트 요약, 결과 확인 버튼" width="620"></p>

### ⏳ 대기열, 중단, 그리고 진짜 터미널

- **대기열:** 작업 중인 동료에게 의뢰를 더 맡기면 대기열에 쌓였다가 차례로 전달됩니다. 작업을 중단하거나 API 오류로 멈추면 대기열이 자동으로 **일시정지**됩니다. 엉뚱한 다음 과업이 바로 실행되지 않고, 확인한 뒤 `재개`를 누르면 이어서 진행합니다.
- **의뢰 초안 자동 저장:** 쓰던 의뢰는 브라우저에 자동 저장됩니다. 연결이 끊겨도 같은 의뢰가 두 번 접수되지 않습니다.
- **원본 터미널:** `터미널` 버튼으로 원래의 Claude Code 화면을 열어 직접 입력할 수 있습니다(xterm.js).
- **실시간 로그:** 모든 동료의 행동이 한 줄씩 흐릅니다. 선택한 동료만 걸러 볼 수도 있습니다.
- **연출 최소:** 움직임과 효과를 줄일 수 있습니다. OS의 '동작 줄이기' 설정도 따릅니다.
- **모바일:** 폰에서 열면 파티·의뢰·결과·로그 탭으로 나뉜 화면이 됩니다.

### 🎨 에셋 팩으로 테마를 통째로 바꾸기

그림과 연출은 코드가 아니라 **에셋 팩**(`packs/<id>/manifest.json`)이 정합니다. 영웅·몬스터·소환수 스프라이트, UI 프레임, 배경, 그리고 "어떤 hook이 오면 어떤 연출을 할지"까지 JSON으로 정의합니다. 사이버펑크 사무실이든 우주 함대든 원하는 세계관으로 갈아입힐 수 있습니다. 연출에 쓰는 단계는 이펙트, 공격, 투사체, 피격, 몬스터 등장, 포즈 같은 작은 블록을 조합합니다.

→ 팩 구조와 계약: [`packs/README.md`](packs/README.md) · 기본 팩: [`packs/quest-guild/`](packs/quest-guild/)

## 빠른 시작

준비물: **Node.js 20 이상**, PATH에 있는 [`claude` CLI](https://code.claude.com/docs) (로그인 완료)

```bash
git clone https://github.com/Otsukare_Jimusho/Otsukare_Jimusho.git
cd Otsukare_Jimusho
npm install
npm start          # → http://localhost:4777
```

1. 브라우저에서 `http://localhost:4777`을 엽니다.
2. 왼쪽 **길드 건물**을 눌러 동료를 고용합니다. 이름, 직업, 캐릭터, 작업 폴더를 정합니다.
3. 아래 의뢰창에 할 일을 적고 `＋ 과업 의뢰`를 누르면 전투가 시작됩니다.

| 환경 변수 | 설명 |
|---|---|
| `PORT` | 서버 포트 (기본 `4777`) |
| `CLAUDE_BIN` | `claude` 실행 파일 경로 |
| `JIMUSHO_PACK` | 사용할 에셋 팩 id (`data/settings.json`의 `{"pack": "<id>"}`로도 지정) |
| `JIMUSHO_LANG` | 서버 언어 `ko`·`en` (에이전트 직업 지시·상태줄·콘솔). 지정하지 않으면 화면에서 마지막으로 고른 언어, 그다음 시스템 언어를 씁니다 |

> 처음 쓰는 폴더에서는 Claude Code가 "폴더 신뢰" 확인을 띄울 수 있습니다. 10초 안에 시작 신호가 오지 않으면 `❗`로 표시되니, `터미널`을 열어 처리하세요.

## 작동 방식

```
브라우저 (public/)  ── WebSocket ──  server/index.js  ── node-pty ──  claude (동료 1명 = PTY 1개)
  게임 화면 + xterm.js                  ▲      ▲                          │
                                       │      └─ POST /hook ── hooks/emit.js ◀──┤ Claude Code hooks
                                       └──── POST /status ── hooks/statusline.js ◀┘ 상태줄 (컨텍스트 %)
```

- **실행:** 동료마다 진짜 `claude`를 PTY로 띄웁니다. 의뢰는 stdin에 붙여 넣는 방식으로 전달하고, 사람은 같은 PTY에 연결된 터미널 창으로 언제든 끼어들 수 있습니다.
- **상태:** 실행할 때 `--settings`로 hook을 넣어, 이벤트가 생길 때마다 서버로 보내게 합니다. 화면 출력은 파싱하지 않습니다.
  - 상태를 바꾸는 hook 20개: 권한 요청, 외부 도구 입력, 기억 정리, 서브에이전트, 할 일 등. 목록은 `server/hook-events.js`에 있습니다.
  - 연출 신호로만 쓰는 hook 8개
  - hook이 오지 않는 순간(터미널에서 직접 승인·거절·Esc)은 키 입력으로 추정합니다.
- **HP:** 같은 설정으로 상태줄 스크립트(`hooks/statusline.js`)를 지정합니다. 이 스크립트가 컨텍스트 사용률(`context_window.used_percentage`)을 서버로 보냅니다.
- **연출:** 서버는 모든 이벤트를 `{ type: 'cue', event, variant }`로 방송합니다. 화면(`public/pack-engine.js`)은 활성 에셋 팩의 `events`에 적힌 단계를 재생합니다.
- **저장:** 동료 설정, 세션 ID, 대기열은 `data/agents.json`에, 최근 결과 30건은 `data/tasks.json`에 저장됩니다.

## 알아 두세요

- **로컬 전용입니다.** 서버는 `127.0.0.1`에만 열리고, WebSocket Origin과 hook 토큰을 검사합니다. 그래도 동료들은 **실제 권한을 가진 Claude Code**이니 믿을 수 있는 환경에서만 쓰세요.
- **진행률(%)은 보여 주지 않습니다.** 남은 작업량은 에이전트도 알 수 없기 때문입니다. 대신 도구 호출 수와 경과 시간을 보여 줍니다.
- **승인·거절 버튼은 터미널 키(Enter·Esc)를 대신 누르는 방식입니다.** Claude Code UI가 바뀌면 동작이 달라질 수 있습니다.
- **결과 요약은 에이전트의 마지막 메시지입니다.** 작업이 성공했다는 보장은 아닙니다. 명령(Bash)으로 만든 파일은 자동으로 모으지 않고, 파일 링크는 실행 당시 사본이 아니라 지금 작업 폴더의 파일을 가리킵니다.
- **앱이 띄운 동료의 터미널 상태줄은 이 앱의 것으로 바뀝니다.** 직접 실행하는 Claude Code에는 영향이 없습니다.
- **서버를 끄면 동료들의 세션도 함께 종료됩니다.** 다시 출근시키면 대화는 이어집니다.
- **의뢰 초안은 이 브라우저에만 저장됩니다.** 브라우저 데이터를 지우거나 접속 주소가 바뀌면 복원되지 않습니다.

## 개발

```bash
npm test
```

테스트는 진짜 Claude Code 대신 가짜 프로세스와 가짜 hook을 쓰고, 사용자 데이터를 건드리지 않습니다. 의뢰 접수와 중복 방지, 재연결·재시작 보존, 권한·입력 요청, 중단과 대기열 일시정지, 소환수, 컨텍스트 HP, 결과·보상·파일 다운로드, 에셋 팩 검증, 다국어 사전(언어별 키·치환자 일치, 코드가 쓰는 키)을 확인합니다. 로컬 포트와 PTY를 열 수 있는 환경이 필요합니다. 화면 확인용으로 `JIMUSHO_HOOK_TOKEN`을 지정하면 hook 토큰을 고정할 수 있습니다(테스트 전용).

<details>
<summary><b>화면 구성 메모</b> (배경·배치·스프라이트 규칙)</summary>

- **배경:** 배경(기본 팩 `ui/field-bg.png`, 영어 화면은 `ui/field-bg.en.png`, 1774×887)은 원본 비율을 지킨 채 페이지 뒤에 깝니다.
  - 화면이 배경보다 가로로 길면 가운데에 두고 양옆을 검은 레터박스로 채웁니다.
  - 세로로 길면 최대 1.2배(`public/app.js`의 `MAX_ZOOM`)까지 키우고, 넘치는 전장 오른쪽 끝을 잘라 아래 레터박스를 줄입니다.
  - 폭 900px 이하에서는 전장 칸을 배경 비율 상자로 만들어 배경 전체를 그 안에 넣습니다.
- **배치:** 유닛은 상단 바와 하단 패널 사이 풀밭에 3·2·3 포메이션으로 섭니다(`layoutScene`/`slotsFor`).
  - 8명을 넘으면 같은 패턴을 반복합니다.
  - 채워진 줄이 늘수록 조금씩 작아지고, 최대 30%까지만 줄어듭니다.
  - 배경을 바꾸면 팩 `scene.size`, `scene.grassTop`(풀밭 시작 높이), `scene.houseRight`(길드 건물 오른쪽 끝)를 맞추면 됩니다.
- **스프라이트:** 96×96 프레임이고, 발밑 기준점은 (48, 84)입니다. `image-rendering: pixelated`로 선명하게 그립니다.
  - 직업과 캐릭터는 독립입니다. 에이전트는 `job`(기본 직업 `{ preset }` 또는 사용자 직업 `{ name, prompt }`)과 `hero`(팩 `heroes`의 캐릭터 id)를 따로 저장합니다.
  - 기본 직업 목록과 직업 처리는 `server/jobs.js`에 있습니다. 저장한 직업은 `data/jobs.json`에 남습니다.
  - 기본 직업을 고르면 팩에서 그 직업 id를 `aliases`로 가진 캐릭터를 추천합니다(리서처=정찰자, 개발자=기술자, 애널리스트=마법사, 라이터=수호자).
- **도구 → 연출:** 도구 호출을 공격 종류·몬스터·로그 문장으로 바꾸는 규칙은 `server/describe.js`에 있습니다.
- **UI 프레임:** 패널·상단 바·버튼은 팩 `ui` 섹션의 이미지를 9-slice `border-image`로 그립니다. 서버가 `/pack/skin.css`의 `--skin-*` CSS 변수로 넣어 줍니다.
  - 원본 프레임은 `packs/quest-guild/ui/originals/`에 있습니다.
  - 이미지 생성 프롬프트는 `packs/quest-guild/PROMPTS.md`에 있습니다.

</details>

## 라이선스

이 저장소는 과거 커밋을 포함한 모든 버전에 아래 라이선스를 적용합니다.

| 대상 | 라이선스 |
|---|---|
| 소스 코드와 문서, 팩의 JSON·문서 파일 | [MIT](LICENSE) |
| 기본 에셋 팩 `packs/quest-guild`의 이미지(PNG), 그리고 그 그림이 담긴 `docs/images`의 스크린샷과 데모 GIF | [CC BY 4.0](packs/quest-guild/LICENSE) |

에셋 팩 그림은 출처만 표시하면 상업적 용도를 포함해 자유롭게 쓰고 고치고 재배포할 수 있습니다. 표기 예: `Quest Guild Asset Pack by Otsukare_Jimusho (Otsukare Jimusho), CC BY 4.0`

<div align="center">
<sub>오늘도 수고 많으셨습니다 — お疲れ様です! 🍵</sub>
</div>
