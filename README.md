# 오츠카레 사무소 (프로토타입)

Claude Code 에이전트를 **PTY로 직접 실행**하고, 작업 내역을 게임 화면처럼 지켜보는 로컬 대시보드입니다.

## 실행

```bash
npm install
npm start          # http://localhost:4777  (PORT 환경변수로 변경 가능)
```

`claude` CLI가 PATH에 있어야 합니다. 다른 경로를 쓰려면 `CLAUDE_BIN=/path/to/claude npm start`처럼 지정하세요.

## 구조

```
브라우저 (public/)  ── WebSocket ──  server/index.js  ── node-pty ──  claude (에이전트 1명 = PTY 1개)
  게임 화면 + xterm.js                    ▲                               │
                                         └── POST /hook ── hooks/emit.js ◀┘ (Claude Code hooks)
```

- **PTY**는 입출력 통로로만 사용합니다. 지시는 bracketed paste로 stdin에 쓰고, 사람은 xterm.js 터미널 창으로 직접 개입할 수 있습니다.
- **상태 파악은 hooks로 합니다.** 화면 출력을 파싱하지 않습니다. 실행할 때 `--settings`로 hook을 주입하고, 이벤트를 서버로 보냅니다. 등록 목록은 `server/hook-events.js`에 있습니다. 권한 요청·외부 도구 입력·기억 정리·소환수·할 일 등 20개는 상태를 바꾸고, `ConfigChange`, `InstructionsLoaded` 등 8개는 받기만 하고 연출 신호(cue)로만 내보냅니다. hook이 오지 않는 순간(터미널에서 직접 승인·거절·Esc)은 대시보드 터미널의 키 입력(Enter·Esc)으로 추정하고, 입력창이 한동안 비었다는 알림(`idle_prompt`)이 오면 멈춘 과업을 정리합니다. `WorktreeCreate`는 git worktree 생성을 대체하고 `FileChanged`는 감시할 파일 이름이 필요해서 등록하지 않습니다.
- **영웅 HP = 남은 컨텍스트.** 같은 `--settings`로 상태줄(`statusLine`)도 `hooks/statusline.js`로 지정합니다. 이 스크립트는 Claude Code가 넘겨 준 `context_window.used_percentage`를 `POST /status`로 보내고, 터미널 상태줄에는 `[모델] 컨텍스트 N% 사용`을 출력합니다. 영웅 머리 위 HP 바는 `100 − 사용률`만큼 차 있고, 첫 응답 전·기억 정리 직후처럼 값을 모를 때는 흐리게 가득 찬 채로 둡니다. 그래서 앱이 띄운 에이전트에서는 사용자 개인 상태줄 설정 대신 이 상태줄이 보입니다.
- **그림과 연출은 에셋 팩이 정합니다.** 서버는 모든 hook과 앱 이벤트(`app.summon`, `app.offline`, `app.confirm`)를 `{ type: 'cue', event, variant, ctx }`로 보냅니다. 화면(`public/pack-engine.js`)은 활성 팩 `manifest.json`의 `events`에 적힌 단계를 재생합니다. 팩 구조와 계약은 [`packs/README.md`](packs/README.md)를 보세요. 기본 팩은 `packs/quest-guild/`입니다. 다른 팩을 쓰려면 `packs/<id>/`에 넣고 `data/settings.json`에 `{"pack": "<id>"}`를 적거나 `JIMUSHO_PACK=<id>`로 실행합니다. 깨진 팩은 경고를 출력한 뒤 기본 팩으로 돌아갑니다.
- `server/describe.js`는 도구 호출을 게임 연출(공격 종류, 로그 문장)로 바꾸는 매핑 계층입니다.
- 기본 팩 배경 `packs/quest-guild/ui/field-bg.png`(1774×887)를 **페이지 전체 배경**으로 깝니다. 크기는 cover 방식(왼쪽·아래 기준)이고, 상단 바·과업 바·하단 패널은 그 위에 반투명 HUD로 올라갑니다. 유닛은 상단 바와 하단 패널 사이로 보이는 풀밭 영역을 계산해 자동으로 배치합니다(`public/app.js`의 `layoutScene`/`slotsFor`). 배경을 바꾸면 팩 manifest의 `scene.size`, `scene.grassTop`(풀밭 시작 높이), `scene.houseRight`(길드 건물 오른쪽 끝)를 맞추면 됩니다. 좁은 화면에서는 전장이 보이도록 건물 쪽을 일부 잘라냅니다.
- 에이전트 캐릭터는 기본 팩 `packs/quest-guild/`의 모험가 스프라이트(96×96, 발밑 기준점 48,84)를 씁니다. 직업 매핑은 리서처=정찰자(scout), 개발자=기술자(tinkerer), 애널리스트=마법사(mage), 라이터=수호자(guardian)입니다. 팩 manifest의 `heroes.<직업 id>`에서 바꿀 수 있고, 직업 목록은 `server/classes.js`에 있습니다.
  - 기본 연출에서는 대기 중 숨쉬기, 작업 중 대기↔공격 포즈 반복, 도구 사용 순간 공격·타격 효과, 실행 종료 시 처치·완료 효과를 모든 에이전트에 표시합니다. `연출 최소`를 켜면 움직임과 효과를 줄입니다. 설정은 브라우저에 저장되며 OS의 동작 줄이기 설정도 반영합니다.
  - 몬스터는 지금 처리 중인 하위 작업을 나타냅니다. 종류는 `server/describe.js`가 계약 키(`investigation`, `implementation`, `testing`, `documentation`)로 정하고, 그림과 이름은 팩의 `monsters.<키>`가 정합니다. 읽기·검색·웹 조사 = 조사 슬라임, 코드 수정·일반 명령 = 구현 골렘, 테스트·빌드·린트 명령 = 테스트 나방, 문서(.md/.txt 등) 작성 = 문서화 미믹. 생각·위임처럼 해당 없는 행동은 직전 몬스터를 유지하고, 과업 직후에는 직업별 기본 몬스터를 보여줍니다.
  - `image-rendering: pixelated`로 그리며 이전 크기에서 30% 줄여 표시합니다(`spriteScale = 0.7`). 기본은 1.575배(좁은 화면 0.875배, 아주 넓은 화면 2.275배)입니다. 위에서부터 3·2·3 포메이션으로 배치하며(8명 초과 시 패턴 반복), 빈 자리를 포함한 8개 좌표를 고정합니다. 둘째 줄은 화면 중앙에 가까운 자리에 4번째 에이전트를 먼저 배치하고, 인원이 적어도 재정렬하지 않습니다. 공간에 맞춘 배율에서 실제로 채워진 줄이 늘 때마다 15%씩 추가 축소하되, 전체 축소는 기본 크기 대비 최대 30%로 제한합니다. 같은 줄에 인원이 추가될 때는 크기가 바뀌지 않습니다. 몬스터와 전투 효과도 같은 배율로 맞춥니다.
- 과업 바·에이전트 파티·과업 의뢰·실시간 로그 패널은 기본 컴포넌트 프레임(`packs/quest-guild/ui/panel-frame.png`, 팩 `ui.panel`)을 9-slice `border-image`로 씁니다(`.frame` 클래스). 원본(1536×1024)에서 프레임만 잘라 코너 80px + 가운데 40px로 압축한 200×200 이미지이며, 화면에서는 테두리 20px로 그립니다.
- 상단 바는 상단 프레임(`packs/quest-guild/ui/topbar-frame.png`, 팩 `ui.topbar`)을 씁니다. 원본(2172×724)에서 바 영역(x 6–2165, y 273–421)만 잘라 왼쪽 440px(아래 노치 포함)·가운데 40px·오른쪽 60px로 압축한 540×149 이미지이고(9-slice 위 40·아래 50), 노치가 늘어나지 않도록 왼쪽 조각을 넓게 잡았습니다. 왼쪽 조각이 넓어 `.topbar::before` 배경 레이어에만 1/2 배율로 그립니다.
- 상단 바 로고는 `packs/quest-guild/ui/logo.png`(팩 `ui.logo`)(원본 1728×704를 480×195로 축소)이고, 노치 앞쪽 내부에 맞춰 너비 144px(높이는 원본 비율 유지)로 그립니다. 음수 여백 없이 위 4px·아래 6px 패딩 안에 배치해 바 높이를 로고에 타이트하게 맞춥니다.
- 패널·상단 바 프레임은 차콜 배경과 낮은 채도의 브론즈 테두리로 직접 편집한 PNG입니다(CSS 채도 필터 없음). 내장 ImageGen 최종 편집 프롬프트: “Replace purple interior with neutral warm charcoal #202322–#292c29; use subdued bronze #786b57, highlights no brighter than #a29479; preserve pixel outlines, corners, thickness and transparency.” 최종 파일은 `packs/quest-guild/ui/panel-frame.png`(200×200)와 `packs/quest-guild/ui/topbar-frame.png`(540×149)이며, 최초 원본은 `packs/quest-guild/ui/originals/`에 보관합니다. 버튼·패널·상단 바의 이미지와 9-slice 수치는 팩 `ui` 섹션에서 오고, 서버가 `/pack/skin.css`의 `--skin-*` CSS 변수로 넣습니다.
- 에이전트 썸네일(머리·어깨 초상화 96×96)은 기본 팩의 `packs/quest-guild/portraits/*.png`(팩 `heroes.<직업>.portrait`)입니다. 파티 카드, 고용 창 직업 선택, 과업 의뢰 대상, 터미널 창 제목에 쓰이고 전장 위 캐릭터는 그대로 전신 스프라이트입니다.
- 에이전트 설정·세션 ID·대기열·접수 및 보상 기록은 `data/agents.json`에, 최근 실행 결과 30건은 `data/tasks.json`에 저장됩니다. 퇴근했다가 다시 출근하면 `--resume`으로 이전 대화를 이어갑니다.

## 기능

- 에이전트 고용: 직업(시스템 프롬프트), 추가 역할 지시, 작업 폴더를 지정합니다. git worktree를 따로 만드는 옵션도 있습니다.
- 과업 의뢰: 에이전트별 초안을 브라우저에 자동 저장합니다. 접수 응답이 도착한 뒤에만 입력을 비우며, 미확인 의뢰는 재연결 시 같은 ID로 다시 보내 중복 접수를 방지합니다. 작업 중이면 대기열에 쌓였다가 `Stop` 이벤트 이후 순서대로 전송됩니다.
- 상단의 `확인 필요`를 누르면 대기 중인 동료와 요청 내용을 차례로 엽니다. 승인 요청은 의뢰창 맨 위에 표시하며 원문 터미널로 이동할 수 있습니다.
- 결과 탭: 실행 종료와 사용자 확인을 구분합니다. `Stop`의 `last_assistant_message`가 있으면 요약을 표시하고, Write/Edit/MultiEdit/NotebookEdit으로 기록된 작업 폴더 안 파일을 다운로드할 수 있습니다. 사용자가 의뢰 완료를 확인할 때 고정 5 경험치를 한 번만 지급합니다.
- 의뢰·결과 영역을 넓히고 선택한 동료의 요약을 유지합니다. 좁은 화면에서는 파티·의뢰·결과·로그 탭으로 전환합니다. 파티 카드와 직업 선택은 키보드로 조작할 수 있습니다.
- 로그는 과거 기록을 읽는 동안 스크롤을 유지하며 새 로그 알림과 선택한 동료 필터를 제공합니다.
- 터미널 창에서 원본 Claude Code 화면을 보고 직접 입력할 수 있습니다.

## 알려진 한계

- 결과 요약은 hook이 전달한 내용을 보여주며 검증 성공을 자동 보장하지 않습니다. 요약이 없으면 터미널 확인 안내를 표시합니다. 명령(Bash)으로 생성·수정한 파일은 자동 수집하지 않습니다. 파일 링크는 해당 실행 시점의 사본이 아닌 현재 작업 폴더의 파일입니다.
- 초안은 해당 브라우저·접속 주소의 로컬 저장소에 보관됩니다. 브라우저 데이터 삭제 또는 서버 주소 변경 시 자동 복원되지 않습니다.
- **진행도(%)는 표시하지 않습니다.** 에이전트는 남은 작업량을 알 수 없어서, 도구 호출 수와 경과 시간만 보여줍니다.
- 승인/거절 버튼은 TUI 키 입력(Enter/Esc)을 그대로 보내는 방식이라, Claude Code UI가 바뀌면 동작이 달라질 수 있습니다.
- 서버가 종료되면 PTY도 함께 종료됩니다. 다시 출근시키면 대화는 resume됩니다.
- 처음 쓰는 폴더에서는 "폴더 신뢰" 확인이 뜰 수 있습니다. 10초 안에 SessionStart가 오지 않으면 ❗로 표시되니 터미널 창에서 처리하세요.
- 화면 확인용으로 `JIMUSHO_HOOK_TOKEN`을 지정하면 hook 토큰을 고정할 수 있습니다(테스트 전용).
- 서버는 127.0.0.1에만 바인딩하고, WebSocket Origin과 hook 토큰을 검사합니다. 그래도 에이전트에게 실제 권한이 있으니 신뢰하는 환경에서만 쓰세요.

## 검증

```bash
npm test
```

실제 Claude Code 대신 임시 테스트 프로세스를 사용하며 사용자 데이터·에이전트를 변경하지 않습니다. 의뢰 접수, 재연결과 서버 재시작 후 중복 방지, 결과와 보상 기록, 파일 다운로드를 검증합니다. 로컬 포트와 PTY를 열 수 있는 환경이 필요합니다.
