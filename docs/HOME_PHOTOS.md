# 홈 사진 승인

홈에는 `editorial/home-photos.json`에서 **사람이 승인한 사진만** 나옵니다. 자동 수집은 이 파일을 고치지 않으므로 다시 수집해도 결정이 유지됩니다.

1. 새 후보 추가: `node scripts/home-photos.mjs --data=<site-data 폴더>` (새 사진만 `pending`으로 추가)
2. 승인: `status`를 `approved`로 바꾸고 `approved_by`(사람 이름)와 `approved_at`(날짜)을 적습니다. 제외는 `rejected`입니다.
3. `source` 브랜치에 올리면 다음 배포부터 반영됩니다.

이름이나 날짜가 없거나 승인자가 AI로 적혀 있으면 빌드가 멈춥니다. 승인한 사진이 없으면 홈은 그래픽과 글만 보여줍니다.
카드와 상세 페이지의 사진 검수는 기존 `editorial/decisions/`를 그대로 씁니다.
