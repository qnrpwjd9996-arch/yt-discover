// 재생기는 카드 목록과 분리한다. 탭 변경이나 기기 간 맞추기로 목록을 다시 그려도 재생이 이어진다.
(function (root) {
  'use strict';

  function createQueue(initial = []) {
    const items = [];
    let current = null;
    function add(video) {
      if (!video?.id || current?.id === video.id || items.some(item => item.id === video.id)) return false;
      items.push(video);
      return true;
    }
    initial.forEach(add);
    function remove(id) {
      const index = items.findIndex(item => item.id === id);
      if (index >= 0) return items.splice(index, 1)[0];
    }
    function play(video) {
      remove(video.id);
      current = video;
    }
    function promote(id) {
      const item = remove(id);
      if (item) items.unshift(item);
    }
    return { items, add, remove, play, promote, get current() { return current; },
      close() { current = null; },
      snapshot() { return current ? [current, ...items] : items.slice(); }
    };
  }

  let apiReady;
  function youtube() {
    if (root.YT?.Player) return Promise.resolve(root.YT);
    if (!apiReady) apiReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const timer = setTimeout(fail, 15000);
      function fail() {
        clearTimeout(timer);
        script.remove();
        apiReady = null;
        reject(new Error('재생기를 불러오지 못했습니다.'));
      }
      root.onYouTubeIframeAPIReady = () => { clearTimeout(timer); resolve(root.YT); };
      script.onerror = fail;
      script.src = 'https://www.youtube.com/iframe_api';
      document.head.append(script);
    });
    return apiReady;
  }

  function mount({ key, onPlaying, isDemo }) {
    const $ = id => document.getElementById(id);
    const dialog = $('queueDialog');
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem(key) || '[]'); } catch { /* 빈 목록으로 시작 */ }
    let queue = createQueue(Array.isArray(saved) ? saved : []);
    let player, generation = 0;
    const buttons = new WeakMap();
    function paintButton(button) {
      const video = buttons.get(button);
      const queued = queue.items.some(item => item.id === video.id);
      const playing = queue.current?.id === video.id;
      button.textContent = playing ? '현재 영상' : queued ? '✓ 대기열' : '＋ 대기열';
      button.disabled = playing;
      button.setAttribute('aria-pressed', String(queued));
      button.title = queued ? '재생 대기열에서 빼기' : '재생 대기열 끝에 추가';
    }
    function action(text, fn) {
      const b = document.createElement('button');
      b.textContent = text;
      b.onclick = fn;
      return b;
    }
    function drawList() {
      const list = $('queueItems');
      list.replaceChildren();
      $('queueCurrent').textContent = queue.current ? '현재 영상 · ' + queue.current.title : '';
      $('queueStart').hidden = !queue.items.length;
      $('queueStart').textContent = queue.current ? '다음 영상 재생' : '첫 영상 재생';
      if (!queue.items.length) list.textContent = '영상 아래 ＋ 대기열을 누르면 여기에 모입니다.';
      queue.items.forEach((v, i) => {
        const li = document.createElement('li');
        li.append(action((i + 1) + '. ' + v.title, () => start(v)));
        if (i) li.append(action('맨 앞으로', () => { queue.promote(v.id); update(); }));
        li.append(action('빼기', () => { queue.remove(v.id); update(); }));
        list.append(li);
      });
    }
    function update() {
      $('queueOpen').textContent = '대기열 ' + queue.items.length;
      $('playNext').disabled = !queue.items.length;
      $('playerDock').hidden = !queue.current;
      document.body.classList.toggle('playing', !!queue.current);
      document.querySelectorAll('.enqueue').forEach(paintButton);
      if (dialog.open) drawList();
      if (!isDemo()) {
        try { localStorage.setItem(key, JSON.stringify(queue.snapshot())); }
        catch { $('queueOpen').textContent += ' · 저장 실패'; }
      }
    }
    function stop() {
      generation++;
      player?.destroy();
      player = null;
      $('playerHost').replaceChildren();
      queue.close();
      update();
    }
    function next() {
      if (queue.items.length) start(queue.items[0]);
      else stop();
    }
    async function start(v) {
      if (dialog.open) dialog.close();
      const token = ++generation;
      player?.destroy();
      player = null;
      queue.play(v);
      const host = $('playerHost'), target = document.createElement('div');
      host.replaceChildren(target);
      const label = $('nowPlaying');
      label.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(v.id);
      label.textContent = v.title;
      const message = $('playerMessage');
      message.textContent = '재생기 불러오는 중…';
      update();
      if (isDemo()) { message.textContent = '예시 영상입니다. 다음 버튼으로 대기열을 확인하세요.'; return; }
      let marked = false;
      const error = () => {
        if (token === generation) message.textContent = '재생할 수 없습니다. 제목을 눌러 YouTube에서 열어 보세요.';
      };
      try {
        const yt = await youtube();
        if (token !== generation) return;
        player = new yt.Player(target, {
          width: '100%', height: '100%', videoId: v.id,
          playerVars: { playsinline: 1, origin: location.origin },
          events: {
            onReady(event) {
              if (token !== generation) return;
              message.textContent = '';
              event.target.playVideo();
            },
            onAutoplayBlocked() {
              if (token === generation) message.textContent = '영상 안의 재생 버튼을 눌러 주세요.';
            },
            onError: error,
            onStateChange(event) {
              if (token !== generation) return;
              if (event.data === yt.PlayerState.ENDED) next();
              if (event.data === yt.PlayerState.PLAYING) {
                message.textContent = '';
                if (!marked) { marked = true; onPlaying(v); }
              }
            }
          }
        });
      } catch { error(); }
    }
    $('queueOpen').onclick = () => { drawList(); dialog.showModal(); };
    $('playNext').onclick = $('queueStart').onclick = next;
    $('playerClose').onclick = stop;
    update();
    return {
      playButton(v) {
        const button = action('', () => {
          if (queue.current?.id !== v.id || !player) start(v);
        });
        button.type = 'button';
        button.className = 'video-play';
        button.dataset.video = v.id;
        button.setAttribute('aria-label', v.title + ' 앱에서 재생');
        return button;
      },
      button(v) {
        const b = action('', () => {
          if (!queue.add(v)) queue.remove(v.id);
          update();
        });
        b.className = 'enqueue';
        buttons.set(b, v);
        paintButton(b);
        return b;
      },
      demo() { queue = createQueue(); stop(); }
    };
  }

  if (typeof module !== 'undefined') module.exports = { createQueue };
  else root.YTQueue = { mount };
})(typeof window !== 'undefined' ? window : this);
