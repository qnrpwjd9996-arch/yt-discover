// YouTube Data API v3 호출(브라우저 전역 YTApi / Node module.exports).
// 응답은 cache에 저장해 같은 것을 다시 부르지 않고, 쓴 할당량(단위)을 태평양 시간 날짜별로 센다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTApi = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BASE = 'https://www.googleapis.com/youtube/v3/';
  const DAY = 86400000;
  const TTL = { channel: 7 * DAY, handle: 7 * DAY, sections: 7 * DAY, searchChannel: 30 * DAY, uploads: DAY, video: DAY, search: DAY };
  const DAILY_QUOTA = 10000;

  // 할당량은 태평양 시간 자정에 초기화된다.
  function pacificDate(ms) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(ms));
  }

  class ApiError extends Error {
    constructor(message, reason, status) { super(message); this.reason = reason; this.status = status; }
  }

  function explain(status, body) {
    const err = (body && body.error) || {};
    // 새 형식(details[].reason, 예: API_KEY_HTTP_REFERRER_BLOCKED)이 옛 형식(errors[].reason, 예: forbidden)보다 자세하다.
    const detail = (err.details || []).map(d => d && d.reason).filter(Boolean)[0] || '';
    const reason = detail || (err.errors && err.errors[0] && err.errors[0].reason) || '';
    const msg = String(err.message || '');
    if (/quota/i.test(reason)) return new ApiError('오늘 쓸 수 있는 YouTube API 할당량을 다 썼습니다. 한국 시간 오후 5시(여름에는 4시)에 다시 채워집니다.', 'quotaExceeded', status);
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

  function normVideo(it) {
    const sn = it.snippet || {}, st = it.statistics || {}, cd = it.contentDetails || {};
    return {
      id: it.id, title: sn.title || '', channelId: sn.channelId || '', thumb: thumbOf(sn),
      publishedAt: Date.parse(sn.publishedAt) || 0, duration: cd.duration || '',
      views: st.viewCount == null ? null : +st.viewCount, likes: st.likeCount == null ? null : +st.likeCount,
      comments: st.commentCount == null ? null : +st.commentCount,
    };
  }

  /**
   * opts: { key, fetch, cache:{get(k)→Promise<{v,t}|undefined>, set(k,{v,t})→Promise}, usage:{get()→{date,used}, set(u)}, now() }
   */
  function makeClient(opts) {
    const key = String(opts.key || '').trim();
    const fetchFn = opts.fetch || (typeof fetch !== 'undefined' ? fetch.bind(null) : null);
    const cache = opts.cache || memoryCache();
    const usage = opts.usage || memoryUsage();
    const now = opts.now || (() => Date.now());
    if (!key) throw new ApiError('API 키를 먼저 넣어 주세요.', 'noKey', 0);

    function spend(units) {
      const today = pacificDate(now());
      const u = usage.get();
      const used = (u && u.date === today ? u.used : 0) + units;
      usage.set({ date: today, used });
    }

    async function call(path, params, units) {
      const q = new URLSearchParams(Object.assign({}, params, { key }));
      spend(units); // 실패한 요청도 할당량을 쓴다
      // 키의 웹사이트 제한은 경로(/yt-discover/*)까지 본다. 브라우저 기본값은 사이트 이름만 보내므로 전체 주소를 보낸다.
      const res = await fetchFn(BASE + path + '?' + q.toString(), { referrerPolicy: 'no-referrer-when-downgrade' });
      let body = null;
      try { body = await res.json(); } catch (_) { body = null; }
      if (!res.ok) { const e = explain(res.status, body); e.raw = body; e.path = path; throw e; } // raw: 원인 짚기용 원문(키는 들어 있지 않음)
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
        const body = await call('channels', { part: 'snippet,statistics,contentDetails', id: part.join(','), maxResults: 50 }, 1);
        const got = new Map((body.items || []).map(it => [it.id, normChannel(it)]));
        for (const id of part) { const v = got.get(id) || null; await cache.set('c:' + id, { v, t: now() }); if (v) out.set(id, v); }
      }
      return uniq.map(id => out.get(id)).filter(Boolean);
    }

    function channelByHandle(handle) {
      const h = String(handle).replace(/^@/, '').toLowerCase();
      return cached('h:' + h, TTL.handle, async () => {
        const body = await call('channels', { part: 'snippet,statistics,contentDetails', forHandle: '@' + h }, 1);
        const it = (body.items || [])[0];
        if (!it) return null;
        const v = normChannel(it);
        await cache.set('c:' + v.id, { v, t: now() });
        return v;
      });
    }

    function searchChannel(name) {
      return cached('sc:' + name.trim().toLowerCase(), TTL.searchChannel, async () => {
        const body = await call('search', { part: 'snippet', type: 'channel', q: name, maxResults: 1, regionCode: 'KR', relevanceLanguage: 'ko' }, 100);
        const it = (body.items || [])[0];
        return it ? { id: it.snippet.channelId || (it.id && it.id.channelId), title: it.snippet.channelTitle || it.snippet.title, thumb: thumbOf(it.snippet) } : null;
      });
    }

    function uploads(playlistId, max) {
      return cached('u:' + playlistId + ':' + max, TTL.uploads, async () => {
        try {
          const body = await call('playlistItems', { part: 'snippet', playlistId, maxResults: max }, 1);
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

    async function videos(ids) {
      const uniq = [...new Set(ids.filter(Boolean))];
      const out = new Map(), need = [];
      for (const id of uniq) {
        const hit = await cache.get('v:' + id);
        if (hit && now() - hit.t < TTL.video) { if (hit.v) out.set(id, hit.v); } else need.push(id);
      }
      for (let i = 0; i < need.length; i += 50) {
        const part = need.slice(i, i + 50);
        const body = await call('videos', { part: 'snippet,statistics,contentDetails', id: part.join(','), maxResults: 50 }, 1);
        const got = new Map((body.items || []).map(it => [it.id, normVideo(it)]));
        for (const id of part) { const v = got.get(id) || null; await cache.set('v:' + id, { v, t: now() }); if (v) out.set(id, v); }
      }
      return uniq.map(id => out.get(id)).filter(Boolean);
    }

    function sections(channelId) {
      return cached('s:' + channelId, TTL.sections, async () => {
        const body = await call('channelSections', { part: 'contentDetails', channelId }, 1);
        const ids = [];
        for (const it of body.items || []) for (const c of (it.contentDetails && it.contentDetails.channels) || []) ids.push(c);
        return [...new Set(ids)];
      });
    }

    function searchVideos(q, o) {
      const p = o || {};
      const day = String(p.publishedAfter || '').slice(0, 10);
      return cached('sv:' + q + ':' + (p.videoDuration || '') + ':' + day, TTL.search, async () => {
        const params = { part: 'snippet', type: 'video', q, order: 'viewCount', regionCode: 'KR', relevanceLanguage: 'ko', maxResults: 25 };
        if (p.publishedAfter) params.publishedAfter = p.publishedAfter;
        if (p.videoDuration) params.videoDuration = p.videoDuration;
        const body = await call('search', params, 100);
        return (body.items || []).map(it => ({ videoId: it.id && it.id.videoId, channelId: it.snippet.channelId, channelTitle: it.snippet.channelTitle }))
          .filter(x => x.channelId);
      });
    }

    function usedToday() { const u = usage.get(); return u && u.date === pacificDate(now()) ? u.used : 0; }

    return { channelsByIds, channelByHandle, searchChannel, uploads, videos, sections, searchVideos, usedToday };
  }

  function memoryCache() {
    const m = new Map();
    return { get: async k => m.get(k), set: async (k, v) => { m.set(k, v); }, map: m };
  }
  function memoryUsage() { let u = null; return { get: () => u, set: v => { u = v; } }; }

  return { makeClient, ApiError, pacificDate, memoryCache, memoryUsage, DAILY_QUOTA, normChannel, normVideo };
});
