// YouTube Data API v3 호출(브라우저 전역 YTApi / Node module.exports).
// 응답은 cache에 저장해 같은 것을 다시 부르지 않고, 쓴 양(검색 횟수, 그 밖의 단위)을 태평양 시간 날짜별로 센다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTApi = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BASE = 'https://www.googleapis.com/youtube/v3/';
  const DAY = 86400000;
  const TTL = { channel: 7 * DAY, handle: 7 * DAY, sections: 7 * DAY, searchChannel: 30 * DAY, uploads: DAY, video: DAY, search: DAY, popular: 30 * 60e3 };
  // 2026-06-01부터 검색(search.list)은 하루 100회로 따로 세고 1만 단위에서 빠지지 않는다. 나머지 요청은 하루 1만 단위(1회 1단위).
  const DAILY_QUOTA = 10000, DAILY_SEARCHES = 100;

  // 할당량은 태평양 시간 자정에 초기화된다.
  function pacificDate(ms) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(ms));
  }

  /** 저장된 사용량에서 오늘 것: { date, used(검색을 뺀 단위), searches(검색 횟수), full(YouTube가 검색 한도를 다 썼다고 답함) } */
  function usageToday(u, ms) {
    const date = pacificDate(ms);
    if (!u || u.date !== date) return { date, used: 0, searches: 0, full: false };
    // 예전 저장본은 검색 1회를 100단위로 더해 두었다
    if (u.searches == null) return { date, used: u.used % 100, searches: Math.min(DAILY_SEARCHES, Math.floor(u.used / 100)), full: false };
    return { date, used: u.used, searches: u.searches, full: !!u.full };
  }

  class ApiError extends Error {
    constructor(message, reason, status) { super(message); this.reason = reason; this.status = status; }
  }

  function explain(status, body, path) {
    const err = (body && body.error) || {};
    // 새 형식(details[].reason, 예: API_KEY_HTTP_REFERRER_BLOCKED)이 옛 형식(errors[].reason, 예: forbidden)보다 자세하다.
    const detail = (err.details || []).map(d => d && d.reason).filter(Boolean)[0] || '';
    const reason = detail || (err.errors && err.errors[0] && err.errors[0].reason) || '';
    const msg = String(err.message || '');
    if (status === 429 || /quota|rate_?limit|limitExceeded/i.test(reason)) {
      const about = msg + ' ' + JSON.stringify((err.details || []).map(d => d && d.metadata));
      const daily = /per ?day|\/d\//i.test(about) || /quotaExceeded|dailyLimit/i.test(reason);
      const reset = ' 한국 시간 오후 5시(여름에는 4시)에 다시 채워집니다.';
      if (!daily) return new ApiError('짧은 시간에 요청이 몰려 YouTube가 잠시 막았습니다. 1분쯤 뒤에 다시 해 주세요.', 'rateLimit', status);
      if (path === 'search') return new ApiError('오늘 쓸 수 있는 YouTube 검색 ' + DAILY_SEARCHES + '회를 다 썼습니다.' + reset, 'searchQuota', status);
      return new ApiError('오늘 쓸 수 있는 YouTube API 할당량을 다 썼습니다.' + reset, 'quotaExceeded', status);
    }
    if (/API_KEY_INVALID|keyInvalid/i.test(reason) || /API key not valid/i.test(msg)) return new ApiError('API 키가 올바르지 않습니다. 복사한 키를 다시 확인해 주세요.', 'keyInvalid', status);
    if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason) || /has not been used|is disabled/i.test(msg)) return new ApiError('이 키의 Google Cloud 프로젝트에서 「YouTube Data API v3」를 사용 설정해 주세요.', 'accessNotConfigured', status);
    if (/REFERRER_BLOCKED/i.test(reason) || (!detail && /referer .*blocked/i.test(msg))) return new ApiError('키의 웹사이트 제한에 이 주소가 없습니다. 설정 창에 나온 주소를 키의 「웹사이트 제한사항」에 넣어 주세요. 방금 바꿨다면 5분쯤 뒤에 다시 해 보세요.', 'referrerBlocked', status);
    if (/SERVICE_BLOCKED/i.test(reason)) return new ApiError('키의 「API 제한사항」에 YouTube Data API v3가 없습니다. 키 설정에서 추가해 주세요.', 'serviceBlocked', status);
    if (/API_KEY_.*BLOCKED|forbidden/i.test(reason)) return new ApiError('이 키로는 YouTube Data API를 쓸 수 없습니다(키 제한 설정 확인, 사유: ' + reason + ').', reason, status);
    // 모르는 오류: Google 문구와 원인 코드를 그대로 보여 준다(원인 짚기용)
    return new ApiError('YouTube API 오류(' + status + '): ' + (msg || '알 수 없음') + (reason ? ' [' + reason + ']' : ''), reason || 'unknown', status);
  }

  const thumbOf = sn => { const t = (sn && sn.thumbnails) || {}; return (t.medium || t.high || t.default || {}).url || ''; };

  function normChannel(it) {
    const sn = it.snippet || {}, st = it.statistics || {}, cd = it.contentDetails || {};
    return {
      id: it.id, title: sn.title || '', handle: sn.customUrl || '', thumb: thumbOf(sn), description: sn.description || '',
      subs: st.hiddenSubscriberCount ? null : +st.subscriberCount || 0, hiddenSubs: !!st.hiddenSubscriberCount,
      videoCount: +st.videoCount || 0, viewCount: +st.viewCount || 0,
      uploads: (cd.relatedPlaylists && cd.relatedPlaylists.uploads) || ('UU' + String(it.id).slice(2)),
    };
  }

  // 재료 목록과 분량을 모두 확인하고, 설명 원문 대신 판정 결과만 저장한다.
  function hasRecipeDetails(text) {
    if (!/(?:^|\n)[^a-z가-힣\n]{0,8}(?:재료|양념|ingredients?\b)/i.test(text)) return false;
    const amounts = text.match(/\d+(?:[./]\d+)?\s*(?:큰술|작은술|스푼|꼬집|컵|그램|숟가락|tbsp\b|tsp\b|cups?\b|kg\b|g\b|ml\b)/gi);
    return !!amounts && amounts.length >= 2 && /(?:큰술|작은술|스푼|숟가락|꼬집|밀가루|설탕|소금|간장|양념|식용유|계란|달걀|\bingredients?\b)/i.test(text);
  }

  function normVideo(it) {
    const sn = it.snippet || {}, st = it.statistics || {}, cd = it.contentDetails || {};
    return {
      id: it.id, title: sn.title || '', channelId: sn.channelId || '', channelTitle: sn.channelTitle || '', categoryId: sn.categoryId || '', thumb: thumbOf(sn),
      ...(hasRecipeDetails(sn.description || '') ? { recipeDetails: true } : {}),
      // 자동 배포 음원 표시만 저장하며 설명 원문은 보관하지 않는다.
      ...(/^\s*Provided to YouTube by\s/i.test(sn.description) && /Auto-generated by YouTube\.?\s*$/i.test(sn.description) ? { autoAudio: true } : {}),
      publishedAt: Date.parse(sn.publishedAt) || 0, duration: cd.duration || '',
      views: st.viewCount == null ? null : +st.viewCount, likes: st.likeCount == null ? null : +st.likeCount,
      comments: st.commentCount == null ? null : +st.commentCount,
    };
  }

  /**
   * opts: { key, fetch, cache:{get(k)→Promise<{v,t}|undefined>, set(k,{v,t})→Promise}, usage:{get()→{date,used,searches,full}, set(u)}, now() }
   */
  function makeClient(opts) {
    const key = String(opts.key || '').trim();
    const fetchFn = opts.fetch || (typeof fetch !== 'undefined' ? fetch.bind(null) : null);
    const cache = opts.cache || memoryCache();
    const usage = opts.usage || memoryUsage();
    const now = opts.now || (() => Date.now());
    if (!key) throw new ApiError('API 키를 먼저 넣어 주세요.', 'noKey', 0);

    function spend(path) {
      const u = usageToday(usage.get(), now());
      if (path === 'search') u.searches++; else u.used++;
      usage.set(u);
    }

    async function call(path, params) {
      const q = new URLSearchParams(Object.assign({}, params, { key }));
      spend(path); // 실패한 요청도 할당량을 쓴다
      // 키의 웹사이트 제한은 경로(/yt-discover/*)까지 본다. 브라우저 기본값은 사이트 이름만 보내므로 전체 주소를 보낸다.
      const res = await fetchFn(BASE + path + '?' + q.toString(), { referrerPolicy: 'no-referrer-when-downgrade' });
      let body = null;
      try { body = await res.json(); } catch (_) { body = null; }
      if (!res.ok) {
        const e = explain(res.status, body, path); e.raw = body; e.path = path;
        if (e.reason === 'searchQuota') usage.set(Object.assign(usageToday(usage.get(), now()), { full: true }));
        throw e;
      } // raw: 원인 짚기용 원문(키는 들어 있지 않음)
      return body || {};
    }

    async function cached(k, ttl, load) {
      const hit = await cache.get(k);
      if (hit && now() - hit.t < ttl) return hit.v;
      const v = await load();
      await cache.set(k, { v, t: now() });
      return v;
    }

    async function channelsByIds(ids) {
      const uniq = [...new Set(ids.filter(Boolean))];
      const out = new Map(), need = [];
      for (const id of uniq) {
        const hit = await cache.get('c:' + id);
        if (hit && now() - hit.t < TTL.channel) { if (hit.v) out.set(id, hit.v); } else need.push(id);
      }
      for (let i = 0; i < need.length; i += 50) {
        const part = need.slice(i, i + 50);
        const body = await call('channels', { part: 'snippet,statistics,contentDetails', id: part.join(','), maxResults: 50 });
        const got = new Map((body.items || []).map(it => [it.id, normChannel(it)]));
        for (const id of part) { const v = got.get(id) || null; await cache.set('c:' + id, { v, t: now() }); if (v) out.set(id, v); }
      }
      return uniq.map(id => out.get(id)).filter(Boolean);
    }

    function channelByHandle(handle) {
      const h = String(handle).replace(/^@/, '').toLowerCase();
      return cached('h:' + h, TTL.handle, async () => {
        const body = await call('channels', { part: 'snippet,statistics,contentDetails', forHandle: '@' + h });
        const it = (body.items || [])[0];
        if (!it) return null;
        const v = normChannel(it);
        await cache.set('c:' + v.id, { v, t: now() });
        return v;
      });
    }

    async function manualSearch(type, query) {
      const q = query.trim();
      if (!q) return [];
      if (type === 'channel' && q.startsWith('@')) {
        const channel = await channelByHandle(q);
        return channel ? [{ channel }] : [];
      }
      const ids = await cached('manual:' + type + ':' + q.toLowerCase(), TTL.search, async () => {
        const body = await call('search', { part: 'snippet', type, q, maxResults: 20, order: 'relevance', relevanceLanguage: 'ko' });
        return (body.items || []).map(item => item.id && item.id[type + 'Id']).filter(Boolean);
      });
      if (type === 'channel') return (await channelsByIds(ids)).map(channel => ({ channel }));
      const found = await videos(ids);
      const channels = await channelsByIds(found.map(v => v.channelId));
      const byId = new Map(channels.map(ch => [ch.id, ch]));
      return found.filter(v => byId.has(v.channelId)).map(video => ({ video, channel: byId.get(video.channelId) }));
    }

    function searchChannel(name) {
      return cached('sc:' + name.trim().toLowerCase(), TTL.searchChannel, async () => {
        const body = await call('search', { part: 'snippet', type: 'channel', q: name, maxResults: 1, regionCode: 'KR', relevanceLanguage: 'ko' });
        const it = (body.items || [])[0];
        return it ? { id: it.snippet.channelId || (it.id && it.id.channelId), title: it.snippet.channelTitle || it.snippet.title, thumb: thumbOf(it.snippet) } : null;
      });
    }

    function uploads(playlistId, max) {
      return cached('u:' + playlistId + ':' + max, TTL.uploads, async () => {
        try {
          const body = await call('playlistItems', { part: 'snippet', playlistId, maxResults: max });
          return (body.items || []).map(it => ({
            videoId: it.snippet && it.snippet.resourceId && it.snippet.resourceId.videoId,
            title: (it.snippet && it.snippet.title) || '', description: (it.snippet && it.snippet.description) || '',
            publishedAt: Date.parse(it.snippet && it.snippet.publishedAt) || 0,
          })).filter(x => x.videoId);
        } catch (e) {
          if (e.status === 404) return []; // 영상이 없는 채널
          throw e;
        }
      });
    }

    // 저장된 응답이면 measuredAt(실제로 잰 시각)으로 알 수 있다. o.fresh면 저장된 것을 쓰지 않고 새로 받는다.
    async function videos(ids, o) {
      const uniq = [...new Set(ids.filter(Boolean))];
      const out = new Map(), need = [];
      for (const id of uniq) {
        const hit = await cache.get('v:' + id);
        if (!(o && o.fresh) && hit && now() - hit.t < TTL.video) { if (hit.v) out.set(id, Object.assign({}, hit.v, { measuredAt: hit.t })); } else need.push(id);
      }
      for (let i = 0; i < need.length; i += 50) {
        const part = need.slice(i, i + 50);
        const body = await call('videos', { part: 'snippet,statistics,contentDetails', id: part.join(','), maxResults: 50 });
        const got = new Map((body.items || []).map(it => [it.id, normVideo(it)]));
        for (const id of part) {
          const v = got.get(id) || null, t = now();
          await cache.set('v:' + id, { v, t }); if (v) out.set(id, Object.assign({}, v, { measuredAt: t }));
        }
      }
      return uniq.map(id => out.get(id)).filter(Boolean);
    }

    function sections(channelId) {
      return cached('s:' + channelId, TTL.sections, async () => {
        const body = await call('channelSections', { part: 'contentDetails', channelId });
        const ids = [];
        for (const it of body.items || []) for (const c of (it.contentDetails && it.contentDetails.channels) || []) ids.push(c);
        return [...new Set(ids)];
      });
    }

    function searchVideoPage(q, o) {
      const p = o || {};
      const day = String(p.publishedAfter || '').slice(0, 10);
      const order = p.order || 'viewCount'; // viewCount·relevance·date
      return cached('svp:' + (p.pageToken || '') + ':' + q + ':' + (p.videoDuration || '') + ':' + day + (order === 'viewCount' ? '' : ':' + order) + (p.publishedBefore ? ':~' + p.publishedBefore.slice(0, 10) : ''), TTL.search, async () => {
        const params = { part: 'snippet', type: 'video', q, order, regionCode: 'KR', relevanceLanguage: 'ko', maxResults: 25 };
        if (p.publishedAfter) params.publishedAfter = p.publishedAfter;
        if (p.publishedBefore) params.publishedBefore = p.publishedBefore;
        if (p.pageToken) params.pageToken = p.pageToken;
        if (p.videoDuration) params.videoDuration = p.videoDuration;
        const body = await call('search', params);
        const list = (body.items || []).map(it => ({ videoId: it.id && it.id.videoId, channelId: it.snippet.channelId, channelTitle: it.snippet.channelTitle }))
          .filter(x => x.channelId);
        return { list, next: body.nextPageToken || null };
      });
    }

    // 인기 영상을 쪽(page) 단위로 받는다. 쪽마다 30분 저장, 다음 쪽 표(nextPageToken)도 함께 저장.
    //  chart: YouTube 한국 인기 차트(쪽당 1단위, 최대 4쪽 200개). 분야가 차트를 지원하지 않으면 빈 목록.
    //  hours: 최근 N시간 안에 올라온 영상 중 조회수 순(쪽마다 검색 1회 + 영상 정보 1단위). 조회수는 새로 받는다.
    //  q: 검색어(내 분야). 검색 방식에서만 쓴다.
    //  since: 이 시각 이전에 저장한 쪽은 쓰지 않고 새로 받는다(「새로 받기」).
    async function popularPage(mode, categoryId, page, q, since) {
      const k = 'pop:' + mode + ':' + (categoryId || '') + ':' + (q || '') + ':' + page;
      const hit = await cache.get(k);
      if (hit && now() - hit.t < TTL.popular && hit.t >= (since || 0)) return Object.assign({ t: hit.t }, hit.v);
      let token = '';
      if (page > 0) { const prev = await popularPage(mode, categoryId, page - 1, q, since); if (!prev.next) return { list: [], next: '', t: prev.t }; token = prev.next; }
      let v;
      if (mode === 'chart') {
        const params = { part: 'snippet,statistics,contentDetails', chart: 'mostPopular', regionCode: 'KR', hl: 'ko', maxResults: 50 };
        if (categoryId) params.videoCategoryId = categoryId;
        if (token) params.pageToken = token;
        try {
          const body = await call('videos', params);
          v = { list: (body.items || []).map(normVideo), next: body.nextPageToken || '' };
        } catch (e) {
          if (e.status === 400 || e.status === 404) v = { list: [], next: '' }; // 한국에서 차트가 없는 분야
          else throw e;
        }
      } else {
        const params = { part: 'snippet', type: 'video', order: 'viewCount', regionCode: 'KR', relevanceLanguage: 'ko', maxResults: 50,
          publishedAfter: new Date(now() - (+mode) * 3600e3).toISOString() };
        if (categoryId) params.videoCategoryId = categoryId;
        if (q) params.q = q;
        if (token) params.pageToken = token;
        const body = await call('search', params);
        const ids = (body.items || []).map(it => it.id && it.id.videoId).filter(Boolean);
        let list = [];
        if (ids.length) {
          const vb = await call('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: 50 });
          const got = new Map((vb.items || []).map(it => [it.id, normVideo(it)]));
          list = ids.map(id => got.get(id)).filter(Boolean);
        }
        v = { list, next: body.nextPageToken || '' };
      }
      const t = now();
      await cache.set(k, { v, t });
      return Object.assign({ t }, v);
    }
    /** pages쪽까지 이어 붙인 목록, 더 있는지, 받은 시각(at: 가장 오래된 쪽). mode: 'chart' 또는 시간 수(문자열·숫자). */
    async function popularList(mode, categoryId, pages, q, since) {
      const out = []; let more = true, at = now();
      for (let i = 0; i < pages; i++) {
        const r = await popularPage(String(mode), categoryId, i, q, since);
        out.push(...r.list); at = Math.min(at, r.t);
        if (!r.next) { more = false; break; }
      }
      return { list: out, more, at };
    }
    const popular = async categoryId => (await popularList('chart', categoryId, 1)).list;
    const recentPopular = async (hours, categoryId) => (await popularList(hours, categoryId, 1)).list;

    const usedToday = () => usageToday(usage.get(), now()).used;
    const searchesToday = () => usageToday(usage.get(), now()).searches;

    return { searchVideoPage, channelsByIds, channelByHandle, manualSearch, searchChannel, uploads, videos, sections, searchVideos: async (q, o) => (await searchVideoPage(q, o)).list, popular, recentPopular, popularList, usedToday, searchesToday };
  }

  function memoryCache() {
    const m = new Map();
    return { get: async k => m.get(k), set: async (k, v) => { m.set(k, v); }, map: m };
  }
  function memoryUsage() { let u = null; return { get: () => u, set: v => { u = v; } }; }

  return { makeClient, ApiError, pacificDate, memoryCache, memoryUsage, usageToday, DAILY_QUOTA, DAILY_SEARCHES, normChannel, normVideo };
});
