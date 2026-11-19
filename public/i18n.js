// 다국어(ko·en) 사전과 번역 함수. 서버(node)와 브라우저가 같이 쓴다.
//  - 서버는 화면에 보일 문장을 완성된 글자 대신 메시지 객체 { k: 키, p: 값 }로 보내고, 화면이 현재 언어로 번역한다
//    (언어를 바꾸면 이미 받은 로그·상태 문장도 바로 바뀐다). 예전 데이터의 일반 문자열은 그대로 보여 준다
//  - 값(p) 안에 메시지 객체가 있으면 그것도 번역한다 (예: 직업 이름, 실패 이유)
//  - 에셋 팩의 이름 같은 값은 문자열 또는 { ko, en } 객체로 줄 수 있다 → loc()

export const LANGS = ['ko', 'en'];
export const LANG_NAMES = { ko: '한국어', en: 'English' };
export const LOCALES = { ko: 'ko-KR', en: 'en-US' };

const DICT = {
  ko: {
    'app.title': '오츠카레 사무소',
    'app.logoAlt': '오츠카레 사무소 (Otukare! Jimusho)',

    // 직업
    'class.researcher': '리서처', 'class.analyst': '애널리스트', 'class.developer': '개발자', 'class.writer': '라이터',

    // 상태
    'status.offline': '퇴근', 'status.booting': '출근 중', 'status.idle': '대기', 'status.working': '작업 중', 'status.waiting': '확인 필요',

    // 연결
    'conn.connecting': '연결 중…', 'conn.syncing': '동기화 중…', 'conn.lost': '연결 끊김 — 재시도 중…', 'conn.ok': '연결됨',

    // 상단 바
    'top.active': '작업 중', 'top.waiting': '확인 필요', 'top.reviews': '결과 검토', 'top.done': '완료',
    'top.motionNormal': '연출 기본', 'top.motionQuiet': '연출 최소',
    'top.langSwitch': 'English로 바꾸기',
    'top.map': '🗺 지도', 'top.mapLabel': '지도 보기',
    'map.title': '🗺 지도', 'map.hint': 'Esc 또는 바깥을 누르면 닫혀요', 'map.placeholder': '지도를 준비하고 있어요.',

    // 방 저장소 오류 (server/rooms.js)
    'room.err.nameEmpty': '방 이름을 적어 주세요', 'room.err.nameChars': '방 이름에는 줄바꿈과 #을 쓸 수 없어요',
    'room.err.nameTooLong': '방 이름은 {max}자까지 쓸 수 있어요', 'room.err.nameTaken': "'{name}' 방이 이미 있어요",
    'room.err.rulesTooLong': '방 규칙은 {max}자까지 쓸 수 있어요',
    'room.err.rulesFake': '규칙에 사무소 안내 머리말이나 구분선(=== 방 규칙 …)처럼 보이는 줄은 넣을 수 없어요',
    'room.err.notFound': '방을 찾을 수 없어요', 'room.err.deleted': '지운 방이에요. 먼저 되돌려 주세요',
    'room.err.lobbyRules': '로비에는 규칙을 둘 수 없어요', 'room.err.lobbyFixed': '로비는 지우거나 되돌릴 수 없어요',
    'room.err.noPrevRules': '되돌릴 직전 규칙이 없어요',

    // 장면·길드
    'scene.guildSpot': 'AI 에이전트 길드에서 에이전트 고용',
    'scene.hireHint': '🤝 클릭해서 동료 고용',
    'scene.empty': '🌾 아직 전장에 아무도 없어요 — 길드에서 동료를 고용해 보세요',
    'guild.welcome': '어서 오세요! 동료를 고용해 보세요.',
    'guild.waiting': '{names}이(가) 확인을 기다리고 있어요!',
    'guild.working': '모두 열심히 일하는 중이에요.',
    'guild.allOff': '모두 퇴근했어요. 과업을 의뢰하면 자동으로 출근해요.',
    'guild.idle': '동료들이 다음 과업을 기다리고 있어요.',

    // 과업 제목
    'quest.pick': '📋 과업을 선택하거나 의뢰해 보세요',
    'quest.current': '📋 과업: {text}',
    'quest.none': '📋 {name} — 진행 중인 과업 없음',
    'quest.meta': '⚔️ 도구 {tools}회 · ⏱ {time}',
    'quest.hire': '＋ 에이전트 고용',

    // 아래 패널
    'tabs.label': '작업 영역', 'tabs.party': '파티', 'tabs.order': '의뢰', 'tabs.results': '결과', 'tabs.log': '로그',
    'sel.first': '첫 동료를 고용해 보세요', 'sel.firstSteps': '동료 선택 → 과업 의뢰 → 결과 확인',
    'sel.waitingDefault': '요청 내용을 확인해 주세요', 'sel.idleDefault': '새 의뢰를 기다리고 있어요',
    'party.title': '🛡️ 에이전트 파티', 'party.queued': '대기 {count}', 'party.hire': '에이전트 고용',
    'party.fireMode': '해고', 'party.dismissMode': '퇴근', 'party.fireSelected': '선택 해고 ({count})', 'party.fireAll': '전체 해고',
    'party.dismissSelected': '선택 퇴근 ({count})', 'party.dismissAll': '전체 퇴근', 'party.cancel': '취소',
    'party.pickFire': '해고할 동료를 고르세요', 'party.pickDismiss': '퇴근할 동료를 고르세요 (출근한 동료만)',
    'party.editX': '{name} 정보 수정', 'party.pick': '{name} 선택',
    'party.fireManyConfirm': '{count}명을 해고할까요? 실행 중인 세션도 종료됩니다.\n{names}',
    'party.fireManyCleanupConfirm': 'worktree를 쓰는 동료 {count}명의 폴더와 브랜치도 지울까요?\n{names}\n\n병합하지 않은 커밋이 있으면 브랜치는 남겨 둡니다. [취소]를 누르면 해고만 합니다.',
    'party.dismissManyConfirm': '{count}명을 퇴근시킬까요? 진행 중인 작업은 중단됩니다.\n{names}',
    'order.title': '📜 의뢰와 결과', 'order.switch': '의뢰와 결과 전환',
    'order.pickAgent': '파티에서 에이전트를 선택하세요.',
    'order.firstHint': '동료를 고용하고 첫 과업을 맡겨 보세요.', 'order.firstHire': '＋ 첫 동료 고용',
    'order.label': '{name}에게 맡길 일',
    'order.placeholder': '목표와 원하는 결과물을 적어 주세요. 예: README를 읽고 실행 방법을 정리해 줘.',
    'order.submit': '＋ 과업 의뢰', 'order.pending': '접수 확인 중…', 'order.retry': '접수 다시 확인',
    'order.terminal': '터미널', 'order.help': '⌘/Ctrl+Enter로 의뢰 · 초안 자동 저장',
    'order.accepted': '과업을 접수했어요. 진행 중이면 대기열에 보관됩니다.',
    'order.waitingAck': '서버의 접수 확인을 기다리고 있어요. 초안은 보관 중입니다.',
    'order.draftSaved': '초안을 저장했어요.',
    'order.draftUnsaved': '이 브라우저에서는 초안을 저장할 수 없어요. 창을 닫기 전에 복사해 주세요.',
    'req.elicitAria': '입력 요청', 'req.elicitTitle': '📝 외부 도구가 입력을 요청했어요',
    'req.checkTerminal': '터미널에서 요청 내용을 확인해 주세요.',
    'req.elicitHint': '입력은 터미널에서 해 주세요. 취소하면 Esc를 전달합니다.',
    'req.elicitOpen': '터미널에서 입력하기', 'req.cancel': '취소',
    'req.questionAria': '질문', 'req.questionTitle': '❓ 질문에 답해 주세요',
    'req.questionCheck': '터미널에서 질문을 확인해 주세요.',
    'req.questionHint': '선택지는 터미널에서 골라 주세요. 거절하면 질문을 건너뛰도록 Esc를 전달합니다.',
    'req.questionOpen': '터미널에서 답하기', 'req.skip': '건너뛰기',
    'req.permAria': '확인 요청', 'req.permTitle': '확인이 필요해요',
    'req.permHint': '승인·거절은 터미널에 Enter·Esc를 전달합니다. 요청을 먼저 확인해 주세요.',
    'req.permOpen': '요청 자세히 보기', 'req.approve': '승인', 'req.deny': '거절',
    'req.trustAria': '폴더 신뢰 확인', 'req.trustTitle': '이 폴더를 신뢰할까요?', 'req.trustHint': '신뢰하면 터미널에서 "Yes, I trust this folder"를 골라 줘요. 신뢰하지 않으면 Claude Code가 종료되고 퇴근해요.', 'req.trustYes': '신뢰하고 시작', 'req.trustNo': '신뢰하지 않음',
    'ctl.interrupt': '작업 중단', 'ctl.summon': '출근', 'ctl.dismiss': '퇴근', 'ctl.fire': '동료 해고', 'ctl.edit': '✏️ 정보 수정',
    'ctl.fireConfirm': '{name}을(를) 해고할까요? 실행 중인 세션도 종료됩니다.',
    'ctl.merge': '🔀 성과 병합',
    'ctl.fireCleanupConfirm': 'worktree 폴더와 브랜치 {branch}도 지울까요?\n{path}\n\n병합하지 않은 커밋이 있으면 브랜치는 남겨 둡니다. [취소]를 누르면 해고만 하고 폴더와 브랜치는 그대로 둡니다.',

    // worktree 병합
    'merge.title': '성과 병합', 'merge.titleOf': '🔀 {name}의 성과 병합',
    'merge.target': '병합할 브랜치', 'merge.refresh': '새로 고침', 'merge.loading': '변경 내용을 살펴보는 중…',
    'merge.submit': '병합하기', 'merge.fireAfter': '병합한 뒤 이 동료를 해고하고 worktree·브랜치 정리',
    'merge.pickTarget': '병합할 브랜치를 골라 주세요',
    'merge.branchMissing': '브랜치 {branch}을(를) 찾을 수 없어요. 이미 지웠거나 이름이 바뀌었을 수 있어요.',
    'merge.commits': '커밋 {count}개', 'merge.files': '파일 {count}개',
    'merge.behind': '(그사이 {target}에 새 커밋 {count}개)',
    'merge.dirty': '아직 커밋하지 않은 변경이 {count}개 있어요.',
    'merge.commitDirty': '먼저 커밋해서 함께 병합하기',
    'merge.conflicts': '{target}와(과) 충돌이 예상되는 파일 {count}개',
    'merge.conflictHint': '충돌 해결을 {name}에게 맡기면, {name}이(가) 자기 브랜치에 대상 브랜치를 합치고 충돌을 풀어 커밋해요. 끝나면 다시 병합하세요.',
    'merge.resolve': '🧙 {name}에게 충돌 해결 맡기기', 'merge.resolveSent': '{name}에게 충돌 해결을 의뢰했어요',
    'merge.clean': '✅ 충돌 없이 병합할 수 있어요',
    'merge.cleanCommitted': '✅ 커밋된 부분은 충돌 없이 병합할 수 있어요 (커밋 안 된 변경은 병합할 때 확인)',
    'merge.targetDirty': '{target}이(가) 체크아웃된 폴더에 커밋하지 않은 변경이 있어 병합할 수 없어요. 먼저 커밋하거나 정리해 주세요.\n{path}',
    'merge.nothing': '{target}에 합칠 새 작업이 없어요.',
    'merge.commitList': '커밋 목록 ({count})', 'merge.fileList': '바뀐 파일 ({count})',
    'merge.intoCheckout': '체크아웃된 폴더에서 git merge를 실행해요: {path}',
    'merge.intoRef': '{target}은(는) 어디에도 체크아웃돼 있지 않아요. 작업 폴더는 건드리지 않고 브랜치에만 병합 커밋을 만들어요.',
    'merge.agentBusy': '{name}이(가) 작업 중이에요. 작업이 끝난 뒤 병합할 수 있어요.',
    'merge.fireConfirm': '병합한 뒤 {name}을(를) 해고하고 worktree와 브랜치 {branch}을(를) 지울까요?',
    'merge.running': '{target}에 병합하는 중…',
    'merge.done': '🔀 {target}에 커밋 {count}개를 병합했어요 ({commit})',
    'merge.commitMsg': '{name}의 작업 (오츠카레 사무소에서 자동 커밋)',
    'merge.mergeMsg': '{branch}을(를) {target}에 병합 ({name})',
    'merge.resolvePrompt': "작업 브랜치({branch})를 '{target}' 브랜치에 병합하려는데 충돌이 납니다. 지금 브랜치에 '{target}'을(를) git merge로 합치고, 양쪽 변경의 의도를 살려 충돌을 해결한 뒤 커밋해 주세요. 가능하면 테스트를 돌려 확인하고, 무엇을 어떻게 해결했는지 짧게 알려 주세요.",
    'mergeFail.conflict': '충돌이 나서 병합을 되돌렸어요 (파일 {count}개)',
    'mergeFail.targetDirty': '{target}이(가) 체크아웃된 폴더에 커밋하지 않은 변경이 있어요: {path}',
    'mergeFail.git': 'git 오류: {error}',
    'mergeFail.branchMissing': '브랜치 {branch}을(를) 찾을 수 없어요',
    'mergeFail.targetMissing': '병합할 브랜치 {target}을(를) 찾을 수 없어요',
    'mergeFail.sameBranch': '{branch}을(를) 자기 자신에 병합할 수는 없어요',
    'mergeFail.dirty': '커밋하지 않은 변경이 있어요. 함께 커밋하도록 선택해 주세요',
    'mergeFail.nothing': '{target}에 합칠 새 커밋이 없어요',
    'task.tools': '도구 {count}회', 'task.todos': '할 일 {done}/{total}', 'task.summons': '🧚 소환수 {count}',
    'task.running': '진행 중 · {text}', 'task.workingDefault': '작업 중', 'task.todoDefault': '할 일',
    'task.summonsLeft': '🧚 소환수 {count}명이 아직 임무 중이에요.',
    'queue.paused': '⏸️ 대기열 일시정지', 'queue.resume': '재개',
    'queue.pausedHint': '{reason} 뒤로 다음 과업을 보내지 않았어요. 터미널에서 상태를 확인한 뒤 재개해 주세요.',
    'queue.title': '대기열', 'queue.item': '접수됨 · 대기 중', 'queue.cancel': '취소',
    'result.review': '결과 확인 필요', 'result.done': '완료 확인됨', 'result.interrupted': '중단됨',
    'result.replaced': '다른 지시로 전환됨', 'result.failed': '실행 실패', 'result.ended': '실행 종료',
    'result.details': '결과 요약과 파일',
    'result.noSummary': '에이전트가 결과 요약을 전달하지 않았어요. 터미널에서 실행 결과를 확인해 주세요.',
    'result.failedBecause': '{reason} 때문에 실행이 중단됐어요.',
    'result.filesHint': '편집한 파일 · 링크는 현재 파일을 다운로드합니다.',
    'result.noFiles': '기록된 편집 파일이 없어요. 명령으로 생성한 파일은 작업 폴더에서 확인해 주세요.',
    'result.confirm': '결과 확인 · 의뢰 완료 (+5 경험치)', 'result.terminal': '터미널 보기',
    'result.empty': '실행이 끝나면 결과 요약과 편집 파일이 여기에 모여요.',
    'result.emptyNoAgent': '실행이 끝나면 결과가 여기에 모여요.',
    'result.title': '📜 의뢰 결과', 'result.expandLabel': '의뢰 결과 크게 보기', 'result.modalHint': '실행이 끝난 의뢰가 여기에 모여요',
    'review.title': '▤ 결과 검토', 'review.hint': '모든 에이전트의 확인 대기 결과를 모아 보여요', 'review.count': '· {agents}명 · {count}건', 'review.items': '{count}건', 'review.empty': '확인할 결과가 모두 처리됐어요.',
    'log.title': '💬 실시간 로그', 'log.expand': '⛶ 크게', 'log.expandLabel': '로그 크게 보기', 'log.expandTitle': '크게 보기',
    'log.filter': '선택한 동료만', 'log.aria': '활동 기록', 'log.new': '새 로그', 'log.newCount': '새 로그 {count}개 ↓',
    'log.modalHint': '새 기록이 실시간으로 추가돼요', 'common.close': '닫기 ✕',
    'log.clear': '🧹 지우기', 'log.clearLabel': '로그 지우기',
    'log.clearConfirm': '실시간 로그를 모두 지울까요?', 'log.clearAgentConfirm': '{name}의 로그를 지울까요?',

    // 영웅·몬스터 표시
    'hero.hpUnknown': '컨텍스트 측정 전', 'hero.hp': 'HP {hp}% (컨텍스트 {used}% 사용)',
    'hero.title': '{name} ({cls}) — {status} · {hp}',
    'mon.task': '{monster} — 과업: {text}', 'mon.waiting': '확인 대기', 'mon.fighting': '진행 중',
    'mon.needsCheck': '확인이 필요해요', 'lane.booting': '출근 준비 중…',
    'lane.queue': '대기열 {count}건', 'lane.queuePaused': '대기열 {count}건 · 일시정지',
    'summon.default': '소환수',

    // 고용 창
    'hire.title': '🤝 새 에이전트 고용', 'hire.name': '이름', 'hire.namePlaceholder': '예: 리서처봇',
    'hire.editTitle': '✏️ 에이전트 정보 수정', 'hire.save': '저장',
    'hire.editHint': '모습은 바로 바뀌고, 직업과 지시는 다음 출근부터 적용돼요.',
    'hire.class': '직업', 'hire.role': '추가 지시', 'hire.optional': '(선택)',
    'hire.customJob': '＋ 직접 만들기', 'hire.savedJobs': '내 직업', 'hire.deleteJob': '{name} 직업 삭제',
    'hire.deleteJobConfirm': '저장한 직업 "{name}"을(를) 목록에서 지울까요? 이미 이 직업인 동료는 그대로예요.',
    'hire.jobName': '직업 이름', 'hire.jobNamePlaceholder': '예: 번역가, QA 담당, 기획자',
    'hire.jobPrompt': '직업 지시', 'hire.jobPromptPlaceholder': '예: 당신은 이 파티의 번역가입니다. 원문의 뜻을 살려 자연스러운 한국어로 옮기세요.',
    'hire.jobPromptHint': '비워 두면 "당신은 이 파티의 (직업 이름)입니다"로 시작해요.',
    'hire.saveJob': '내 직업 목록에 저장해서 다음에도 쓰기',
    'hire.presetPreview': '에이전트가 받는 직업 지시',
    'hire.character': '캐릭터', 'hire.characterHint': '직업과 상관없이 마음에 드는 모습을 고르세요.',
    'hire.rolePlaceholder': '예: 항상 한국어로 답하고, 결과는 report/ 폴더에 저장해.',
    'hire.cwd': '작업 폴더', 'hire.worktree': '별도 git worktree 만들기',
    'hire.worktreeHint': '(같은 저장소를 여러 에이전트가 고칠 때 충돌 방지)',
    'hire.cancel': '취소', 'hire.submit': '고용하기',
    'dir.browse': '📁 찾아보기', 'dir.opening': '선택 창 여는 중…', 'dir.title': '에이전트 작업 폴더 선택',

    // 터미널
    'term.title': '터미널', 'term.titleOf': '{name}의 터미널',
    'term.hint': '직접 입력하면 에이전트 터미널로 그대로 전달돼요 · 선택 후 Ctrl+C 복사 · Ctrl+V 붙여넣기 · 우클릭 복사/붙여넣기',
    'term.copied': '복사했어요', 'term.copyFail': '복사하지 못했어요', 'term.pasteFail': '클립보드를 읽지 못했어요. Ctrl+V로 붙여넣어 주세요',
    'term.offline': '{name}은(는) 퇴근 상태예요. 먼저 출근시켜 주세요.',

    // 토스트
    'toast.waitConn': '연결을 기다려 주세요. 작성한 의뢰는 보관되어 있어요.',
    'toast.waitConnInput': '연결을 기다려 주세요. 입력은 유지했어요.',
    'toast.offlineDraft': '연결이 끊겨 있어요. 초안을 보관했어요.',
    'toast.hireNeedsConn': '연결 후 동료를 고용할 수 있어요.',
    'toast.packLoad': '에셋 팩을 불러오지 못했어요 ({status})',

    // 행동 (서버 → 화면)
    'action.readingOrder': '지시를 읽고 있어요', 'action.planning': '작전을 세우고 있어요',
    'action.reviewing': '결과를 살펴보고 있어요', 'action.planRejected': '계획이 반려돼 다시 세우고 있어요',
    'action.questionSkipped': '질문을 건너뛰었어요', 'action.requestDenied': '요청을 거절했어요',
    'action.failed': '실패: {error}', 'action.autoDenied': '자동 거절: {detail}',
    'action.compactingAuto': '대화가 길어져 기억을 정리하고 있어요', 'action.compacting': '기억을 정리하고 있어요',
    'action.afterCompact': '정리한 기억으로 작업을 이어가요',
    'tool.read': '{file} 파일을 읽고 있어요', 'tool.glob': '파일을 찾고 있어요 ({pattern})',
    'tool.grep': '코드에서 "{pattern}"를 찾고 있어요', 'tool.edit': '{file} 파일을 고치고 있어요',
    'tool.write': '{file} 파일을 작성하고 있어요', 'tool.notebook': '노트북을 편집하고 있어요',
    'tool.bash': '명령 실행: {cmd}', 'tool.webSearch': '웹 검색: "{query}"',
    'tool.webFetch': '웹 페이지를 읽고 있어요 ({url})', 'tool.delegate': '소환수에게 맡김: {desc}',
    'tool.ask': '질문에 대한 답을 기다리고 있어요', 'tool.plan': '작전 계획 승인을 기다리고 있어요',
    'tool.todo': '작업 계획을 정리하고 있어요', 'tool.mcp': '외부 도구 사용: {tool}', 'tool.other': '{tool} 사용 중',

    // 확인 대기 문구
    'wait.bootCheck': '터미널에서 확인이 필요할 수 있어요 (폴더 신뢰 등)',
    'wait.trustFolder': '이 폴더를 신뢰할까요? Claude Code가 {cwd}의 파일을 읽고, 고치고, 실행할 수 있게 돼요.',
    'wait.allowRun': '{detail} — 실행을 허용할까요?', 'wait.inputNeeded': '입력이 필요해요',
    'wait.elicitation': '외부 도구가 입력을 요청했어요', 'wait.answerQuestion': '질문에 답해 주세요',
    'wait.approvePlan': '작전 계획을 확인하고 승인해 주세요',

    // 로그 (서버 → 화면)
    'log.says': '{name}: {text}',
    'log.noCwd': '{name}의 작업 폴더가 없어요: {cwd}', 'log.summonFail': '{name} 소환 실패: {error}',
    'log.arrived': '{name}이(가) 길드에 출근했어요', 'log.left': '{name}이(가) 퇴근했어요',
    'log.crashed': '{name}의 프로세스가 비정상 종료됐어요 (종료 코드 {code})',
    'log.queuePaused': '{name}의 대기열 {count}건을 일시정지했어요 ({reason}). 확인 후 재개해 주세요.',
    'log.ready': '{name} 준비 완료', 'log.readyResume': '{name} 준비 완료 (이전 대화 이어서)',
    'log.readyClear': '{name} 준비 완료 (새 대화)', 'log.readyFork': '{name} 준비 완료 (대화 분기)',
    'log.taskReceived': '{name}이(가) 과업을 받았어요: "{prompt}"',
    'log.interrupted': '{name}의 작업이 중단됐어요',
    'log.toolFailed': '{name}: {text} — 실패 ({error})',
    'log.needsApproval': '{name}: 승인이 필요해요 — {detail}',
    'log.autoDenied': '{name}: 자동으로 거절됐어요 — {detail}',
    'log.autoDeniedReason': '{name}: 자동으로 거절됐어요 — {detail} ({reason})',
    'log.elicitation': '{name}: 외부 도구가 입력을 요청했어요 — {detail}',
    'log.elicitationResult': '{name}: 외부 도구 입력 {result}',
    'elicit.accept': '제출', 'elicit.decline': '거절', 'elicit.cancel': '취소', 'elicit.done': '완료',
    'log.stalled': '{name}의 실행이 신호 없이 멈춰 있어 중단으로 정리했어요',
    'log.commandNoTurn': '{name}: 명령 "{text}"은(는) 작업 없이 끝났어요. 결과는 터미널에서 확인해 주세요',
    'log.notStarted': '{name}: 의뢰 "{text}"이(가) 시작되지 않아 대기로 돌렸어요. 터미널을 확인해 주세요',
    'log.compacted': '{name}: 기억 정리를 마쳤어요',
    'log.summoned': '{name}이(가) 소환수를 불렀어요{suffix}', 'log.summonDone': '{name}의 소환수가 임무를 마쳤어요{suffix}',
    'log.todoDone': '{name}: 할 일 완료 — {subject} ({done}/{total})',
    'log.cwdChanged': '{name}의 작업 위치가 바뀌었어요: {cwd}',
    'log.runDone': '{name}의 실행이 끝났어요. 결과를 확인해 주세요.',
    'log.runFailed': '{name}의 실행이 실패했어요: {reason}',
    'log.approvedPlan': '{name}: 계획을 승인했어요', 'log.approvedRequest': '{name}: 요청을 승인했어요',
    'log.trusted': '{name}: 폴더를 신뢰하고 시작해요', 'log.notTrusted': '{name}: 폴더를 신뢰하지 않아 퇴근했어요', 'log.trustManual': '{name}: 신뢰 선택지를 찾지 못했어요. 터미널에서 직접 골라 주세요',
    'log.escQuestion': '{name}: 질문을 건너뛰고 실행을 멈췄어요', 'log.escDeny': '{name}: 요청을 거절하고 실행을 멈췄어요',
    'log.stopped': '{name}의 작업을 멈췄어요',
    'log.hired': '새 동료 {name}({cls})을(를) 고용했어요!', 'log.fired': '{name}이(가) 파티를 떠났어요',
    'log.merged': '{name}의 성과를 {target}에 병합했어요! ({branch}, 커밋 {count}개 → {commit})',
    'log.mergeFailed': '{name}의 성과를 {target}에 병합하지 못했어요: {reason}',
    'log.wtCommitted': '{name}의 커밋 안 된 변경을 커밋했어요 ({commit})',
    'log.resolveOrdered': '{name}에게 {target}과(와)의 충돌 해결을 의뢰했어요',
    'log.wtRemoved': '{name}의 worktree와 브랜치 {branch}을(를) 정리했어요',
    'log.wtBranchKept': '{name}의 worktree는 지웠지만, 병합하지 않은 커밋이 있어 브랜치 {branch}은(는) 남겨 뒀어요',
    'log.wtRemoveFail': '{name}의 worktree를 지우지 못했어요: {error}',
    'log.updated': '{name}의 정보를 바꿨어요', 'log.updatedNextShift': '{name}의 정보를 바꿨어요 — 직업과 지시는 다음 출근부터 적용돼요',
    'log.ordered': '{name}에게 과업을 의뢰했어요: "{text}"', 'log.orderedQueued': '{name}에게 과업을 의뢰했어요 (대기열): "{text}"',
    'log.confirmed': '{name}의 결과 확인 완료! +5 경험치', 'log.queueResumed': '{name}의 대기열을 다시 진행해요',
    'pause.interrupted': '작업 중단',
    'pause.notStarted': '의뢰가 시작되지 않음',
    'stopFail.rate_limit': '사용량 한도 초과', 'stopFail.overloaded': '서버 과부하', 'stopFail.authentication_failed': '인증 실패',
    'stopFail.oauth_org_not_allowed': '조직 접근 거부', 'stopFail.billing_error': '결제 오류', 'stopFail.invalid_request': '잘못된 요청',
    'stopFail.model_not_found': '모델을 찾을 수 없음', 'stopFail.server_error': '서버 오류',
    'stopFail.max_output_tokens': '출력 길이 한도 초과', 'stopFail.unknown': '알 수 없는 오류',
    'sessionEnd.clear': '대화를 비우고 새로 시작해요', 'sessionEnd.resume': '다른 대화로 전환해요',
    'sessionEnd.logout': '로그아웃해서 세션이 끝났어요', 'sessionEnd.prompt_input_exit': '세션을 종료했어요',
    'sessionEnd.other': '세션이 끝났어요',

    // 서버 오류 응답
    'err.nameRequired': '이름을 입력해 주세요', 'err.unknownClass': '알 수 없는 직업이에요',
    'err.jobNameRequired': '직업 이름을 입력해 주세요', 'err.unknownHero': '지금 에셋 팩에 없는 캐릭터예요',
    'err.jobSave': '직업 목록을 저장하지 못했어요 (최대 30개)',
    'err.notDirectory': '작업 폴더가 디렉터리가 아니에요', 'err.cwdPrepare': '작업 폴더 준비 실패: {error}',
    'err.pickFailed': '폴더 선택 창을 열지 못했어요. 경로를 직접 입력해 주세요. ({error})',
    'err.pickBusy': '폴더 선택 창이 이미 열려 있어요. 작업 표시줄에서 확인해 주세요.',
    'err.agentNotFoundDraft': '에이전트를 찾을 수 없어요. 초안은 보관했어요.',
    'err.orderInvalid': '의뢰 내용과 요청 ID를 확인해 주세요 (최대 20,000자).',
    'err.saveFailed': '저장에 실패했어요. 초안을 유지했으니 다시 시도해 주세요.',
    'err.rewardSave': '보상 저장에 실패했어요. 다시 시도해 주세요.',
    'err.doneSave': '보상은 기록했지만 완료 기록 저장에 실패했어요. 다시 확인하면 중복 보상 없이 완료 처리됩니다.',
    'err.request': '요청 처리에 실패했어요. 입력을 확인하고 다시 시도해 주세요.',
    'err.noWorktree': '이 동료는 별도 worktree에서 일하지 않아요',
    'err.mergeBusy': '{name}이(가) 작업 중이라 지금은 병합할 수 없어요. 작업이 끝난 뒤 다시 시도해 주세요.',

    // 서버 콘솔
    'console.listening': '🏰 오츠카레 사무소: {url}',
    'console.pack': '🎨 에셋 팩: {name} ({id}@{version})',
    'console.noPack': '⚠️ 사용할 수 있는 에셋 팩이 없어요. packs/quest-guild를 확인해 주세요.',
    'console.readFail': '{file} 읽기 실패:', 'console.saveFail': '{file} 저장 실패:',
    'console.hookError': 'hook 처리 오류:', 'console.statusError': '상태줄 처리 오류:', 'console.messageError': '메시지 처리 오류:',

    // 에셋 팩 검증 (서버 콘솔)
    'pack.badPath': '{where}: 잘못된 경로 "{src}"', 'pack.outside': '{where}: 팩 폴더 밖 경로 "{src}"',
    'pack.noFile': '{where}: 파일 없음 "{src}"', 'pack.stepsArray': '{where}: 단계 목록은 배열이어야 해요',
    'pack.unknownDo': '{where}: 알 수 없는 동작 "{value}"', 'pack.unknownMotion': '{where}: 알 수 없는 움직임 "{value}"',
    'pack.unknownOp': '{where}: 알 수 없는 monster op "{value}"', 'pack.unknownPose': '{where}: 알 수 없는 포즈 "{value}"',
    'pack.badId': '잘못된 팩 id "{id}"', 'pack.noManifest': 'manifest.json 없음: packs/{id}',
    'pack.parseFail': 'manifest.json 파싱 실패: {error}',
    'pack.contract': '지원하지 않는 계약 버전 {got} (필요: {want})',
    'pack.idMismatch': 'manifest id "{got}"가 폴더 이름 "{id}"와 달라요',
    'pack.emptySection': '"{section}" 섹션이 비어 있어요', 'pack.notObject': '{where}: 객체가 아니에요', 'pack.aliases': '{where}: 문자열 배열이어야 해요',
    'pack.mustObject': '{where}: 객체여야 해요', 'pack.noSprite': '{where}: 스프라이트 "{key}" 없음',
    'pack.unknownState': '{where}: 알 수 없는 상태', 'pack.unknownAction': '{where}: 알 수 없는 행동 종류',
    'pack.unknownEvent': '{where}: 알 수 없는 이벤트', 'pack.eventShape': '{where}: 배열 또는 객체여야 해요',
    'pack.unusable': '사용할 수 없어요 — {error}',

    // 에이전트에게 주는 직업별 지시 (시스템 프롬프트)
    'prompt.researcher': '당신은 이 파티의 리서처입니다. 자료를 조사하고, 출처를 밝혀 핵심을 요약하는 데 집중하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
    'prompt.analyst': '당신은 이 파티의 애널리스트입니다. 주어진 자료와 데이터를 분석해 인사이트와 근거를 정리하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
    'prompt.developer': '당신은 이 파티의 개발자입니다. 요청된 기능을 구현하고, 가능하면 직접 실행·테스트해서 확인하세요.',
    'prompt.custom': '당신은 이 파티의 {name}입니다. 그 역할에 맞게 요청을 처리하세요.',
    'prompt.writer': '당신은 이 파티의 라이터입니다. 읽기 쉬운 문서와 보고서를 작성하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
  },

  en: {
    'app.title': 'Otsukare Jimusho',
    'app.logoAlt': 'Otsukare Jimusho (Otukare! Jimusho)',

    'class.researcher': 'Researcher', 'class.analyst': 'Analyst', 'class.developer': 'Developer', 'class.writer': 'Writer',

    'status.offline': 'Off duty', 'status.booting': 'Clocking in', 'status.idle': 'Idle', 'status.working': 'Working', 'status.waiting': 'Needs you',

    'conn.connecting': 'Connecting…', 'conn.syncing': 'Syncing…', 'conn.lost': 'Disconnected — retrying…', 'conn.ok': 'Connected',

    'top.active': 'working', 'top.waiting': 'Needs you', 'top.reviews': 'To review', 'top.done': 'Done',
    'top.motionNormal': 'Motion: full', 'top.motionQuiet': 'Motion: minimal',
    'top.langSwitch': '한국어로 바꾸기',
    'top.map': '🗺 Map', 'top.mapLabel': 'Open map',
    'map.title': '🗺 Map', 'map.hint': 'Press Esc or click outside to close', 'map.placeholder': 'The map is being prepared.',

    'room.err.nameEmpty': 'Enter a room name', 'room.err.nameChars': 'Room names cannot contain line breaks or #',
    'room.err.nameTooLong': 'Room names can be up to {max} characters', 'room.err.nameTaken': "A room named '{name}' already exists",
    'room.err.rulesTooLong': 'Room rules can be up to {max} characters',
    'room.err.rulesFake': 'Rules cannot contain lines that look like an office header or divider (=== Room rules …)',
    'room.err.notFound': 'Room not found', 'room.err.deleted': 'This room was deleted. Restore it first',
    'room.err.lobbyRules': 'The lobby cannot have rules', 'room.err.lobbyFixed': 'The lobby cannot be deleted or restored',
    'room.err.noPrevRules': 'There are no previous rules to go back to',

    'scene.guildSpot': 'Hire an agent at the AI agent guild',
    'scene.hireHint': '🤝 Click to hire a teammate',
    'scene.empty': '🌾 Nobody on the field yet — hire a teammate at the guild',
    'guild.welcome': 'Welcome! Hire your first teammate.',
    'guild.waiting': '{names} {count, plural, one {is} other {are}} waiting for you!',
    'guild.working': 'Everyone is hard at work.',
    'guild.allOff': 'Everyone has clocked out. Sending a quest clocks them back in.',
    'guild.idle': 'Your teammates are waiting for the next quest.',

    'quest.pick': '📋 Pick a quest or send one',
    'quest.current': '📋 Quest: {text}',
    'quest.none': '📋 {name} — no active quest',
    'quest.meta': '⚔️ {tools} tool {tools, plural, one {call} other {calls}} · ⏱ {time}',
    'quest.hire': '＋ Hire agent',

    'tabs.label': 'Workspace', 'tabs.party': 'Party', 'tabs.order': 'Quest', 'tabs.results': 'Results', 'tabs.log': 'Log',
    'sel.first': 'Hire your first teammate', 'sel.firstSteps': 'Pick a teammate → send a quest → review results',
    'sel.waitingDefault': 'Please check the request', 'sel.idleDefault': 'Waiting for a new quest',
    'party.title': '🛡️ Agent party', 'party.queued': '{count} queued', 'party.hire': 'Hire agent',
    'party.fireMode': 'Fire', 'party.dismissMode': 'Clock out', 'party.fireSelected': 'Fire ({count})', 'party.fireAll': 'Fire all',
    'party.dismissSelected': 'Clock out ({count})', 'party.dismissAll': 'Clock out all', 'party.cancel': 'Cancel',
    'party.pickFire': 'Pick the agents to fire', 'party.pickDismiss': 'Pick the agents to clock out (clocked-in only)',
    'party.editX': 'Edit {name}', 'party.pick': 'Select {name}',
    'party.fireManyConfirm': 'Fire {count} agents? Their running sessions will also end.\n{names}',
    'party.fireManyCleanupConfirm': 'Also delete the worktree folders and branches of {count} agents?\n{names}\n\nBranches with unmerged commits are kept. Press Cancel to fire only.',
    'party.dismissManyConfirm': 'Clock out {count} agents? Work in progress will be stopped.\n{names}',
    'order.title': '📜 Quests & results', 'order.switch': 'Switch between quests and results',
    'order.pickAgent': 'Select an agent from the party.',
    'order.firstHint': 'Hire a teammate and give them their first quest.', 'order.firstHire': '＋ Hire first teammate',
    'order.label': 'Quest for {name}',
    'order.placeholder': 'Describe the goal and the result you want. e.g. Read the README and summarize how to run it.',
    'order.submit': '＋ Send quest', 'order.pending': 'Confirming…', 'order.retry': 'Check again',
    'order.terminal': 'Terminal', 'order.help': '⌘/Ctrl+Enter to send · drafts save automatically',
    'order.accepted': 'Quest accepted. If they are busy, it waits in the queue.',
    'order.waitingAck': 'Waiting for the server to confirm. Your draft is kept.',
    'order.draftSaved': 'Draft saved.',
    'order.draftUnsaved': "This browser can't save drafts. Copy your text before closing the window.",
    'req.elicitAria': 'Input request', 'req.elicitTitle': '📝 An external tool is requesting input',
    'req.checkTerminal': 'Check the request in the terminal.',
    'req.elicitHint': 'Enter the input in the terminal. Cancel sends Esc.',
    'req.elicitOpen': 'Answer in terminal', 'req.cancel': 'Cancel',
    'req.questionAria': 'Question', 'req.questionTitle': '❓ Please answer the question',
    'req.questionCheck': 'Check the question in the terminal.',
    'req.questionHint': 'Pick an option in the terminal. Skip sends Esc to skip the question.',
    'req.questionOpen': 'Answer in terminal', 'req.skip': 'Skip',
    'req.permAria': 'Confirmation request', 'req.permTitle': 'Your confirmation is needed',
    'req.permHint': 'Approve and Deny send Enter and Esc to the terminal. Review the request first.',
    'req.permOpen': 'View request', 'req.approve': 'Approve', 'req.deny': 'Deny',
    'req.trustAria': 'Folder trust', 'req.trustTitle': 'Trust this folder?', 'req.trustHint': 'Trust picks "Yes, I trust this folder" in the terminal. Don\'t trust exits Claude Code and the agent goes off duty.', 'req.trustYes': 'Trust and start', 'req.trustNo': 'Don\'t trust',
    'ctl.interrupt': 'Stop work', 'ctl.summon': 'Clock in', 'ctl.dismiss': 'Clock out', 'ctl.fire': 'Fire', 'ctl.edit': '✏️ Edit profile',
    'ctl.fireConfirm': 'Fire {name}? Their running session will also end.',
    'ctl.merge': '🔀 Merge work',
    'ctl.fireCleanupConfirm': 'Also delete the worktree folder and branch {branch}?\n{path}\n\nThe branch is kept if it has unmerged commits. Press Cancel to fire only and keep the folder and branch.',

    // worktree merge
    'merge.title': 'Merge work', 'merge.titleOf': '🔀 Merge {name}\'s work',
    'merge.target': 'Branch to merge into', 'merge.refresh': 'Refresh', 'merge.loading': 'Looking at the changes…',
    'merge.submit': 'Merge', 'merge.fireAfter': 'After merging, fire this teammate and clean up the worktree and branch',
    'merge.pickTarget': 'Pick a branch to merge into',
    'merge.branchMissing': 'Branch {branch} was not found. It may have been deleted or renamed.',
    'merge.commits': '{count} {count, plural, one {commit} other {commits}}', 'merge.files': '{count} {count, plural, one {file} other {files}}',
    'merge.behind': '({count} new {count, plural, one {commit} other {commits}} on {target} since then)',
    'merge.dirty': '{count} uncommitted {count, plural, one {change} other {changes}}.',
    'merge.commitDirty': 'Commit them first and include them in the merge',
    'merge.conflicts': '{count} {count, plural, one {file is} other {files are}} expected to conflict with {target}',
    'merge.conflictHint': 'If you hand this to {name}, {name} will merge the target branch into their own branch, resolve the conflicts and commit. Then merge again.',
    'merge.resolve': '🧙 Ask {name} to resolve conflicts', 'merge.resolveSent': 'Asked {name} to resolve the conflicts',
    'merge.clean': '✅ Merges cleanly with no conflicts',
    'merge.cleanCommitted': '✅ The committed part merges cleanly (uncommitted changes are checked while merging)',
    'merge.targetDirty': 'The folder where {target} is checked out has uncommitted changes, so it cannot be merged. Commit or clean them up first.\n{path}',
    'merge.nothing': 'There is no new work to merge into {target}.',
    'merge.commitList': 'Commits ({count})', 'merge.fileList': 'Changed files ({count})',
    'merge.intoCheckout': 'Runs git merge in the checked-out folder: {path}',
    'merge.intoRef': '{target} is not checked out anywhere. A merge commit is made on the branch only, without touching any working folder.',
    'merge.agentBusy': '{name} is working. You can merge once the work is done.',
    'merge.fireConfirm': 'After merging, fire {name} and delete the worktree and branch {branch}?',
    'merge.running': 'Merging into {target}…',
    'merge.done': '🔀 Merged {count} {count, plural, one {commit} other {commits}} into {target} ({commit})',
    'merge.commitMsg': "{name}'s work (auto-committed by Otukare! Jimusho)",
    'merge.mergeMsg': 'Merge {branch} into {target} ({name})',
    'merge.resolvePrompt': "Merging your working branch ({branch}) into '{target}' causes conflicts. Merge '{target}' into your current branch with git merge, resolve the conflicts while keeping the intent of both sides, and commit. Run the tests if you can, and briefly report what you resolved and how.",
    'mergeFail.conflict': 'The merge hit conflicts and was rolled back ({count} {count, plural, one {file} other {files}})',
    'mergeFail.targetDirty': 'The folder where {target} is checked out has uncommitted changes: {path}',
    'mergeFail.git': 'git error: {error}',
    'mergeFail.branchMissing': 'Branch {branch} was not found',
    'mergeFail.targetMissing': 'The target branch {target} was not found',
    'mergeFail.sameBranch': 'Cannot merge {branch} into itself',
    'mergeFail.dirty': 'There are uncommitted changes. Choose to commit them as well',
    'mergeFail.nothing': 'There are no new commits to merge into {target}',
    'task.tools': '{count} tool {count, plural, one {call} other {calls}}', 'task.todos': 'To-dos {done}/{total}',
    'task.summons': '🧚 {count} {count, plural, one {summon} other {summons}}',
    'task.running': 'In progress · {text}', 'task.workingDefault': 'Working', 'task.todoDefault': 'To-do',
    'task.summonsLeft': '🧚 {count} {count, plural, one {summon is} other {summons are}} still on a mission.',
    'queue.paused': '⏸️ Queue paused', 'queue.resume': 'Resume',
    'queue.pausedHint': 'No more quests were sent after: {reason}. Check the terminal, then resume.',
    'queue.title': 'Queue', 'queue.item': 'Accepted · waiting', 'queue.cancel': 'Cancel',
    'result.review': 'Needs review', 'result.done': 'Confirmed', 'result.interrupted': 'Interrupted',
    'result.replaced': 'Replaced by another instruction', 'result.failed': 'Run failed', 'result.ended': 'Run ended',
    'result.details': 'Summary and files',
    'result.noSummary': "The agent didn't send a summary. Check the results in the terminal.",
    'result.failedBecause': 'The run stopped: {reason}.',
    'result.filesHint': 'Edited files · links download the current file.',
    'result.noFiles': 'No edited files were recorded. Check the working folder for files created by commands.',
    'result.confirm': 'Confirm results · complete quest (+5 XP)', 'result.terminal': 'View terminal',
    'result.empty': 'When a run ends, its summary and edited files show up here.',
    'result.emptyNoAgent': 'When a run ends, its results show up here.',
    'result.title': '📜 Quest results', 'result.expandLabel': 'Expand the quest results', 'result.modalHint': 'Finished quests collect here',
    'review.title': '▤ To review', 'review.hint': 'Results waiting for review from every agent', 'review.count': '· {agents} agents · {count} items', 'review.items': '{count} items', 'review.empty': 'All results have been reviewed.',
    'log.title': '💬 Live log', 'log.expand': '⛶ Expand', 'log.expandLabel': 'Expand the log', 'log.expandTitle': 'Expand',
    'log.filter': 'Selected teammate only', 'log.aria': 'Activity log', 'log.new': 'New logs',
    'log.newCount': '{count} new {count, plural, one {log} other {logs}} ↓',
    'log.modalHint': 'New entries appear in real time', 'common.close': 'Close ✕',
    'log.clear': '🧹 Clear', 'log.clearLabel': 'Clear the log',
    'log.clearConfirm': 'Clear the entire live log?', 'log.clearAgentConfirm': "Clear {name}'s log entries?",

    'hero.hpUnknown': 'Context not measured yet', 'hero.hp': 'HP {hp}% ({used}% of context used)',
    'hero.title': '{name} ({cls}) — {status} · {hp}',
    'mon.task': '{monster} — Quest: {text}', 'mon.waiting': 'Waiting', 'mon.fighting': 'In progress',
    'mon.needsCheck': 'Your confirmation is needed', 'lane.booting': 'Getting ready…',
    'lane.queue': '{count} queued', 'lane.queuePaused': '{count} queued · paused',
    'summon.default': 'Summon',

    'hire.title': '🤝 Hire a new agent', 'hire.name': 'Name', 'hire.namePlaceholder': 'e.g. ResearchBot',
    'hire.editTitle': '✏️ Edit agent profile', 'hire.save': 'Save',
    'hire.editHint': 'The look changes right away; the job and instructions apply from the next clock-in.',
    'hire.class': 'Job', 'hire.role': 'Extra instructions', 'hire.optional': '(optional)',
    'hire.customJob': '＋ Create your own', 'hire.savedJobs': 'My jobs', 'hire.deleteJob': 'Delete job {name}',
    'hire.deleteJobConfirm': 'Remove the saved job "{name}" from the list? Teammates who already have it keep it.',
    'hire.jobName': 'Job name', 'hire.jobNamePlaceholder': 'e.g. Translator, QA lead, Planner',
    'hire.jobPrompt': 'Job instructions', 'hire.jobPromptPlaceholder': "e.g. You are this party's translator. Translate faithfully into natural English.",
    'hire.jobPromptHint': "Leave empty to start with \"You are this party's (job name)\".",
    'hire.saveJob': 'Save to my jobs for next time',
    'hire.presetPreview': 'Instructions the agent receives',
    'hire.character': 'Character', 'hire.characterHint': 'Pick any look you like — it does not depend on the job.',
    'hire.rolePlaceholder': 'e.g. Always answer in English and save results in the report/ folder.',
    'hire.cwd': 'Working folder', 'hire.worktree': 'Create a separate git worktree',
    'hire.worktreeHint': '(avoids conflicts when several agents edit the same repository)',
    'hire.cancel': 'Cancel', 'hire.submit': 'Hire',
    'dir.browse': '📁 Browse', 'dir.opening': 'Opening picker…', 'dir.title': 'Choose the agent working folder',

    'term.title': 'Terminal', 'term.titleOf': "{name}'s terminal",
    'term.hint': "What you type goes straight to the agent's terminal · Select, then Ctrl+C to copy · Ctrl+V to paste · Right-click to copy/paste",
    'term.copied': 'Copied', 'term.copyFail': "Couldn't copy", 'term.pasteFail': "Couldn't read the clipboard. Paste with Ctrl+V instead",
    'term.offline': '{name} is off duty. Clock them in first.',

    'toast.waitConn': 'Please wait for the connection. Your quest draft is kept.',
    'toast.waitConnInput': 'Please wait for the connection. Your input is kept.',
    'toast.offlineDraft': "You're disconnected. Your draft is kept.",
    'toast.hireNeedsConn': 'You can hire teammates once connected.',
    'toast.packLoad': "Couldn't load the asset pack ({status})",

    'action.readingOrder': 'Reading the instructions', 'action.planning': 'Planning the attack',
    'action.reviewing': 'Looking over the results', 'action.planRejected': 'Plan rejected — re-planning',
    'action.questionSkipped': 'Skipped the question', 'action.requestDenied': 'Denied the request',
    'action.failed': 'Failed: {error}', 'action.autoDenied': 'Auto-denied: {detail}',
    'action.compactingAuto': 'The conversation got long — tidying up memory', 'action.compacting': 'Tidying up memory',
    'action.afterCompact': 'Continuing with the tidied-up memory',
    'tool.read': 'Reading {file}', 'tool.glob': 'Looking for files ({pattern})',
    'tool.grep': 'Searching the code for "{pattern}"', 'tool.edit': 'Editing {file}',
    'tool.write': 'Writing {file}', 'tool.notebook': 'Editing a notebook',
    'tool.bash': 'Running: {cmd}', 'tool.webSearch': 'Web search: "{query}"',
    'tool.webFetch': 'Reading a web page ({url})', 'tool.delegate': 'Delegated to a summon: {desc}',
    'tool.ask': 'Waiting for an answer to a question', 'tool.plan': 'Waiting for plan approval',
    'tool.todo': 'Organizing the task plan', 'tool.mcp': 'Using external tool: {tool}', 'tool.other': 'Using {tool}',

    'wait.bootCheck': 'The terminal may need your confirmation (folder trust, etc.)',
    'wait.trustFolder': 'Do you trust this folder? Claude Code will be able to read, edit and run files in {cwd}.',
    'wait.allowRun': '{detail} — allow it to run?', 'wait.inputNeeded': 'Input needed',
    'wait.elicitation': 'An external tool is requesting input', 'wait.answerQuestion': 'Please answer the question',
    'wait.approvePlan': 'Review and approve the plan',

    'log.says': '{name}: {text}',
    'log.noCwd': "{name}'s working folder is missing: {cwd}", 'log.summonFail': 'Failed to summon {name}: {error}',
    'log.arrived': '{name} clocked in at the guild', 'log.left': '{name} clocked out',
    'log.crashed': "{name}'s process exited unexpectedly (exit code {code})",
    'log.queuePaused': "Paused {name}'s queue ({count} left): {reason}. Check, then resume.",
    'log.ready': '{name} is ready', 'log.readyResume': '{name} is ready (continuing the previous conversation)',
    'log.readyClear': '{name} is ready (new conversation)', 'log.readyFork': '{name} is ready (forked conversation)',
    'log.taskReceived': '{name} took on a quest: "{prompt}"',
    'log.interrupted': "{name}'s work was interrupted",
    'log.toolFailed': '{name}: {text} — failed ({error})',
    'log.needsApproval': '{name}: approval needed — {detail}',
    'log.autoDenied': '{name}: automatically denied — {detail}',
    'log.autoDeniedReason': '{name}: automatically denied — {detail} ({reason})',
    'log.elicitation': '{name}: an external tool requested input — {detail}',
    'log.elicitationResult': '{name}: external tool input {result}',
    'elicit.accept': 'submitted', 'elicit.decline': 'declined', 'elicit.cancel': 'cancelled', 'elicit.done': 'completed',
    'log.stalled': "{name}'s run stalled without a signal, so it was marked as interrupted",
    'log.commandNoTurn': '{name}: the command "{text}" finished without starting a run. Check the terminal for its output',
    'log.notStarted': '{name}: the quest "{text}" never started, so it was set back to idle. Please check the terminal',
    'log.compacted': '{name}: finished tidying up memory',
    'log.summoned': '{name} called a summon{suffix}', 'log.summonDone': "{name}'s summon finished its mission{suffix}",
    'log.todoDone': '{name}: to-do done — {subject} ({done}/{total})',
    'log.cwdChanged': '{name} moved to: {cwd}',
    'log.runDone': "{name}'s run is done. Please review the results.",
    'log.runFailed': "{name}'s run failed: {reason}",
    'log.approvedPlan': '{name}: plan approved', 'log.approvedRequest': '{name}: request approved',
    'log.trusted': '{name}: trusted the folder and is starting', 'log.notTrusted': '{name}: left because the folder was not trusted', 'log.trustManual': '{name}: could not find the trust option. Pick it in the terminal',
    'log.escQuestion': '{name}: skipped the question and stopped', 'log.escDeny': '{name}: denied the request and stopped',
    'log.stopped': "Stopped {name}'s work",
    'log.hired': 'Hired a new teammate: {name} ({cls})!', 'log.fired': '{name} left the party',
    'log.merged': "Merged {name}'s work into {target}! ({branch}, {count} {count, plural, one {commit} other {commits}} → {commit})",
    'log.mergeFailed': "Couldn't merge {name}'s work into {target}: {reason}",
    'log.wtCommitted': "Committed {name}'s uncommitted changes ({commit})",
    'log.resolveOrdered': 'Asked {name} to resolve the conflicts with {target}',
    'log.wtRemoved': "Cleaned up {name}'s worktree and branch {branch}",
    'log.wtBranchKept': "Removed {name}'s worktree but kept branch {branch} because it has unmerged commits",
    'log.wtRemoveFail': "Couldn't remove {name}'s worktree: {error}",
    'log.updated': "Updated {name}'s profile", 'log.updatedNextShift': "Updated {name}'s profile — the job and instructions apply from the next clock-in",
    'log.ordered': 'Sent a quest to {name}: "{text}"', 'log.orderedQueued': 'Queued a quest for {name}: "{text}"',
    'log.confirmed': "{name}'s results confirmed! +5 XP", 'log.queueResumed': "Resuming {name}'s queue",
    'pause.interrupted': 'work interrupted',
    'pause.notStarted': 'the quest never started',
    'stopFail.rate_limit': 'usage limit reached', 'stopFail.overloaded': 'server overloaded', 'stopFail.authentication_failed': 'authentication failed',
    'stopFail.oauth_org_not_allowed': 'organization access denied', 'stopFail.billing_error': 'billing error', 'stopFail.invalid_request': 'invalid request',
    'stopFail.model_not_found': 'model not found', 'stopFail.server_error': 'server error',
    'stopFail.max_output_tokens': 'output length limit exceeded', 'stopFail.unknown': 'unknown error',
    'sessionEnd.clear': 'Cleared the conversation and started fresh', 'sessionEnd.resume': 'Switching to another conversation',
    'sessionEnd.logout': 'Logged out — the session ended', 'sessionEnd.prompt_input_exit': 'Exited the session',
    'sessionEnd.other': 'The session ended',

    'err.nameRequired': 'Please enter a name', 'err.unknownClass': 'Unknown job',
    'err.jobNameRequired': 'Please enter a job name', 'err.unknownHero': 'That character is not in the current asset pack',
    'err.jobSave': 'Could not save the job list (30 at most)',
    'err.notDirectory': 'The working folder is not a directory', 'err.cwdPrepare': 'Failed to prepare the working folder: {error}',
    'err.pickFailed': "Couldn't open the folder picker. Please type the path instead. ({error})",
    'err.pickBusy': 'A folder picker is already open. Check your taskbar.',
    'err.agentNotFoundDraft': "Couldn't find that agent. Your draft is kept.",
    'err.orderInvalid': 'Check the quest text and request ID (max 20,000 characters).',
    'err.saveFailed': 'Saving failed. Your draft is kept — please try again.',
    'err.rewardSave': 'Saving the reward failed. Please try again.',
    'err.doneSave': 'The reward was saved, but saving the completion failed. Confirm again to finish without a duplicate reward.',
    'err.request': "Couldn't process the request. Check your input and try again.",
    'err.noWorktree': 'This teammate does not work in a separate worktree',
    'err.mergeBusy': '{name} is working, so merging is not possible right now. Try again once the work is done.',

    'console.listening': '🏰 Otsukare Jimusho: {url}',
    'console.pack': '🎨 Asset pack: {name} ({id}@{version})',
    'console.noPack': '⚠️ No usable asset pack. Check packs/quest-guild.',
    'console.readFail': 'Failed to read {file}:', 'console.saveFail': 'Failed to save {file}:',
    'console.hookError': 'Error handling hook:', 'console.statusError': 'Error handling status line:', 'console.messageError': 'Error handling message:',

    'pack.badPath': '{where}: invalid path "{src}"', 'pack.outside': '{where}: path outside the pack folder "{src}"',
    'pack.noFile': '{where}: file not found "{src}"', 'pack.stepsArray': '{where}: the step list must be an array',
    'pack.unknownDo': '{where}: unknown action "{value}"', 'pack.unknownMotion': '{where}: unknown motion "{value}"',
    'pack.unknownOp': '{where}: unknown monster op "{value}"', 'pack.unknownPose': '{where}: unknown pose "{value}"',
    'pack.badId': 'invalid pack id "{id}"', 'pack.noManifest': 'manifest.json not found: packs/{id}',
    'pack.parseFail': "couldn't parse manifest.json: {error}",
    'pack.contract': 'unsupported contract version {got} (required: {want})',
    'pack.idMismatch': 'manifest id "{got}" does not match the folder name "{id}"',
    'pack.emptySection': 'the "{section}" section is empty', 'pack.notObject': '{where}: not an object', 'pack.aliases': '{where}: must be an array of strings',
    'pack.mustObject': '{where}: must be an object', 'pack.noSprite': '{where}: sprite "{key}" not found',
    'pack.unknownState': '{where}: unknown state', 'pack.unknownAction': '{where}: unknown action kind',
    'pack.unknownEvent': '{where}: unknown event', 'pack.eventShape': '{where}: must be an array or an object',
    'pack.unusable': 'unusable — {error}',

    'prompt.researcher': "You are this party's researcher. Focus on investigating sources, citing them, and summarizing the key points. Leave your results as Markdown files in the working folder.",
    'prompt.analyst': "You are this party's analyst. Analyze the given material and data, and lay out the insights and the evidence behind them. Leave your results as Markdown files in the working folder.",
    'prompt.developer': "You are this party's developer. Implement the requested features and, when possible, run and test them yourself to verify.",
    'prompt.custom': "You are this party's {name}. Handle requests the way that role would.",
    'prompt.writer': "You are this party's writer. Write documents and reports that are easy to read. Leave your results as Markdown files in the working folder.",
  },
};

let current = 'en';

export const normalizeLang = (l) => {
  const s = String(l || '').toLowerCase();
  return LANGS.find((x) => s === x || s.startsWith(`${x}-`)) || null;
};
export const getLang = () => current;
export function setLang(l) {
  current = normalizeLang(l) || current;
  return current;
}

// 메시지 객체 만들기 (서버 → 화면)
export const m = (k, p) => (p ? { k, p } : { k });
export const isMsg = (v) => !!v && typeof v === 'object' && typeof v.k === 'string';
// 줄인 글: 길면 { c: 줄인 글, f: 원문 } — 보통은 c를 보여 주고, 원문 보기(실시간 로그 크게 보기)에서는 f를 보여 준다
export const CLIP_MAX = 4000; // 원문도 너무 길면 이만큼만 남긴다 (로그 300개가 메모리·전송에 부담되지 않게)
export function clip(s, n = 60) {
  if (s == null) return '';
  const full = String(s).trim();
  const c = full.replace(/\s+/g, ' ');
  if (c.length <= n) return c;
  return { c: c.slice(0, n - 1) + '…', f: full.length > CLIP_MAX ? full.slice(0, CLIP_MAX - 1) + '…' : full };
}
const isClip = (v) => !!v && typeof v === 'object' && typeof v.c === 'string' && typeof v.f === 'string';

// '{count, plural, one {…} other {…}}' 형태의 간단한 복수형과 '{name}' 치환을 지원한다
function format(str, params, lang, full) {
  return str.replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_, key, one, other) => (Number(params[key]) === 1 ? one : other))
    .replace(/\{(\w+)\}/g, (all, key) => (key in params ? tx(params[key], lang, full) : all));
}

// full: true면 clip()으로 줄인 값을 원문으로 보여 준다
export function t(key, params = {}, lang = current, full = false) {
  const str = DICT[lang]?.[key] ?? DICT.en[key] ?? DICT.ko[key];
  return str == null ? key : format(str, params || {}, lang, full);
}

// 화면에 보일 값: 메시지 객체 → 번역, 줄인 글 → 줄인 글(full이면 원문), 그 밖의 값 → 문자열
export function tx(v, lang = current, full = false) {
  if (v == null) return '';
  if (isMsg(v)) return t(v.k, v.p, lang, full);
  if (isClip(v)) return full ? v.f : v.c;
  return String(v);
}

// 팩 등 외부에서 온 다국어 값: 문자열 또는 { ko, en, ... }
export function loc(v, lang = current) {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v);
  return String(v[lang] ?? v.en ?? v.ko ?? Object.values(v)[0] ?? '');
}

export const hasKey = (key) => key in DICT.en;
export const dictKeys = (lang) => Object.keys(DICT[lang] || {});
