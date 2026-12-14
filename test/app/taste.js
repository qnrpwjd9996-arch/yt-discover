// 앱 안 취향 학습: 👍 관심·구독함·👎 제외·눌러 본 영상에서 특징 점수를 만들고, 후보 순서를 바꾼다.
// 모델은 저장해 두지 않고 그때그때 상태(관심·제외 카드, 본 영상 특징)에서 다시 계산한다 → 👍를 취소하면 바로 빠진다.
(function (root) {
  'use strict';

  const CAT = { 1: '영화·애니', 2: '자동차', 10: '음악', 15: '동물', 17: '스포츠', 19: '여행', 20: '게임', 22: '인물·블로그',
    23: '코미디', 24: '엔터테인먼트', 25: '뉴스·정치', 26: '노하우·스타일', 27: '교육', 28: '과학기술' };
  const STOP = new Set(['영상', '오늘', '진짜', '그리고', '하는', '있는', '없는', '이번', '우리', '정말', '근데', '이거', '그냥', '대한', '하기',
    '모음', '공식', '최초', '역대', '라이브', '풀버전', 'shorts', 'short', 'the', 'and', 'for', 'with', 'official', 'video', 'live', 'full']);
  const W = { liked: 1, subscribed: 1.5, blocked: -1.5, likedV: 1, seen: 0.3 };
  const READY = 5; // 신호가 이만큼 모이면 순서에 반영

  function secondsOf(iso) {
    const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
    return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : 0;
  }
  function lenBucket(iso) {
    const s = secondsOf(iso);
    return !s ? '' : s <= 180 ? 'len:short' : s <= 1200 ? 'len:mid' : 'len:long';
  }
  function sizeBucket(subs) {
    if (subs == null) return '';
    return subs >= 1e6 ? 'size:1m' : subs >= 1e5 ? 'size:100k' : 'size:10k';
  }
  function keywords(text) {
    const out = [];
    for (const t of String(text || '').toLowerCase().split(/[^0-9a-z가-힣]+/)) {
      if (t.length < 2 || t.length > 12 || /^\d+$/.test(t) || STOP.has(t)) continue;
      if (!out.includes(t)) out.push(t);
    }
    return out;
  }

  /** 영상 하나의 특징 */
  function videoFeatures(v) {
    const f = new Set();
    if (v.channelId) f.add('ch:' + v.channelId);
    if (v.categoryId) f.add('cat:' + v.categoryId);
    const l = lenBucket(v.duration); if (l) f.add(l);
    keywords(v.title).slice(0, 8).forEach(k => f.add('kw:' + k));
    return [...f];
  }
  /** 채널 카드(채널 + 최근 영상)의 특징 */
  function cardFeatures(c) {
    const f = new Set();
    const ch = c.channel || {};
    if (c.id) f.add('ch:' + c.id);
    const s = sizeBucket(ch.hiddenSubs ? null : ch.subs); if (s) f.add(s);
    const kw = new Map();
    for (const v of c.videos || []) {
      if (v.categoryId) f.add('cat:' + v.categoryId);
      const l = lenBucket(v.duration); if (l) f.add(l);
      for (const k of keywords(v.title)) kw.set(k, (kw.get(k) || 0) + 1);
    }
    [...kw.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([k]) => f.add('kw:' + k));
    return [...f];
  }

  /**
   * 상태에서 취향 모델 만들기.
   * state: { liked:{id:{card}}, subscribed:{...}, blocked:{...}, seenF:[{f:[특징]}] }
   * 반환: { w: Map 특징→점수, signals, ready }
   */
  function build(state) {
    const w = new Map(), df = new Map(); // df: 그 특징이 나온 신호 수
    let signals = 0;
    const add = (feats, d) => { signals++; for (const f of feats) { w.set(f, (w.get(f) || 0) + d); df.set(f, (df.get(f) || 0) + 1); } };
    for (const [list, d] of [['liked', W.liked], ['subscribed', W.subscribed], ['blocked', W.blocked]]) {
      for (const m of Object.values(state[list] || {})) if (m && m.card) add(cardFeatures(m.card), d);
    }
    // 👍 영상: 채널은 빼고 영상 특징(분야·길이·제목 단어)만. 취소한 것(on:false)은 남겨 두되 세지 않는다
    for (const x of Object.values(state.likedV || {})) if (x && x.on && x.f) add(x.f.filter(f => !f.startsWith('ch:')), W.likedV);
    for (const s of state.seenF || []) if (s && s.f) add(s.f, W.seen);
    return { w, df, signals, ready: signals >= READY };
  }

  /**
   * 채널 찾기 검색어: 좋아한 채널·본 영상 제목에 자주 나온 단어(점수 2 이상, 신호 2개 이상에 나옴).
   * 👎 채널에 많이 나온 단어는 점수가 깎여 빠진다. 점수 높은 순으로 최대 n개.
   */
  function queries(model, n) {
    return [...model.w.entries()].filter(([f, w]) => f.startsWith('kw:') && w >= 2 && (model.df.get(f) || 0) >= 2)
      .sort((a, b) => b[1] - a[1]).slice(0, n == null ? 12 : n).map(([f]) => f.slice(3));
  }

  /** 점수: 특징 점수 합을 특징 수의 제곱근으로 나눔(특징이 많은 후보만 유리하지 않게) */
  function score(model, feats) {
    if (!feats.length) return 0;
    let s = 0;
    for (const f of feats) s += model.w.get(f) || 0;
    return s / Math.sqrt(feats.length);
  }

  /**
   * 원래 순서(base)에 취향을 섞는다. 10칸 중 explore(기본 3)칸은 원래 순서 그대로 둬서
   * 취향 밖 후보도 계속 보이게 한다(비슷한 것만 나오는 거품 방지).
   * featsOf(item) → 특징 배열
   */
  function blend(model, base, featsOf, explore) {
    const ex = explore == null ? 3 : explore;
    if (!model.ready || base.length < 2) return base.slice();
    const n = base.length;
    const ranked = base.map((it, i) => ({ it, i, k: score(model, featsOf(it)) - (i / n) * 1.5 }))
      .sort((a, b) => b.k - a.k).map(x => x.it);
    const used = new Set(), out = [];
    let bi = 0, ri = 0;
    for (let pos = 0; out.length < n; pos++) {
      const fromBase = pos % 10 >= 10 - ex;
      let it;
      if (fromBase) { while (bi < n && used.has(base[bi])) bi++; it = base[bi]; }
      else { while (ri < n && used.has(ranked[ri])) ri++; it = ranked[ri]; }
      if (it === undefined) { // 한쪽이 다 떨어지면 다른 쪽에서
        while (bi < n && used.has(base[bi])) bi++;
        while (ri < n && used.has(ranked[ri])) ri++;
        it = base[bi] !== undefined ? base[bi] : ranked[ri];
      }
      used.add(it); out.push(it);
    }
    return out;
  }

  /** 카드에 보여 줄 취향 이유: 점수 높은 특징 최대 2개(채널 자체·낮은 점수는 뺌) */
  function reasons(model, feats) {
    if (!model.ready) return [];
    // 제목 단어는 2번 이상 좋아했고, 거의 모든 신호에 나오는 흔한 단어(60% 넘게)가 아닐 때만. 분야·길이·규모를 먼저.
    const ok = f => !f.startsWith('kw:') || ((model.w.get(f) || 0) >= 2 && (model.df.get(f) || 0) <= model.signals * 0.6);
    const pri = f => f.startsWith('kw:') ? 0 : 1;
    return feats.filter(f => !f.startsWith('ch:') && ok(f)).map(f => [f, model.w.get(f) || 0]).filter(x => x[1] >= 1)
      .sort((a, b) => pri(b[0]) - pri(a[0]) || b[1] - a[1]).slice(0, 2).map(x => label(x[0]));
  }
  function label(f) {
    const [k, v] = [f.slice(0, f.indexOf(':')), f.slice(f.indexOf(':') + 1)];
    if (k === 'cat') return CAT[v] || '분야 ' + v;
    if (k === 'len') return { short: '짧은 영상', mid: '10~20분 영상', long: '긴 영상' }[v];
    if (k === 'size') return { '10k': '구독자 수만', '100k': '구독자 수십만', '1m': '구독자 100만+' }[v];
    if (k === 'kw') return '「' + v + '」';
    return f;
  }

  const api = { videoFeatures, cardFeatures, build, score, blend, reasons, label, keywords, queries, READY, WEIGHTS: W };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.YTTaste = api;
})(typeof self !== 'undefined' ? self : this);
