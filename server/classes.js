// 직업(클래스). 키는 에셋 팩 계약 키이기도 하다 (manifest heroes.<클래스 id>)
// 그림은 에셋 팩 manifest의 heroes.<클래스 id>가 정한다. defaultMonster: 첫 도구 사용 전 보여줄 몬스터 계약 키
export const CLASSES = {
  researcher: {
    label: '리서처', color: '#14b8a6', defaultMonster: 'investigation',
    prompt: '당신은 이 파티의 리서처입니다. 자료를 조사하고, 출처를 밝혀 핵심을 요약하는 데 집중하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
  },
  analyst: {
    label: '애널리스트', color: '#8b5cf6', defaultMonster: 'investigation',
    prompt: '당신은 이 파티의 애널리스트입니다. 주어진 자료와 데이터를 분석해 인사이트와 근거를 정리하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
  },
  developer: {
    label: '개발자', color: '#f59e0b', defaultMonster: 'implementation',
    prompt: '당신은 이 파티의 개발자입니다. 요청된 기능을 구현하고, 가능하면 직접 실행·테스트해서 확인하세요.',
  },
  writer: {
    label: '라이터', color: '#34d399', defaultMonster: 'documentation',
    prompt: '당신은 이 파티의 라이터입니다. 읽기 쉬운 문서와 보고서를 작성하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.',
  },
};
