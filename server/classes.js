// 직업(클래스). 키는 에셋 팩 계약 키이기도 하다 (manifest heroes.<클래스 id>)
// 그림은 에셋 팩 manifest의 heroes.<클래스 id>가 정한다. defaultMonster: 첫 도구 사용 전 보여줄 몬스터 계약 키
// 이름과 에이전트에게 주는 직업 지시는 public/i18n.js의 class.<id>, prompt.<id>에 언어별로 있다
export const CLASSES = {
  researcher: { color: '#14b8a6', defaultMonster: 'investigation' },
  analyst: { color: '#8b5cf6', defaultMonster: 'investigation' },
  developer: { color: '#f59e0b', defaultMonster: 'implementation' },
  writer: { color: '#34d399', defaultMonster: 'documentation' },
};
