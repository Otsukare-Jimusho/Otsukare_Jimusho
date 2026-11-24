# 에셋 팩 만들기 (계약 v1)

**한국어** | [English](README.en.md)

에셋 팩 하나로 오츠카레 사무소의 게임 화면과 UI 스킨을 통째로 바꿀 수 있습니다. 팩을 바꿔도 코드는 고치지 않습니다. 같은 이벤트가 오면 각 팩이 `manifest.json`에 정해 둔 연출이 재생됩니다.

```
packs/
  quest-guild/          기본 팩 (저장소에 포함)
    manifest.json
    sprites/ portraits/ ui/ ...
  <내 팩 id>/            스토어 등에서 받은 팩 (.gitignore 대상)
```

- **팩 id**: 폴더 이름과 같아야 합니다. 소문자, 숫자, `-`만 쓰고 64자 이하입니다.
- **팩 선택**: `data/settings.json`에 `{ "pack": "<id>" }`를 적거나 `JIMUSHO_PACK=<id>`로 실행한 뒤 서버를 재시작합니다.
- **검증**: 서버가 시작할 때 팩을 검사합니다.
  - 치명적 오류(파싱 실패, 계약 버전 불일치, id 불일치, 필수 섹션 비어 있음)가 있으면 경고를 출력하고 기본 팩으로 돌아갑니다.
  - 파일이 없거나 이름이 잘못된 항목은 그 항목만 빼고 계속 씁니다. 경고는 서버 콘솔에 `[pack:<id>]`로 나옵니다.
- **경로**: 모든 파일 경로는 팩 폴더 기준 상대 경로이고 `/`로 구분합니다. 팩 폴더 밖(`..`)이나 절대 경로는 거부합니다.

## manifest.json 구조

| 키 | 필수 | 설명 |
|---|---|---|
| `id`, `name`, `version`, `author` | id 필수 | `id`는 폴더 이름과 같아야 합니다 |
| `contract` | 필수 | `1` |
| `sampling` | | `nearest`(기본, 픽셀 아트)나 `smooth` |
| `sprites` | 필수 | 스프라이트 키 → 파일 |
| `heroes` | 필수 | 캐릭터 id → 이름과 스프라이트 키 |
| `monsters` | 필수 | 몬스터 키 → 스프라이트 키와 이름 |
| `states` | | 에이전트 상태별 지속 표현 |
| `events` | | cue → 연출 단계 |
| `scene` | | 배경과 배치 기준 |
| `ui` | | 버튼, 패널, 상단 바, 지도, 방 카드·방 이름, 로고 스킨 |

전체 예시는 [`quest-guild/manifest.json`](quest-guild/manifest.json)을 보세요.

> **다국어:** 화면에 보이는 값(`name`, 몬스터 `name`, 로고 `alt`, 배지·이펙트의 `text`)은 문자열이나 언어별 객체로 쓸 수 있습니다. 예: `"name": { "ko": "조사 슬라임", "en": "Investigation Slime" }`. 화면은 현재 언어 → `en` → `ko` 순서로 고르고, 문자열이면 언어와 상관없이 그대로 씁니다.

### sprites

```json
"fx.slash": { "src": "sprites/effects/slash.png", "size": [96, 96], "origin": [48, 48] },
"fx.spark": { "src": "sprites/effects/spark_sheet.png", "frames": 6, "fps": 12, "loop": false }
```

- 키 이름은 자유입니다(`hero.*`, `fx.*` 같은 접두사는 관례일 뿐이에요).
- 기본 프레임은 96×96이고, 화면이 장면 크기에 맞춰 정수에 가까운 배율로 그립니다.
  - 영웅과 몬스터는 발밑 기준점 (48, 84)에 맞춰 그립니다.
  - 이펙트는 중앙 (48, 48)에 맞춰 그립니다.
- `frames`가 2 이상이면 가로로 이어 붙인 스프라이트 시트로 보고 `fps` 속도로 넘깁니다.
  - `loop: true`면 반복하고, 아니면 한 번 재생 후 마지막 프레임에서 멈춥니다.
  - 초상화와 로고는 한 장짜리 이미지여야 합니다.

### heroes (캐릭터)

캐릭터 id는 자유입니다. 사용자는 직업과 상관없이 팩의 캐릭터 중 아무거나 고를 수 있고, 캐릭터 수에도 제한이 없습니다.

```json
"scout": { "name": { "ko": "정찰자", "en": "Scout" }, "aliases": ["researcher"], "idle": "hero.scout.idle", "attack": "hero.scout.attack", "portrait": "portrait.scout", "strikeFx": "fx.slash" }
```

- `name`(선택): 캐릭터 선택 화면에 보일 이름. 없으면 id를 씁니다.
- `aliases`(선택): 이 캐릭터를 가리키는 다른 id 목록(문자열 배열). 기본 직업 id(`researcher`, `analyst`, `developer`, `writer`)를 넣으면 그 직업을 고를 때 이 캐릭터를 추천하고, 예전 계약(직업 id = 캐릭터 키)으로 저장된 에이전트도 이 캐릭터로 그립니다. 기본 팩: 정찰자=`researcher`, 마법사=`analyst`, 기술자=`developer`, 수호자=`writer`.

- `idle`, `attack`: 대기 포즈와 공격 포즈
- `portrait`: 파티 카드, 고용 창, 터미널 제목에 쓰는 머리와 어깨 초상화(96×96)
- `strikeFx`: 이벤트 단계에서 `"$hero.strikeFx"`로 참조하는 캐릭터별 타격 이펙트
- 추가 포즈(선택): `cast`(시전·생각), `hurt`(피격), `cheer`(환호), `sleep`(수면). `states`의 `pose`나 이벤트의 `pose` 단계에서 씁니다. 그림이 없는 포즈는 대기 포즈로 그립니다.
- `summon`(선택): 소환수 스프라이트. 서브에이전트(`SubagentStart`~`SubagentStop`)가 하나라도 일하는 동안 영웅 뒤쪽에 작게 서 있고, 둘 이상이면 `×N`을 붙입니다. 나타날 때·사라질 때 애니메이션은 엔진이 맡습니다. 없으면 표시하지 않습니다. 이벤트 단계에서는 `"$hero.summon"`으로 참조합니다.

팩에 없는 캐릭터(키와 별칭 모두 없음)는 `heroes`의 첫 항목으로 그립니다.

### monsters (계약 키: 하위 작업 종류)

| 키 | 언제 나오나 |
|---|---|
| `investigation` | 읽기, 검색, 웹 조사 |
| `implementation` | 코드 수정, 일반 명령 |
| `testing` | 테스트, 빌드, 린트 명령 |
| `documentation` | 문서(.md, .txt 등) 작성 |

```json
"investigation": { "sprite": "monster.investigation", "name": "조사 슬라임" }
```

`name`은 몬스터 이름표와 툴팁에 쓰입니다. 언어별 객체(`{ "ko": …, "en": … }`)로 줄 수 있습니다. 팩에 없는 키는 `monsters`의 첫 항목으로 그립니다.

### states (지속 표현)

새로고침해도 그대로 복원되는 표현입니다. 상태 키는 `offline`, `booting`, `idle`, `working`, `waiting`입니다.

```json
"waiting": { "pose": "idle", "motion": "bobFast",
  "badge": { "permission": { "text": "❗" }, "question": { "sprite": "badge.question" }, "default": { "text": "❗" } } }
```

- `pose`
  - `idle`, `attack`, `cast`, `hurt`, `cheer`, `sleep`: 해당 포즈 고정 (영웅에게 그 그림이 없으면 대기 포즈)
  - `attackLoop`: 대기와 공격 포즈를 번갈아 보여줌
- `motion`: `none`, `bob`, `bobFast`, `blink`, `dim`(흑백)
- `badge`: 영웅 머리 위 배지입니다.
  - 형식은 `{ "sprite": 키 }`나 `{ "text": "❗" }`이고, `style`로 `bubble`(말풍선, 기본)이나 `plain`(글자만)을 고릅니다.
- `byAction`: 같은 상태 안에서 지금 하는 행동 종류별로 `pose`·`motion`·`badge`를 덮어씁니다.
  - 키: `think`(생각), `read`, `search`, `write`, `run`, `delegate`(소환수에게 맡김), `ask`, `other`, `fail`(실패 직후), `skip`(질문 건너뜀), `compact`(기억 정리 중)
  - 예: 작업 중이라도 생각·정리할 때는 공격 대신 시전 포즈

```json
"working": { "pose": "attackLoop", "byAction": { "think": { "pose": "cast" }, "compact": { "pose": "cast" } } }
```
  - `waiting`에서는 대기 종류(`permission`, `question`, `plan`, `elicitation`)별로 따로 줄 수 있고, 없으면 `default`를 씁니다.

### events (일회성 연출)

서버는 모든 hook과 앱 이벤트를 `cue`로 보냅니다. 팩은 cue 이름별로 재생할 단계 목록을 적습니다.

```json
"events": {
  "UserPromptSubmit": [ { "do": "monster", "op": "spawn", "motion": "pop" } ],
  "PreToolUse": {
    "default": [ { "do": "strike" }, { "do": "fx", "sprite": "$hero.strikeFx", "at": "monster", "delay": 620 } ],
    "think": []
  }
}
```

- 값이 배열이면 모든 variant에 씁니다.
- 값이 객체면 `variant` 키를 먼저 찾고, 없으면 `default`를 씁니다. 둘 다 없으면 아무것도 하지 않습니다.
- `연출 최소` 옵션이 켜져 있으면 재생하지 않습니다.

#### cue 목록

상태를 바꾸는 hook

| cue | variant | 의미 |
|---|---|---|
| `SessionStart` | `startup`, `resume`, `clear`, `compact`, `fork` | 에이전트 세션 준비 완료 |
| `UserPromptSubmit` | | 과업 시작. 몬스터 등장 |
| `PreToolUse` | `read`, `search`, `write`, `run`, `delegate`, `ask`, `think`, `other` | 도구 사용 직전(공격) |
| `PostToolUse` | | 도구 성공 |
| `PostToolUseFailure` | `fail`, `interrupt`, `skip` | 도구 실패, Esc 중단, 질문 건너뛰기·계획 반려(`skip`) |
| `PermissionRequest` | `permission` | 권한 대화상자 표시 → 확인 대기 |
| `PermissionDenied` | `denied` | auto 모드가 도구 사용을 자동 거절 |
| `Elicitation` | `form`, `url` 등(`mode`) | 외부 도구(MCP)가 입력 요청 → 확인 대기 |
| `ElicitationResult` | `accept`, `decline`, `cancel` | 외부 도구 입력 완료 |
| `Notification` | `permission`, `elicitation`, `idle`, `other` | 알림 |
| `PreCompact`, `PostCompact` | `manual`, `auto` | 대화 기억 정리 시작·끝 |
| `SubagentStart` | 소환수 종류(`agent_type`) | 소환수(서브에이전트) 소환 |
| `TaskCreated`, `TaskCompleted` | | 할 일 추가·완료 (과업 카드 진행률) |
| `CwdChanged` | | 작업 위치 이동 |
| `Stop` | `review`, `noTask` | 실행 종료. 과업이 있었으면 `review`(처치) |
| `StopFailure` | | API 오류로 실행 실패 |
| `SubagentStop` | 소환수 종류(`agent_type`) | 소환수(서브에이전트) 임무 완료 |
| `SessionEnd` | `clear`, `resume`, `logout`, `prompt_input_exit`, `other` | 세션 종료 |

받기만 하는 hook(상태는 바꾸지 않음)

| cue | variant |
|---|---|
| `PostToolBatch`, `WorktreeRemove`, `UserPromptExpansion`, `MessageDisplay`, `InstructionsLoaded`, `ConfigChange`, `TeammateIdle`, `Setup` | 없음 |

앱 이벤트

| cue | variant | 의미 |
|---|---|---|
| `app.summon` | | 출근(프로세스 시작) |
| `app.offline` | `dismissed`, `crashed` | 퇴근 또는 비정상 종료 |
| `app.confirm` | | 결과 확인 보상 |
| `app.interrupt` | | hook 없이 멈춘 과업 정리(Esc·중단 버튼·거절). hook으로 오면 `PostToolUseFailure` `interrupt` |

#### 단계(primitive)

모든 단계에 공통으로 `delay`(ms)와 `when`을 줄 수 있습니다. `when`은 `ctx`의 이름이고, `!`를 붙이면 반대 조건입니다(예: `"monsterChanged"`, `"!monsterChanged"`).

| `do` | 파라미터 | 설명 |
|---|---|---|
| `fx` | `sprite` 또는 `text`, `at`: `hero`/`monster`(기본)/`summon`(소환수가 없으면 영웅 자리), `motion`: `pop`/`smoke`/`rise`/`none`, `offsetY`(px, 위로는 음수) | 대상 위치에 이펙트 1회 |
| `strike` | `duration`(기본 550) | 영웅이 공격 포즈로 앞으로 내딛기 |
| `projectile` | `sprite` 또는 `text`, `from`/`to`: `hero`/`monster`, `duration`(기본 650) | 투사체 날리기 |
| `react` | `target`: `monster`(기본)/`hero`/`summon`, `motion`: `shake` | 피격 흔들림 |
| `monster` | `op`: `spawn`/`swap`/`despawn`, `motion`: `pop`/`smoke` | 몬스터 등장, 교체, 퇴장 연출 |
| `pose` | `pose`: `idle`/`attack`/`cast`/`hurt`/`cheer`/`sleep`, `duration`(기본 700) | 영웅이 잠깐 그 포즈를 취한 뒤 상태 포즈로 돌아감. 그림이 없으면 건너뜀 |

값 자리에 쓸 수 있는 치환자

- `$icon`: 현재 행동 아이콘(이모지). `PreToolUse`에서 도구별로 바뀝니다.
- `$hero.strikeFx`: 영웅의 `strikeFx`
- `$hero.summon`: 영웅의 `summon`
- `$monster.sprite`: 현재 몬스터 스프라이트

cue와 함께 오는 `ctx`

- `tool`: 도구 이름
- `icon`: 행동 아이콘
- `monster`: 몬스터 키
- `monsterChanged`: 이번 도구에서 몬스터가 바뀌었는지

스프라이트가 없으면 `text`로 대신하고, 둘 다 없으면 그 단계를 건너뜁니다. 모르는 `do`는 무시합니다.

### scene

```json
"scene": { "background": "ui/field-bg.png", "size": [1774, 887], "grassTop": 42, "houseRight": 26 }
```

- `background`: 페이지 전체에 깔리는 배경입니다.
- `size`: 배경 비율입니다.
- `grassTop`: 유닛이 설 수 있는 풀밭이 시작되는 높이(이미지 기준 %)입니다.
- `houseRight`: 길드 건물(클릭하면 고용) 오른쪽 끝(이미지 기준 %)입니다.
- `questBoard`(선택): 배경 속 게시판 자리에 덮어 그릴 퀘스트 게시판 그림 `{ "src": "ui/quest-board.png", "rect": [x, y, 폭, 높이] }`입니다. `rect`는 이미지 기준 %이고, 그림은 이 칸에 비율을 지켜 맞춰집니다. 그 자리를 누르면 퀘스트 목록이 열립니다. 없으면 길드 옆에 📜 상자를 띄웁니다.
- `byLang`(선택): 언어별로 다른 배경을 씁니다. 간판 글자처럼 그림에 언어가 들어 있을 때 씁니다. 적지 않은 값은 기본 값을 그대로 씁니다.

```json
"byLang": { "en": { "background": "ui/field-bg.en.png", "size": [1690, 931], "grassTop": 43, "houseRight": 28 } }
```

### ui (스킨)

9-slice 이미지는 CSS `border-image`로 그립니다. `slice`는 `border-image-slice` 값, `width`는 `border-image-width` 값입니다.

```json
"panel":  { "src": "ui/panel-frame.png", "slice": "80 fill", "width": "20px" },
"topbar": { "src": "ui/topbar-frame.png", "slice": "40 60 50 440 fill", "width": "20px 30px 25px 220px" },
"buttons": { "default": { "src": "ui/buttons/default.png", "slice": "24 22 fill", "width": "9px 8px" }, "...": {} },
"map":    { "src": "ui/unfolded-map-bg.png" },
"room": {
  "frame": { "src": "ui/panel-frame.png", "slice": "80 fill", "width": "14px" },
  "names": { "ko": { "map": "길드 지도" }, "en": { "map": "Guild Map" } }
},
"logo": { "src": "ui/logo.png", "alt": "오츠카레 사무소" }
```

- `map`(선택): 지도 팝업 배경 이미지입니다. 팝업 크기에 맞춰 늘려 그리므로 3:2 근처 비율을 권장합니다(기본 팩 1536×1024).
- `room`(선택): 지도 화면의 방과 그 이름을 팩 분위기에 맞춥니다. 없으면 기본 모습(나무 간판 카드, "🗺 지도", "로비")을 그대로 씁니다.
  - `frame`(선택): 방 카드 테두리. `panel`과 같은 9-slice 모양입니다. 있으면 나무 간판 대신 이 테두리로 그립니다(CSS 변수 `--skin-room`·`--skin-room-slice`·`--skin-room-width`).
  - `names`(선택): 언어별 이름 `{ "<언어>": { "map"?, "lobby"? } }`. 값은 20자 이하 한 줄 글자(`<>{}` 불가)이고, 키는 `map`·`lobby`만 씁니다. 그 언어 값이 없으면 앱 기본 이름을 씁니다.
    - `map`: 지도 버튼·지도 제목(앞의 🗺 아이콘은 앱이 붙입니다)과 지도 버튼 설명("<이름> 보기").
    - `lobby`: 로비의 기본 이름(지도 카드·방 선택 칸 등 이름이 보이는 자리). 사용자가 방 설정에서 로비 이름을 바꾸면 그 이름이 우선합니다.
      주의: 문장 속의 "로비"(예: 방 삭제 확인창 "로비로 가고")는 바뀌지 않으니, "로비"와 뜻이 같은 이름(예: "대기실", "광장")을 고르세요.
    - 조사("방을", "지도에") 문제 때문에 문장 속의 "방"·"지도"는 바꾸지 않습니다.

버튼 슬롯

| 슬롯 | 쓰이는 곳 |
|---|---|
| `default` | 일반 버튼 |
| `hover` | 일반 버튼 위에 마우스를 올렸을 때 |
| `primary` | 주요 버튼, 선택된 탭 |
| `warn` | 주의 버튼 |
| `danger` | 위험 버튼 |
| `chip` | 소형 버튼 |
| `chipOn` | 소형 버튼(선택됨) |
| `chipDanger` | 소형 위험 버튼 |
| `chipWarn` | 소형 주의 버튼 |

없는 슬롯은 `default`로 대체합니다(소형 슬롯은 `chip`으로 대체). 테두리 두께 같은 레이아웃 값은 앱 CSS가 정하고, 팩은 이미지와 슬라이스 수치만 정합니다.

## 새 팩 만드는 순서

1. `packs/quest-guild`를 `packs/<id>`로 복사하고 `manifest.json`의 `id`를 폴더 이름으로 바꿉니다.
2. 그림을 교체하고 `sprites`의 `src`를 맞춥니다.
3. `events`에 원하는 연출을 넣습니다. 예를 들어 `PreCompact`에 `{ "do": "fx", "text": "💤", "at": "hero", "motion": "rise" }`를 넣을 수 있어요.
4. `data/settings.json`에 `{ "pack": "<id>" }`를 적고 서버를 재시작합니다. 콘솔에 `[pack:<id>]` 경고가 없는지 확인합니다.

> **라이선스:** 기본 팩의 그림은 [CC BY 4.0](quest-guild/LICENSE)입니다. 기본 팩 그림을 그대로 쓰거나 고쳐 쓴 팩도 상업적 용도를 포함해 자유롭게 배포할 수 있고, 팩 라이선스도 직접 정할 수 있습니다. 다만 기본 팩 그림의 출처 표기(고쳤다면 변경 사실 포함)는 남겨야 합니다. `manifest.json` 구조는 MIT라서 그대로 참고해도 됩니다.
