# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

오츠카레 사무소: 진짜 `claude` CLI를 PTY로 띄우고, Claude Code hooks로 상태를 받아 픽셀 RPG 화면으로 보여 주는 로컬 대시보드. Node.js 20+, ESM, 빌드 단계 없음(브라우저는 `public/`의 ES 모듈을 그대로 읽음). 의존성은 `node-pty`, `ws`, `@xterm/xterm`뿐. 주석·문서·커밋 메시지는 한국어를 쓴다.

## 명령

```bash
npm run build                               # tsc → dist/ (server·hooks·public·scripts·tests, 픽스처 복사)
npm start                                   # 빌드 후 node dist/server/index.js → http://127.0.0.1:4777 (PORT로 변경)
npm test                                    # 빌드 후 node --test --test-force-exit dist/tests/*.test.js
npm run build && node --test --test-force-exit dist/tests/rooms.test.js          # 파일 하나
npm run build && node --test --test-force-exit --test-name-pattern '잠금' dist/tests/*.test.js   # 이름으로 고르기
npx tsc -p . --noEmit                       # 타입 검사만 (.ts만 strict로 검사, 아직 .js인 파일은 checkJs false)
```

- 실행·테스트는 항상 빌드한 `dist/`에서 한다. 소스 폴더에서 `node server/index.js`·`node --test tests/…`를 돌리면 경로가 틀린다. 서버는 `.js`를 `dist/public/`에서, html·css·이미지와 `data/`·`packs/`는 저장소 루트에서 찾는다. import 지정자는 `.ts`로 바꿔도 `'./x.js'` 그대로 쓴다(NodeNext). 소스 파일을 지웠으면 `rm -rf dist` 한 번(빌드는 dist를 비우지 않는다).
- 통합 테스트(`tests/helpers/server-harness.js`)는 `copyApp()`으로 dist(server·public·hooks)와 원본 public 자산·packs를 임시 폴더에 복사해서 `dist/server/index.js`를 띄우고, 가짜 claude(`fake-claude.mjs`)로 출근시킨다. 물려받은 `JIMUSHO_*` 환경 변수는 버리고, 게시판 기능은 기본으로 끈다(`JIMUSHO_BOARDS=0`, 퀘스트 테스트만 `startServer({ boards: true })`). 시간 값은 `JIMUSHO_QUEST_*_MS`·`JIMUSHO_BOARD_*_MS`로 줄인다.
- `public/i18n.js`(+ 퀘스트 게시판용 `i18n-qb.js`)의 ko·en 키와 치환자는 테스트로 맞는지 검사한다. 화면 문구를 추가하면 두 언어 모두 넣어야 한다.

## 이 저장소에서 작업할 때 지킬 것

- **사용자의 실제 서버(포트 4777)가 이 저장소에서 돌고 있다.** `data/`(agents.json 등)와 `workspace/`(고용한 에이전트의 기본 작업 폴더)를 쓰거나 지우지 말 것. 화면 확인이나 가짜 hook 테스트는 저장소 복사본(node_modules 심볼릭 링크)을 다른 포트로 띄워서 한다. 먼저 `lsof -iTCP:4777`로 실서버가 떠 있는지 확인한다.
- **`git worktree remove` 금지** (`.claude/settings.json`에서 deny). junction/링크가 가리키는 바깥 폴더까지 지워진 사고가 있었다. worktree 정리는 `server/worktree.js`의 `safeRemoveDir`를 쓴다.
- **dev worktree에 커밋하지 않은 변경을 남겨 두지 말 것.** 앱의 병합 버튼은 언제든 눌릴 수 있고, worktree의 모든 파일(추적하지 않는 파일 포함)을 `add -A`로 자동 커밋한 뒤 병합한다. 적용 → 테스트 → 커밋을 한 번에 끝내고, 오래 걸리는 검증은 커밋한 뒤에 돌린다.
- **병합 요청을 보낸 뒤에는 PM이 병합 완료를 알릴 때까지 그 브랜치에 커밋하지 않는다.** 이어서 할 작업은 저장소 밖(`git archive HEAD`로 만든 사본 등)에서 준비한다. 공용 `git stash`는 쓰지 않는다.
- 이 저장소의 `.claude/settings.json`·CLAUDE.md는 개발자뿐 아니라 앱이 이 폴더 안에 띄운 에이전트에게도 적용된다(앱은 `--settings`로 hook을 더할 뿐 프로젝트 설정을 대신하지 않는다).

## 아키텍처

```
브라우저 (public/) ── WebSocket ── server/index.js ── node-pty ── claude (동료 1명 = PTY 1개)
                                    ▲  ▲                         │
                                    │  └ POST /hook ── hooks/emit.js ◀──┤ Claude Code hooks
                                    └─── POST /status ── hooks/statusline.js ◀┘ 상태줄(컨텍스트 % = HP)
```

- **`server/index.js`가 중심**이다(HTTP·WebSocket·PTY·저장을 모두 가짐). 나머지 `server/*.js`는 대부분 상태 없는 순수 함수나 `create*()` 팩토리이고, 단위 테스트는 이 모듈들을 직접 부른다. `ROOT/data` 경로는 고정이라 통합 테스트는 폴더를 복사해서 격리한다.
- **출근(실행):** `summon-args.js`가 `claude` 인자를 만든다. `--settings` JSON에 hook(`hook-events.js`의 `hookSettings`)·상태줄·방 잠금(`permissions.deny`)을 싣는다. 잠금이 없으면 `permissions` 키를 아예 넣지 않는다(바이트 동일성을 테스트가 검사). 의뢰는 PTY stdin에 붙여 넣어 전달한다(`sanitize-paste.js`). 폴더 신뢰 프롬프트는 화면 텍스트로 감지한다(`trust.js`, 픽스처는 `tests/fixtures/trust-*.txt`).
- **상태:** 화면 출력을 파싱하지 않고 hook 이벤트만 쓴다. hook 요청은 서버 실행마다 새로 만드는 토큰(`JIMUSHO_TOKEN`)과 `JIMUSHO_AGENT_ID`로 확인한다. `hooks/emit.js`는 서버가 꺼져 있어도 에이전트를 막지 않도록 항상 exit 0하고, 정해진 시간 예산 안에서만 응답을 기다린다.
- **규칙 주입:** 방·사무소 규칙, 바뀐 직업·추가 지시는 SessionStart·UserPromptSubmit·SubagentStart hook의 `additionalContext`로 넣는다(resume 시 시스템 프롬프트가 다시 쓰이지 않기 때문). 서버는 nonce를 붙여 응답하고, emit.js가 stdout에 쓴 뒤 `/hook-ack`로 확인해야 전달된 것으로 본다(`hook-inject.js`, `inject-state.js`).
- **잠금은 두 겹:** 출근할 때 `--settings`의 deny(서버가 꺼져도 유지) + 출근 중 바뀐 잠금은 PreToolUse hook의 deny 응답(`lock-guard.js`).
- **연출:** 서버는 모든 이벤트를 `{ type: 'cue', event, variant }`로 방송하고, `public/pack-engine.js`가 활성 에셋 팩(`packs/<id>/manifest.json`의 `events`)에 적힌 단계를 재생한다. 도구 호출 → 공격·몬스터·로그 문장 변환은 `server/describe.js`. 팩 검증은 `server/packs.js`.
- **언어:** 서버는 화면에 보낼 문장을 메시지 키로 보내고 화면이 번역한다. 서버 쪽 문장(직업 지시·상태줄·콘솔)도 같은 `public/i18n.js`를 import한다.
- **퀘스트 게시판** (`JIMUSHO_BOARDS=0`이면 관련 모듈을 만들지 않음): 방마다 게시판 담당 `claude` PTY가 하나 뜬다. 서버가 이벤트를 묶어 붙여 넣고, 게시판 담당은 stdio MCP 서버 `hooks/board-mcp.js`(SDK 없는 JSON-RPC)를 거쳐 `POST /board/api`(`board-api.js`, 헤더 `x-jimusho-board-secret`)로 계획·배정·보고한다. 비밀값은 파일로 한 번 넘기고 서버가 지운다(`board-secret.js`). 하위 의뢰는 동료의 기존 대기열로 들어간다(`quests.js`, `quest-observe.js`, `quest-runtime.js`).
- **worktree:** `server/worktree.js`가 `jimusho/*` worktree를 만들고, 살펴보고, 병합하고, 지운다. git 통합은 `integration.js`. 의뢰를 붙여 넣기 직전에 서버가 통합(또는 기준) 브랜치의 새 커밋을 동료 브랜치에 받아 둔다(`syncWorktree`, 깨끗하고 충돌이 없을 때만; `JIMUSHO_AUTO_SYNC=0`이면 끔).
- **저장:** `data/`의 agents.json(동료·세션 ID·대기열), tasks.json(최근 결과 30건), rooms.json(방·규칙·잠금·지도 배치), jobs.json, quests.json, boards.json, settings.json(팩·언어). 쓰기는 `safe-write.js`의 `writeFileAtomic`으로 한다.
- **Windows:** node-pty의 kill을 `pty-safe-kill.js`로 감싼다(확인한 버전이 아니면 경고만). 게시판 기능은 macOS에서만 실측했다.

화면 구성(배경 비율, 3·2·3 포메이션, 96×96 스프라이트, 9-slice UI)은 README.md의 "화면 구성 메모"를 볼 것.
