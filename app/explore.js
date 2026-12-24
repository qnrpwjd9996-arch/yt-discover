// 영상 발굴 규칙(브라우저 전역 YTExplore / Node module.exports).
//  ① 이 채널에서 유독 뜬 영상  ② 오늘의 발견 5편  ③ 이 영상에서 더 찾기
// API 호출은 client에 맡기고, 여기서는 화면이나 저장된 상태를 바꾸지 않는다.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./discover.js') : root.YTDiscover, node ? require('./taste.js') : root.YTTaste);
  if (node) module.exports = api; else root.YTExplore = api;
})(typeof self !== 'undefined' ? self : this, function (D, T) {
  'use strict';

  const DAY = 86400000;

  // 형식: 제목에 이 말이 있으면 그 형식으로 본다. q는 검색어.
  const FORMATS = [
    { q: '인터뷰', re: /인터뷰|interview/i }, { q: '다큐', re: /다큐멘터리|다큐|documentary/i },
    { q: '해설', re: /해설|분석/ }, { q: '리뷰', re: /리뷰|후기|review/i },
    { q: '토크', re: /팟캐스트|podcast|토크|대담/i }, { q: '강의', re: /강의|강좌|특강/ },
    { q: '브이로그', re: /브이로그|vlog/i }, { q: '하이라이트', re: /하이라이트|highlights?/i },
    { q: '실험', re: /실험|챌린지/ }, { q: '몰아보기', re: /몰아보기|총정리|요약/ },
  ];
  const formatsOf = v => FORMATS.filter(f => f.re.test(v.title || '')).map(f => f.q);

  // 새로 보여 줄 수 있는 영상: 고른 채널(관심·구독함·제외·이미 알아요)과 본 영상은 뺀다
  // q는 사용자가 직접 고른 검색어. 요리를 찾은 것이면 조리 영상도 보여 준다
  const fresh = (state, v, q) => !!v && !!v.channelId && !(D.wantsCooking(q) ? D.isMusicTrack(v) : D.excludeRecommendation(v)) && !D.markedChannel(state, v.channelId) && !(state.seen || {})[v.id] && !state.skipped?.[v.id]?.on && !state.later?.[v.id]?.on;

  // ---- ① 이 채널에서 유독 뜬 영상 ----
  const MIN_SAMPLE = 5, MAX_SAMPLE = 10;
  /**
   * 같은 채널의 비슷한 시기 영상과 견준 조회수 배수. 비교할 수 없으면 null.
   * 쇼츠와 일반 영상은 따로 견주고, 길이가 없는 것(실시간·예정)과 조회수 비공개는 뺀다.
   * 비슷한 시기: 올린 지 지난 시간이 4배 안쪽(조회수가 빨리 느는 첫 7일은 2배 안쪽)인 것 중 가까운 10개, 5개는 있어야 한다.
   */
  function lift(v, uploads, now) {
    const usable = x => x && x.views != null && x.publishedAt && now > x.publishedAt && D.seconds(x.duration) > 0;
    if (!usable(v)) return null;
    const age = now - v.publishedAt, span = Math.log(age < 7 * DAY ? 2 : 4);
    const gap = x => Math.abs(Math.log((now - x.publishedAt) / age));
    const base = (uploads || []).filter(x => usable(x) && x.id !== v.id && D.isShort(x) === D.isShort(v) && gap(x) <= span)
      .sort((a, b) => gap(a) - gap(b)).slice(0, MAX_SAMPLE);
    if (base.length < MIN_SAMPLE) return null;
    const views = base.map(x => x.views).sort((a, b) => a - b), h = views.length >> 1;
    const median = views.length % 2 ? views[h] : (views[h - 1] + views[h]) / 2;
    return median > 0 ? { x: v.views / median, median, n: base.length } : null;
  }
  const channelUploads = async (client, id) => client.videos((await client.uploads('UU' + id.slice(2), 50)).map(u => u.videoId));

  // 취향 검색어 2개마다 새 분야 1개를 끼운 목록에서 k번째부터 n개. 한 바퀴 돌면 검색 순서를 바꾼다.
  function liftTopics(taste, k, n) {
    const list = [];
    for (let t = 0, g = 0; t < taste.length || g < D.GENRES.length;) {
      for (let i = 0; i < 2 && t < taste.length; i++) list.push(taste[t++]);
      if (g < D.GENRES.length) list.push(D.GENRES[g++]);
    }
    const orders = ['relevance', 'date', 'viewCount'];
    return Array.from({ length: n }, (_, i) => ({ q: list[(k + i) % list.length], order: orders[Math.floor((k + i) / list.length) % orders.length] }));
  }

  /**
   * 유독 뜬 영상 찾기. 구독자 하한을 두지 않아 작은 채널도 나온다. 채널마다 가장 크게 뜬 한 편.
   * opts: { now, tasteQueries, index(검색어 위치), maxSearches, channels(검색 없이 함께 볼 채널 ID), exclude(Set 채널 ID),
   *         minLift(3), minViews(1000), maxChannels(40), onProgress }
   * 반환: { list:[영상+lift], index(다음 위치), stopped }
   */
  async function findLift(client, state, opts) {
    const o = Object.assign({ now: Date.now(), tasteQueries: [], index: 0, maxSearches: 3, minLift: 3, minViews: 1000, maxChannels: 40 }, opts);
    const progress = o.onProgress || (() => {}), skip = o.exclude || new Set();
    const found = new Set();
    let stopped = '', index = o.index;
    const after = new Date(o.now - 30 * DAY).toISOString().slice(0, 10) + 'T00:00:00Z';
    for (const t of liftTopics(o.tasteQueries, o.index, o.maxSearches)) {
      progress('검색 중: ' + t.q);
      try {
        (await client.searchVideoPage(t.q, { publishedAfter: after, order: t.order })).list.forEach(x => { if (!D.isTopicChannel(x.channelTitle)) found.add(x.channelId); });
        index++;
      } catch (e) { if (!D.isLimit(e)) throw e; stopped = e.message; break; }
    }
    (o.channels || []).forEach(id => found.add(id));
    const ids = [...found].filter(id => !skip.has(id) && !D.markedChannel(state, id)).slice(0, o.maxChannels);
    const list = [];
    const one = async id => {
      const ups = (await channelUploads(client, id)).filter(v => !D.excludeRecommendation(v));
      let best = null;
      for (const v of ups) {
        const age = o.now - v.publishedAt;
        if (!fresh(state, v) || (v.views || 0) < o.minViews || age < DAY || age > 365 * DAY) continue;
        const l = lift(v, ups, o.now);
        if (l && l.x >= o.minLift && (!best || l.x > best.lift.x)) best = Object.assign({}, v, { lift: l });
      }
      if (best) list.push(best);
    };
    for (let i = 0; i < ids.length; i += 6) { // 6개씩 함께 받는다(채널당 2단위)
      progress('채널 ' + Math.min(ids.length, i + 6) + '/' + ids.length + '개의 평소 조회수와 비교 중');
      const bad = (await Promise.allSettled(ids.slice(i, i + 6).map(one))).filter(r => r.status === 'rejected').map(r => r.reason);
      const other = bad.find(e => !D.isLimit(e));
      if (other) throw other;
      if (bad.length) { stopped = bad[0].message; break; }
    }
    return { list: list.sort((a, b) => b.lift.x - a.lift.x), index, stopped };
  }

  // ---- ② 오늘의 발견 5편 ----
  /**
   * 서로 다른 채널에서 취향 주제 2편 + 그 주제를 다른 형식으로 다룬 2편 + 새 분야 1편.
   * 취향 검색어가 모자라면 여러 분야로 채운다. 후보가 모자라면 찾은 것만 준다.
   * opts: { now, tasteQueries, model(취향 모델), index(묶음 번호), maxSearches(5), used(Set 앞 묶음 영상 ID),
   *         recentChannels(Set 앞 묶음 채널: 다른 후보가 있으면 피함), onProgress }
   * 반환: { items:[{ v, kind:'taste'|'start'|'form'|'new', topic, format }], stopped }
   */
  async function pickFive(client, state, opts) {
    const o = Object.assign({ now: Date.now(), tasteQueries: [], index: 0, maxSearches: 5 }, opts);
    const progress = o.onProgress || (() => {}), used = o.used || new Set(), recent = o.recentChannels || new Set();
    const chans = new Set(), ids = new Set();
    let left = o.maxSearches, stopped = '';
    const taste = o.tasteQueries, genres = D.GENRES.filter(g => !taste.includes(g));
    // 취향 검색어가 2개보다 적으면 묶음마다 다른 분야를 넣는다
    const genreAt = k => genres[k % genres.length];
    const topics = taste.length >= 2 ? taste : taste.concat(Array.from({ length: 4 }, (_, i) => genreAt(o.index * 5 + 1 + i)));
    const start = taste.length >= 2 ? o.index * 2 : 0;
    const order = taste.length >= 2 && Math.floor(start / taste.length) % 2 ? 'viewCount' : 'relevance';

    async function search(q) {
      if (stopped || left <= 0) return [];
      left--; progress('검색 중: ' + q);
      try {
        const page = await client.searchVideoPage(q, { order });
        return (await client.videos(page.list.map(x => x.videoId))).filter(v => fresh(state, v) && !used.has(v.id) && !D.isShort(v) && (v.views || 0) >= 1000);
      } catch (e) { if (!D.isLimit(e)) throw e; stopped = e.message; return []; }
    }
    function pick(list, topic, ok) {
      const rank = v => (o.model ? T.score(o.model, T.videoFeatures(v)) : 0) + 0.3 * Math.log10(v.views / 1000) +
        ((v.title || '').includes(topic) ? 1 : 0) - (recent.has(v.channelId) ? 100 : 0);
      const best = list.filter(v => !chans.has(v.channelId) && !ids.has(v.id) && (!ok || ok(v)))
        .map(v => [rank(v), v]).sort((a, b) => b[0] - a[0])[0];
      if (!best) return null;
      chans.add(best[1].channelId); ids.add(best[1].id);
      return best[1];
    }

    // 검색이 모자랄 때도 여러 갈래가 남도록 주제 2편 → 새 분야 → 다른 형식 순서로 찾는다
    const mains = [];
    for (let i = 0; mains.length < 2 && i < Math.min(4, topics.length); i++) {
      const topic = topics[(start + i) % topics.length], list = await search(topic), v = pick(list, topic);
      if (v) mains.push({ topic, list, item: { v, kind: taste.includes(topic) ? 'taste' : 'start', topic } });
    }
    let last = null;
    for (let i = 0; !last && i < 2; i++) {
      const topic = genreAt(o.index * 5 + i * 5), v = mains.some(m => m.topic === topic) ? null : pick(await search(topic), topic);
      if (v) last = { v, kind: 'new', topic };
    }
    const items = [];
    for (const [i, m] of mains.entries()) {
      const had = formatsOf(m.item.v);
      const other = v => { const f = formatsOf(v); return f.length > 0 && !f.some(x => had.includes(x)); };
      let v = pick(m.list, m.topic, other); // 이미 받은 결과에 다른 형식이 있으면 검색을 아낀다
      if (!v) {
        const choices = FORMATS.filter(f => !had.includes(f.q));
        v = pick(await search(m.topic + ' ' + choices[(o.index * 2 + i) % choices.length].q), m.topic, other);
      }
      items.push(m.item);
      if (v) items.push({ v, kind: 'form', topic: m.topic, format: formatsOf(v)[0] });
    }
    if (last) items.push(last);
    return { items, stopped };
  }

  /** 품질 지표: 뽑아 준 묶음들(log:[{ ids, chs }])에서 열어 본 수·좋아요 수·바로 앞 묶음과 겹친 채널 수 */
  function fiveStats(log, state) {
    const ids = [].concat(...log.map(b => b.ids));
    return { total: ids.length, opened: ids.filter(id => (state.seen || {})[id]).length,
      liked: ids.filter(id => ((state.likedV || {})[id] || {}).on).length,
      repeats: log.reduce((n, b, i) => n + (i ? b.chs.filter(c => log[i - 1].chs.includes(c)).length : 0), 0) };
  }

  // ---- ③ 이 영상에서 더 찾기 ----
  const VAGUE_CAT = ['22', '24']; // 인물·블로그, 엔터테인먼트: 검색어로 쓰기엔 너무 넓다
  /** 고를 단서: { topics:[검색어], formats:[검색어] }. 제목의 낱말에서 형식 말·회차·채널 이름을 뺀다. */
  function clues(v) {
    const topics = [], own = T.keywords(v.channelTitle);
    for (let k of T.keywords(v.title)) {
      for (const f of FORMATS) k = k.replace(f.re, '');
      const bare = k.replace(/(에서|에게|까지|부터|으로|를)$/, '').replace(/^(.{3,})을$/, '$1'); // 「마을」「가을」처럼 짧은 말의 「을」은 그대로
      if (bare.length >= 2) k = bare;
      if (k.length < 2 || own.includes(k) || /^(ep)?\d+(회|부|화|편|년|월|일|강|분|시간|탄)?$/.test(k)) continue;
      if (!topics.includes(k)) topics.push(k);
    }
    const out = topics.slice(0, 5), cat = v.categoryId && !VAGUE_CAT.includes(String(v.categoryId)) ? T.label('cat:' + v.categoryId) : '';
    if (cat && !/^분야 /.test(cat)) { const q = cat.replace(/·/g, ' '); if (!out.includes(q)) out.push(q); }
    return { topics: out, formats: formatsOf(v) };
  }
  /**
   * 고른 단서로 찾기. 원본 영상·원본 채널·이미 나온 영상은 빼고, 한 채널은 2편까지. 8편이 안 되면 다음 쪽까지 본다.
   * opts: { q, src:{ id, channelId }, token(다음 쪽), have:[이미 나온 영상], maxSearches(2), onProgress }
   * 반환: { list(새로 찾은 것), next, stopped }
   */
  async function moreFrom(client, state, opts) {
    const o = Object.assign({ have: [], maxSearches: 2 }, opts);
    const progress = o.onProgress || (() => {});
    const ids = new Set(o.have.map(v => v.id)), per = new Map(), list = [];
    o.have.forEach(v => per.set(v.channelId, (per.get(v.channelId) || 0) + 1));
    let next = o.token || null, stopped = '';
    for (let i = 0; i < o.maxSearches && list.length < 8 && (i === 0 || next); i++) {
      progress('검색 중: ' + o.q);
      try {
        const page = await client.searchVideoPage(o.q, { order: 'relevance', pageToken: next || undefined });
        const got = await client.videos(page.list.map(x => x.videoId));
        next = page.next || null; // 영상 정보까지 받은 뒤에 넘어가야 막혔을 때 이 쪽을 잃지 않는다
        for (const v of got) {
          const n = per.get(v.channelId) || 0;
          if (!fresh(state, v, o.q) || ids.has(v.id) || v.id === o.src.id || v.channelId === o.src.channelId || n >= 2) continue;
          ids.add(v.id); per.set(v.channelId, n + 1); list.push(v);
        }
      } catch (e) { if (!D.isLimit(e)) throw e; stopped = e.message; break; }
    }
    return { list, next, stopped };
  }

  function fitsLength(v, range) {
    if (!range) return true;
    const seconds = D.seconds(v.duration);
    if (!seconds) return false;
    return (seconds <= 300 ? 'short' : seconds <= 900 ? 'medium' : seconds <= 1800 ? 'long' : 'extended') === range;
  }

  // 최근 여섯 편에서 같은 주제가 반복되면 다음 묶음에서 우선순위를 낮춘다.
  function mixFeed(state, previous, groups) {
    const used = new Set(previous.map(item => item.v.id));
    const recent = previous.slice(-6);
    const channels = new Set(recent.map(item => item.v.channelId));
    const queue = [], result = [];
    for (const item of D.mergeRoundRobin(groups)) {
      if (!fresh(state, item.v) || used.has(item.v.id) || channels.has(item.v.channelId)) continue;
      used.add(item.v.id);
      channels.add(item.v.channelId);
      queue.push(item);
    }
    while (queue.length) {
      const topics = recent.slice(-6).map(item => item.topic).filter(Boolean);
      const index = queue.findIndex(item => !topics.includes(item.topic));
      const [item] = queue.splice(Math.max(0, index), 1);
      recent.push(item);
      result.push(item);
    }
    return result;
  }

  return { fitsLength, mixFeed, FORMATS, formatsOf, fresh, lift, liftTopics, findLift, pickFive, fiveStats, clues, moreFrom };
});
