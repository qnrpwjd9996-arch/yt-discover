// 묻힌 명작 규칙(브라우저 전역 YTGems / Node module.exports).
// 올린 지 1년이 넘은 영상에서 다섯 편을 고르고, 발견한 영상의 조회수를 약 1주 간격으로 재어 꾸준히 느는 것을 찾는다.
// API 호출은 client에 맡긴다. 관측 기록(track)은 부르는 쪽이 저장한다.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./discover.js') : root.YTDiscover, node ? require('./taste.js') : root.YTTaste, node ? require('./explore.js') : root.YTExplore);
  if (node) module.exports = api; else root.YTGems = api;
})(typeof self !== 'undefined' ? self : this, function (D, T, E) {
  'use strict';

  const DAY = 86400000, YEAR = 365 * DAY;

  // 보는 재미: 주제와 상관없이 영상을 즐기는 방식. like는 제목에서 알아보는 말, q는 낯선 주제에 붙일 검색어.
  const FUNS = [
    { id: 'why', name: '차근차근 풀어 주는 재미', like: /해설|분석|원리|이유|원인|강의|어떻게|왜(?!곡)/, q: '원리' },
    { id: 'talk', name: '사람 이야기를 듣는 재미', like: /인터뷰|토크|대담|팟캐스트|interview|podcast/i, q: '인터뷰' },
    { id: 'deep', name: '깊이 파고드는 재미', like: /다큐|총정리|몰아보기|비하인드|documentary/i, q: '다큐' },
    { id: 'make', name: '만들고 고치는 과정을 보는 재미', like: /만들기|만드는|제작|과정|복원|수리/, q: '제작 과정' },
    { id: 'try', name: '직접 해 보는 재미', like: /실험|도전|챌린지|리뷰|후기|체험/, q: '실험' },
    { id: 'peak', name: '결정적인 장면을 보는 재미', like: /하이라이트|명장면|레전드|highlights?/i, q: '명장면' },
  ];
  // 낯선 주제: 누구의 취향 목록이 아니라 검색어로 잘 쓰이지 않는 소재 모음
  const ODD_TOPICS = ['시계', '철도', '곤충', '지도', '화석', '도자기', '항공기', '암호', '화학', '고대 문명', '종이접기', '등대', '제철소', '로봇',
    '심해', '미생물', '태풍', '문자', '다리 건설', '향수', '버섯', '광물', '인쇄', '매듭'];
  const SPANS = [[1, 3], [3, 6], [6, 10], [10, 22]]; // 올린 지 몇 년

  const titles = m => ((m.card && m.card.videos) || []).map(v => v.title || '').join('\n');
  /** 좋아하는 보는 재미(많이 나온 순). 채널·영상 하나를 한 번씩 세고 제외한 채널은 뺀다. */
  function favoriteFuns(state) {
    const n = new Map();
    const add = (text, d) => { for (const f of FUNS) if (f.like.test(text)) n.set(f.id, (n.get(f.id) || 0) + d); };
    for (const l of ['liked', 'subscribed']) Object.values(state[l] || {}).forEach(m => add(titles(m), 1));
    Object.values(state.likedV || {}).forEach(x => { if (x && x.on) add(x.title || '', 1); });
    Object.values(state.blocked || {}).forEach(m => add(titles(m), -1));
    return FUNS.filter(f => n.get(f.id) > 0).sort((a, b) => n.get(b.id) - n.get(a.id));
  }

  // ---- 조회수 관측 ----
  const GAP = 6.5 * DAY, KEEP_OBS = 3, MAX_TRACK = 200;
  const KEYS = ['id', 'title', 'channelId', 'channelTitle', 'categoryId', 'thumb', 'publishedAt', 'duration', 'views', 'likes'];
  /** 처음 발견한 영상을 기록에 넣는다. v.measuredAt은 실제로 잰 시각(저장된 응답이면 그때). */
  function remember(track, c, now) {
    const v = c.v;
    if (track[v.id] || v.views == null) return;
    track[v.id] = { v: Object.fromEntries(KEYS.map(k => [k, v[k]])), kind: c.kind, topic: c.topic, fun: c.fun, since: now, obs: [{ t: v.measuredAt || now, views: v.views }] };
  }
  const last = e => e.obs[e.obs.length - 1];
  /** 다시 잴 영상: 마지막 관측에서 약 7일이 지났고, 못 잰 것은 하루 뒤에 다시 */
  const due = (track, now) => Object.keys(track).filter(id => now - last(track[id]).t >= GAP && now - (track[id].tried || 0) >= DAY);
  /**
   * 다시 잴 때가 된 영상의 조회수를 50개씩 새로 받는다(50개당 1단위, 검색 안 씀).
   * 실패하면 거기서 멈추고 앞서 잰 기록은 그대로 둔다. 반환: { updated, failed(안내 글) }
   */
  async function refresh(client, track, now) {
    const ids = due(track, now);
    let updated = 0;
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      let got;
      try { got = new Map((await client.videos(part, { fresh: true })).map(v => [v.id, v])); }
      catch (e) { return { updated, failed: e.message || String(e) }; }
      for (const id of part) {
        const e = track[id], v = got.get(id), t = v && (v.measuredAt || now);
        if (!e) continue;
        // 지워졌거나 조회수가 숨겨졌거나 같은 저장 응답이면 새 관측이 아니다
        if (!v || v.views == null || t - last(e).t < GAP) { e.tried = now; continue; }
        e.obs = e.obs.concat({ t, views: v.views }).slice(-KEEP_OBS); delete e.tried;
        e.v.views = v.views; e.v.likes = v.likes; updated++;
      }
    }
    return { updated, failed: '' };
  }
  /**
   * 관측 2~3번의 증가. 세 번이면 꾸준한지 판정한다.
   * 꾸준함: 두 구간 모두 늘고(각 30회, 합 100회 이상), 하루 증가량이 서로 2배 안쪽이고, 합이 처음 조회수의 0.1% 이상.
   */
  function trend(obs) {
    if (!obs || obs.length < 2) return null;
    const o = obs.slice(-3), parts = o.slice(1).map((x, i) => ({ gain: x.views - o[i].views, days: (x.t - o[i].t) / DAY }));
    const total = o[o.length - 1].views - o[0].views, days = (o[o.length - 1].t - o[0].t) / DAY;
    const rates = parts.map(p => p.gain / p.days), enough = total >= 100 && parts.every(p => p.gain >= 30);
    const even = parts.length === 2 && Math.min(...rates) > 0 && Math.min(...rates) / Math.max(...rates) >= 0.5;
    const growth = total / Math.max(1, o[0].views);
    const steady = parts.length === 2 && enough && even && growth >= 0.001;
    // 순서: 하루에 늘어난 수와 하루 증가율을 함께(둘 다 로그)
    return { total, days, parts, steady, burst: parts.length === 2 && total >= 100 && !even, score: steady ? Math.log10(total / days) + Math.log10(1 + growth / days * 1000) : 0 };
  }
  const span = days => { const d = Math.round(days); return d % 7 ? d + '일' : d / 7 + '주'; };
  /** 카드에 붙일 근거. 예: 「2017년 영상 · 최근 2주 +4,900회 · 두 구간 연속 증가」 */
  function evidence(v, entry, now) {
    const out = [new Date(v.publishedAt).getFullYear() + '년 영상'], t = entry && trend(entry.obs);
    if (!t || t.total < 100) return out.concat('옛 영상 발굴').join(' · ');
    const at = last(entry).t, old = now - at > 8 * DAY; // 오래 열지 않았으면 「최근」이 아니다
    out.push((old ? new Date(at).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' }) + '까지 ' : '최근 ') + span(t.days) + ' +' + t.total.toLocaleString('ko-KR') + '회');
    if (t.steady) out.push('두 구간 연속 증가'); else if (t.burst) out.push('한 구간에 몰림');
    return out.join(' · ');
  }
  /** 더 볼 필요가 없는 기록 지우기: 본 영상·고른 채널·넉 달 동안 꾸준하지 않았던 것, 그리고 오래된 순으로 200개까지 */
  function prune(track, state, now, keep) {
    const hold = id => keep.has(id);
    for (const [id, e] of Object.entries(track)) {
      if (!hold(id) && (!E.fresh(state, e.v) || (now - e.since > 120 * DAY && !(trend(e.obs) || {}).steady))) delete track[id];
    }
    const ids = Object.keys(track).filter(id => !hold(id)).sort((a, b) => (trend(track[b].obs) || { score: 0 }).score - (trend(track[a].obs) || { score: 0 }).score || track[b].since - track[a].since);
    ids.slice(Math.max(0, MAX_TRACK - keep.size)).forEach(id => delete track[id]);
  }

  // ---- 다섯 편 고르기 ----
  const overlap = (a, words) => words.some(w => a.includes(w) || w.includes(a));
  /**
   * 익숙한 주제 2편 + 낯선 주제지만 보는 재미가 비슷한 2편 + 완전히 새로운 분야 1편. 채널은 모두 다르다.
   * 꾸준히 느는 기록이 있으면 검색 없이 먼저 쓰고, 검색이 막히면 남은 기록으로 채운다.
   * opts: { now, tasteQueries, model, index(묶음 번호), maxSearches(7), used(Set 영상 ID), recentChannels(Set),
   *         track(관측 기록), genreAt({ 분야: 마지막으로 보여 준 시각 }), onProgress }
   * 반환: { items:[{ v, kind:'near'|'start'|'fun'|'new', topic, fun }], found:[관측할 후보], stopped }
   */
  async function pickGems(client, state, opts) {
    const o = Object.assign({ now: Date.now(), tasteQueries: [], index: 0, maxSearches: 7, track: {}, genreAt: {} }, opts);
    const progress = o.onProgress || (() => {}), used = o.used || new Set(), recent = o.recentChannels || new Set();
    const taste = o.tasteQueries, chans = new Set(), found = [];
    let left = o.maxSearches, stopped = '';

    // 새 분야는 취향 점수와 상관없이 가장 오래 안 보여 준 것부터. 넘긴 분야를 싫어한다고 기억하지 않는다.
    const genres = D.GENRES.filter(g => !overlap(g, taste)).map((g, i, a) => [g, o.genreAt[g] || 0, (i - o.index + a.length * 1000) % a.length])
      .sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(x => x[0]);
    const nears = taste.length >= 2 ? taste : taste.concat(genres.slice(5));
    const odd = ODD_TOPICS.filter(t => !overlap(t, taste)), liked = favoriteFuns(state), funs = liked.length ? liked : FUNS;
    const topicOf = (kind, n) => kind === 'near' ? nears[(taste.length >= 2 ? o.index * 2 + n : n) % nears.length] :
      kind === 'fun' ? odd[(o.index * 2 + n) % odd.length] : genres[n % genres.length];
    const funOf = n => funs[(o.index * 2 + n) % funs.length];

    const base = v => E.fresh(state, v) && !used.has(v.id) && !chans.has(v.channelId) && o.now - v.publishedAt >= YEAR &&
      D.seconds(v.duration) > 0 && !D.isShort(v) && (v.views || 0) >= 100;
    // 낯선 주제 자리: 같은 재미가 제목에 드러나고, 익숙한 주제 낱말은 없어야 한다
    const fits = (kind, v, fun) => base(v) && (kind !== 'fun' || (!!fun && fun.like.test(v.title) && !taste.some(q => v.title.includes(q))));
    const rank = (kind, v, topic) => {
      const love = v.likes == null ? 0.5 : Math.min(1.5, (v.likes + 5) / (v.views + 200) / 0.025); // 본 사람 중 좋아요(평균 2.5% 기준)
      return love + (v.title.includes(topic) ? 1 : 0) - 0.2 * Math.max(0, Math.log10(v.views / 1e5)) // 이미 널리 알려진 것은 조금 뒤로(상한은 없음)
        + (kind === 'near' && o.model ? 0.5 * T.score(o.model, T.videoFeatures(v)) : 0) - (recent.has(v.channelId) ? 100 : 0);
    };
    const day = y => new Date(Math.floor(o.now / DAY) * DAY - y * YEAR).toISOString().slice(0, 10) + 'T00:00:00Z';

    async function search(slot, topic, fun) {
      if (stopped || left <= 0) return [];
      left--;
      const [a, b] = SPANS[(o.index + slot.no + slot.tries) % SPANS.length], q = topic + (fun ? ' ' + fun.q : '');
      progress('검색 중: ' + q + ' (' + (b > 20 ? a + '년 넘은' : a + '~' + b + '년 전') + ' 영상)');
      try {
        const page = await client.searchVideoPage(q, { order: 'relevance', publishedAfter: day(b), publishedBefore: day(a),
          videoDuration: fun ? undefined : (o.index + slot.no) % 2 ? 'long' : 'medium' });
        return await client.videos(page.list.map(x => x.videoId));
      } catch (e) { if (!D.isLimit(e)) throw e; stopped = e.message; return []; }
    }
    const label = (kind, topic) => kind === 'near' && !taste.includes(topic) ? 'start' : kind;
    const slots = ['near', 'fun', 'new', 'near', 'fun'].map((kind, no) => ({ kind, no, tries: 0, item: null }));
    const take = (slot, c) => { chans.add(c.v.channelId); slot.item = c; };
    const taken = () => slots.filter(s => s.item).map(s => s.item.topic);
    const known = (slot, steady) => {
      const best = Object.values(o.track).filter(e => (e.kind === 'start' ? 'near' : e.kind) === slot.kind && !taken().includes(e.topic) &&
        fits(slot.kind, e.v, FUNS.find(f => f.id === e.fun)) && (!steady || (trend(e.obs) || {}).steady))
        .sort((a, b) => steady ? trend(b.obs).score - trend(a.obs).score : rank(slot.kind, b.v, b.topic) - rank(slot.kind, a.v, a.topic))[0];
      if (best) take(slot, { v: best.v, kind: label(slot.kind, best.topic), topic: best.topic, fun: best.fun });
    };

    for (const s of slots) known(s, true); // 꾸준히 느는 영상 먼저
    const at = { near: 0, fun: 0, new: 0 };
    for (let round = 0; round < 3; round++) { // 모든 자리를 한 번씩 찾은 뒤, 빈 자리만 남은 검색으로 다시
      for (const s of slots.filter(x => !x.item)) {
        if (stopped || left <= 0) break;
        let n = at[s.kind]++, topic = topicOf(s.kind, n);
        for (let i = 0; i < 30 && taken().includes(topic); i++) { n = at[s.kind]++; topic = topicOf(s.kind, n); }
        const fun = s.kind === 'fun' ? funOf(n) : null;
        const list = (await search(s, topic, fun)).filter(v => fits(s.kind, v, fun)).sort((a, b) => rank(s.kind, b, topic) - rank(s.kind, a, topic));
        s.tries++;
        const cs = list.slice(0, 8).map(v => ({ v, kind: label(s.kind, topic), topic, fun: fun ? fun.id : undefined }));
        found.push(...cs); // 이번에 보여 주지 않는 후보도 조회수를 잰다
        if (cs.length) take(s, cs[0]);
      }
    }
    for (const s of slots) if (!s.item) known(s, false); // 못 채운 자리는 전에 찾아 둔 후보로
    const order = [0, 3, 1, 4, 2]; // 익숙한 주제 2 · 비슷한 재미 2 · 새 분야 1
    return { items: order.map(i => slots[i].item).filter(Boolean), found, stopped };
  }

  return { FUNS, ODD_TOPICS, favoriteFuns, remember, due, refresh, trend, evidence, prune, pickGems };
});
