(() => {
  const canonical = new URL('./', location.href).href;
  const native = document.getElementById('share-native');
  const status = document.getElementById('share-status');
  if (navigator.share) {
    native.hidden = false;
    native.addEventListener('click', async () => {
      try { await navigator.share({title:'빛의 건축 | Architecture of Light',text:'미디어파사드·미디어아트 공간 아카이브',url:canonical}); }
      catch (e) { if (e.name !== 'AbortError') status.textContent = '공유 메뉴를 열 수 없습니다. 주소를 복사해 주세요.'; }
    });
  }
  document.getElementById('share-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(canonical); status.textContent = '공식 주소를 복사했습니다.'; }
    catch { status.textContent = '위의 공식 주소를 선택해 복사해 주세요.'; }
  });
})();
