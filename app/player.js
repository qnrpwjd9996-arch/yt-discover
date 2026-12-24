// YouTube의 범용 링크를 그대로 눌러야 iOS가 공식 앱으로 연결할 수 있다.
// 여기서 알 수 있는 것은 링크를 눌렀다는 사실뿐이다.
(function (root) {
  'use strict';

  function link(video, onOpen) {
    const a = document.createElement('a');
    a.className = 'video-play';
    a.dataset.video = video.id;
    a.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(video.id);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', video.title + ' · YouTube에서 열기');
    a.addEventListener('click', event => {
      if (!event.defaultPrevented) onOpen(video, a);
    });
    return a;
  }

  // 예전 기기별 대기열은 원래 저장소에 둔다. 자동으로 동기화 목록에 넣지 않는다.
  function previousQueue(saved) {
    const ids = new Set();
    return (Array.isArray(saved) ? saved : []).filter(v => {
      if (typeof v?.id !== 'string' || !v.id || ids.has(v.id)) return false;
      ids.add(v.id);
      return true;
    });
  }

  const api = { link, previousQueue };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.YTVideo = api;
})(typeof window !== 'undefined' ? window : this);
