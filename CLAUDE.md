# 빛의 건축: 작업 규칙

이 저장소는 여러 Claude 작업이 함께 고친다. 서로의 수정을 덮어쓰지 않도록 모든 작업이 아래 순서를 지킨다.

## 시작할 때
1. `git fetch origin` 뒤 `origin/source`에서 새 브랜치를 만든다. `source`와 `main`에서 직접 작업하지 않는다.
2. `git log --oneline -15 origin/source`와 아직 합쳐지지 않은 브랜치(`git branch -r --no-merged origin/source`)를 읽는다. 같은 파일을 고치는 브랜치가 있으면 그 위에서 이어 가거나 운영자에게 묻는다.

## 올리기 전
1. `npm test`와 `npm run build && npm run check`를 통과시킨다. 화면을 고쳤으면 `qa/`의 관련 브라우저 테스트도 돌린다.
2. `npm run before-push`를 돌린다. `origin/source`에 내 브랜치에 없는 커밋이 있으면 멈춘다. 그때는 합친 뒤(`git merge origin/source`) 1번부터 다시 한다. 충돌이 나면 상대의 수정을 지우지 않는다.
3. `source`에 올리면 사이트에 자동 배포된다. 운영자가 그 작업의 배포를 승인했을 때만 올린다. 강제 푸시(`--force`)는 하지 않는다.
4. 커밋 메시지 첫 줄에 무엇이 달라지는지 쓴다. `[collect]`를 넣으면 자료 수집도 돈다.

## 자료
- 기록을 지우지 않고 기존 주소를 바꾸지 않는다. 숨길 때는 `editorial/decisions/`의 결정 파일을 쓴다.
- 출처에 없는 값은 비워 둔다. 연구 값은 `editorial/research/`, 한국어 이름과 소개는 `editorial/korean/`에 넣는다.
- 사진은 권리와 저작자가 확인된 것만 쓴다. Commons 파일은 삭제 요청이 걸려 있는지도 본다.
- 소속기관이 운영하는 사이트로 읽힐 표현을 쓰지 않는다.
