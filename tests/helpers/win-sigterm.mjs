// Windows 테스트 하네스 전용 미리 불러오기(--import): stdin이 닫히면 SIGTERM을 받은 것처럼 서버의 종료 처리를 돌린다.
//  왜: Windows에서 child.kill()(SIGTERM)은 신호 없이 TerminateProcess로 바로 끝내서, server/index.js의
//      process.on('SIGTERM', shutdown)(게시판 flushNow·퀘스트 저장·pty 정리)이 돌지 않는다.
//      macOS·Linux에서 하던 "SIGTERM 뒤 재시작" 테스트가 Windows에서 같은 경로를 타게 하려고 하네스가 stdin을 닫는다.
//  실제 앱에는 들어가지 않는다(서버 코드는 그대로, 하네스가 Windows에서만 node --import로 붙인다).
process.stdin.on('end', () => process.emit('SIGTERM'));
process.stdin.on('data', () => {});
process.stdin.resume();
