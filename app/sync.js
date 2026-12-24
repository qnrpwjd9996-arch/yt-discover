// 기기 간 맞추기: 관심·제외·구독함·씨앗·본 영상·후보로 나온 채널을 사용자 GitHub 계정의 비밀 Gist 파일 하나로 맞춘다.
// API 키와 토큰은 절대 올리지 않는다(payload가 정해진 항목만 골라 담는다).
// 합치기 규칙: 채널마다 「마지막으로 바꾼 시각」이 늦은 쪽을 따른다. 취소도 시각으로 남아 다른 기기에서 되살아나지 않는다.
(function (root) {
  'use strict';

  const FILE = 'yt-discover-sync.json';
  const VERSION = 4; // 나중에 보기·넘긴 영상과 좋아요 카드
  const LISTS = ['liked', 'subscribed', 'blocked', 'known'];
  const MAX_SEEN = 5000, MAX_SEENF = 300, MAX_SHOWN = 1500, MAX_LIKEDV = 500;

  const seedKey = s => String(s.name || s.title || '').toLowerCase().replace(/\s+/g, '');
  const pick = (o, keys) => { const r = {}; for (const k of keys) if (o && o[k] !== undefined) r[k] = o[k]; return r; };

  // 열쇠 순서와 상관없이 같은 내용이면 같은 글
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }

  function slimMark(m) {
    const c = m.card || {};
    return { title: m.title || '', at: m.at || 0, card: {
      id: c.id, pool: c.pool, reasons: c.reasons || [],
      channel: pick(c.channel, ['id', 'title', 'handle', 'thumb', 'subs', 'hiddenSubs', 'videoCount']),
      videos: (c.videos || []).map(v => pick(v, ['id', 'title', 'channelId', 'categoryId', 'thumb', 'duration', 'publishedAt', 'views', 'comments'])),
    } };
  }

  // ---- 오늘 쓴 검색 횟수: { date(태평양 날짜), by:{기기 번호: 횟수}, full } ----
  // 같은 API 키를 여러 기기가 나눠 쓰므로 기기별 횟수를 따로 두고 더한다. 하루가 지나면 새 날짜가 이긴다.
  function mergeUse(a, b) {
    if (!a || !b) return a || b;
    if (a.date !== b.date) return a.date > b.date ? a : b;
    const by = Object.assign({}, a.by);
    for (const [d, n] of Object.entries(b.by || {})) by[d] = Math.max(by[d] || 0, n);
    const out = { date: a.date, by };
    if (a.full || b.full) out.full = true;
    return out;
  }
  /** 이 기기에서 오늘 쓴 것(u: { date, searches, full })을 더한 모습 */
  function addUse(use, device, u) {
    if (!u.searches && !u.full) return use;
    return mergeUse(use, Object.assign({ date: u.date, by: { [device]: u.searches } }, u.full ? { full: true } : {}));
  }
  /** 모든 기기가 그 날짜에 쓴 검색 횟수(max까지). YouTube가 다 썼다고 답했으면 max. */
  function countUse(use, date, max) {
    if (!use || use.date !== date) return 0;
    return use.full ? max : Math.min(max, Object.values(use.by || {}).reduce((n, x) => n + x, 0));
  }

  /** 상태에서 맞출 것만 뽑기 */
  function videoMarks(entries) {
    return Object.fromEntries(Object.entries(entries || {}).map(([id, item]) => {
      const mark = pick(item, ['on', 'at', 'title', 'f']);
      if (item.video) mark.video = pick(item.video, ['id', 'channelId', 'channelTitle', 'title', 'thumb', 'views', 'publishedAt', 'duration', 'categoryId']);
      return [id, mark];
    }));
  }

  function payload(state) {
    const p = { v: VERSION, marksAt: Object.assign({}, state.marksAt), seedsAt: Object.assign({}, state.seedsAt),
      seeds: (state.seeds || []).map(s => pick(s, ['name', 'id', 'title'])), seen: Object.assign({}, state.seen), shownAt: Object.assign({}, state.shownAt),
      searchUse: state.searchUse,
      seenF: (state.seenF || []).map(x => ({ id: x.id, f: x.f })),
      likedV: videoMarks(state.likedV), later: videoMarks(state.later), skipped: videoMarks(state.skipped) };
    for (const l of LISTS) {
      p[l] = {};
      for (const [id, m] of Object.entries(state[l] || {})) if (m && m.card) p[l][id] = slimMark(m);
    }
    return p;
  }

  // ---- 바뀐 시각 남기기 ----
  function snapshot(state) {
    const marks = {}, seeds = {};
    for (const l of LISTS) for (const [id, m] of Object.entries(state[l] || {})) marks[id] = (marks[id] || '') + l + (m && m.at || 0) + ';';
    for (const s of state.seeds || []) seeds[seedKey(s)] = 1;
    return { marks, seeds };
  }
  /** 직전 모습(prev)과 달라진 채널·씨앗에 지금 시각을 남긴다. 새 모습을 돌려준다. */
  function touch(state, prev, now) {
    const cur = snapshot(state);
    for (const [kind, at] of [['marks', 'marksAt'], ['seeds', 'seedsAt']]) {
      state[at] = state[at] || {};
      for (const k of new Set([...Object.keys(prev[kind]), ...Object.keys(cur[kind])])) if (prev[kind][k] !== cur[kind][k]) state[at][k] = now;
    }
    return cur;
  }

  // ---- 합치기 ----
  function markTime(p, id) {
    return Math.max((p.marksAt || {})[id] || 0, ...LISTS.map(l => ((p[l] || {})[id] || {}).at || 0));
  }
  /** 두 묶음을 합친다(순서를 바꿔도 결과가 같다). */
  function merge(a, b, { local = false } = {}) {
    const out = { v: VERSION, marksAt: {}, seedsAt: {}, seeds: [], seen: {}, seenF: [], liked: {}, subscribed: {}, blocked: {}, known: {} };
    out.searchUse = mergeUse(a.searchUse, b.searchUse);
    const ids = new Set();
    for (const p of [a, b]) { Object.keys(p.marksAt || {}).forEach(x => ids.add(x)); LISTS.forEach(l => Object.keys(p[l] || {}).forEach(x => ids.add(x))); }
    for (const id of ids) {
      const ta = markTime(a, id), tb = markTime(b, id);
      const view = p => LISTS.map(l => stable((p[l] || {})[id])).join('|');
      const win = ta !== tb ? (ta > tb ? a : b) : (view(a) >= view(b) ? a : b);
      out.marksAt[id] = Math.max(ta, tb);
      for (const l of LISTS) if ((win[l] || {})[id]) out[l][id] = win[l][id];
    }
    const sa = new Map((a.seeds || []).map(s => [seedKey(s), s])), sb = new Map((b.seeds || []).map(s => [seedKey(s), s]));
    const keys = new Set([...sa.keys(), ...sb.keys(), ...Object.keys(a.seedsAt || {}), ...Object.keys(b.seedsAt || {})]);
    for (const k of [...keys].sort()) {
      const x = sa.get(k), y = sb.get(k), ta = (a.seedsAt || {})[k] || 0, tb = (b.seedsAt || {})[k] || 0;
      if (ta || tb) out.seedsAt[k] = Math.max(ta, tb);
      if (x && y) out.seeds.push(!!x.id !== !!y.id ? (x.id ? x : y) : stable(x) >= stable(y) ? x : y);
      else if (x && ta >= tb) out.seeds.push(x);
      else if (y && tb >= ta) out.seeds.push(y);
    }
    // 시각 목록(본 영상, 후보로 나온 채널): 늦은 시각을 남기고 최근 것만 보관
    const latest = (k, max) => {
      const m = {};
      for (const p of [a, b]) for (const [id, t] of Object.entries(p[k] || {})) m[id] = Math.max(m[id] || 0, t);
      return Object.fromEntries(Object.entries(m).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, max));
    };
    out.seen = latest('seen', MAX_SEEN); out.shownAt = latest('shownAt', MAX_SHOWN);
    const f = new Map();
    for (const p of [a, b]) for (const x of p.seenF || []) if (x && x.id) f.set(x.id, !f.has(x.id) || stable(x) > stable(f.get(x.id)) ? x : f.get(x.id));
    // 취소 정보도 보관해야 오래된 기기에서 선택이 되살아나지 않는다.
    for (const key of ['likedV', 'later', 'skipped']) {
      const marks = new Map();
      for (const source of [a, b]) {
        for (const [id, item] of Object.entries(source[key] || {})) {
          const old = marks.get(id);
          if (item && (!old || item.at > old.at || (item.at === old.at && stable(item) > stable(old)))) marks.set(id, item);
        }
      }
      const sorted = [...marks].sort(([aId, x], [bId, y]) => y.at - x.at || aId.localeCompare(bId));
      out[key] = Object.fromEntries(!local && key === 'likedV' ? sorted.slice(0, MAX_LIKEDV) : sorted);
    }
    out.seenF = [...f.values()].sort((x, y) => (out.seen[x.id] || 0) - (out.seen[y.id] || 0) || (x.id < y.id ? -1 : 1)).slice(-MAX_SEENF);
    return out;
  }
  const same = (a, b) => canon(a) === canon(b);
  // 씨앗 순서만 다른 것은 같은 것으로 본다
  const canon = p => stable(Object.assign({}, p, { seeds: (p.seeds || []).slice().sort((x, y) => seedKey(x) < seedKey(y) ? -1 : 1) }));

  /** 합친 결과를 상태에 넣는다. 씨앗은 이 기기의 순서를 지킨다. */
  function apply(state, merged) {
    const order = new Map((state.seeds || []).map((s, i) => [seedKey(s), i]));
    const old = new Map((state.seeds || []).map(s => [seedKey(s), s]));
    const pos = s => order.has(seedKey(s)) ? order.get(seedKey(s)) : 1e6;
    for (const k of ['marksAt', 'seedsAt', 'seen', 'seenF', 'shownAt', 'likedV', 'later', 'skipped', 'searchUse'].concat(LISTS)) state[k] = merged[k];
    state.seeds = merged.seeds.map(s => Object.assign({}, old.get(seedKey(s)), s)).sort((x, y) => pos(x) - pos(y));
  }

  // 같은 브라우저의 다른 탭에서 바꾼 표시를 받는다. 기기 안에서는 원래 카드 정보를 유지한다.
  // 두 탭이 동시에 썼으면 상대 저장본에 빠진 변경이 있을 때만 한 번 더 저장한다.
  function mergeTabs(state, other) {
    const merged = merge(state, other, { local: true });
    const marks = payload(merged);
    const changed = !same(marks, payload(state));
    if (changed) apply(state, merged);
    return { changed, needsSave: !same(marks, payload(other)) };
  }

  // ---- GitHub Gist ----
  class SyncError extends Error { constructor(message, reason) { super(message); this.reason = reason; } }

  function makeGist(opts) {
    const fetchFn = opts.fetch || fetch.bind(null);
    const token = String(opts.token || '').trim();
    let id = opts.gistId || '';
    async function call(method, path, body) {
      let res;
      try {
        // 브라우저가 1분 전 응답을 다시 쓰지 않게 no-store
        res = await fetchFn('https://api.github.com' + path, { method, cache: 'no-store', referrerPolicy: 'no-referrer',
          headers: Object.assign({ Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : undefined });
      } catch (_) { throw new SyncError('인터넷 연결이 없어 맞추지 못했습니다. 다음에 다시 맞춥니다.', 'network'); }
      if (res.status === 401) throw new SyncError('GitHub 토큰이 올바르지 않거나 만료됐습니다. 새로 발급해 넣어 주세요.', 'auth');
      if (res.status === 404 && method !== 'POST') return null;
      if (res.status === 403 || res.status === 404) {
        if (res.status === 403 && res.headers && res.headers.get('x-ratelimit-remaining') === '0') throw new SyncError('GitHub 요청이 잠시 많았습니다. 조금 뒤 다시 맞춥니다.', 'rate');
        throw new SyncError('토큰에 gist 권한이 없습니다. 발급할 때 「gist」를 체크해 주세요.', 'scope');
      }
      if (!res.ok) throw new SyncError('GitHub 오류(' + res.status + '). 다음에 다시 맞춥니다.', 'server');
      return res.json();
    }
    async function find() {
      let hit = null;
      for (let page = 1; page <= 10; page++) {
        const list = await call('GET', '/gists?per_page=100&page=' + page) || [];
        // 두 기기가 동시에 만들었으면 먼저 만든 것을 함께 쓴다
        for (const g of list) if (g.files && g.files[FILE] && (!hit || g.created_at < hit.created_at)) hit = g;
        if (list.length < 100) break;
      }
      return hit ? hit.id : '';
    }
    async function read() {
      let g = id ? await call('GET', '/gists/' + encodeURIComponent(id)) : null;
      if (!g || !g.files || !g.files[FILE]) { id = await find(); g = id ? await call('GET', '/gists/' + encodeURIComponent(id)) : null; }
      if (!g || !g.files || !g.files[FILE]) { id = ''; return null; }
      const f = g.files[FILE];
      let text = f.content;
      if (f.truncated) { // 1MB가 넘으면 원문 주소에서 받는다(토큰은 보내지 않음)
        const r = await fetchFn(f.raw_url, { cache: 'no-store', referrerPolicy: 'no-referrer' });
        if (!r.ok) throw new SyncError('GitHub에서 목록을 다 받지 못했습니다.', 'server');
        text = await r.text();
      }
      let data;
      try { data = JSON.parse(text); } catch (_) { data = null; }
      // 읽지 못한 내용은 덮어쓰지 않는다
      if (!data || typeof data !== 'object' || !data.v) throw new SyncError('GitHub에 저장된 목록을 읽지 못해 멈췄습니다(덮어쓰지 않음).', 'format');
      if (data.v > VERSION) throw new SyncError('다른 기기의 앱이 더 새 버전입니다. 이 페이지를 새로고침해 주세요.', 'version');
      return data;
    }
    async function write(data) {
      const files = { [FILE]: { content: JSON.stringify(data) } };
      if (id) { if (await call('PATCH', '/gists/' + encodeURIComponent(id), { files })) return; id = ''; }
      const g = await call('POST', '/gists', { description: '새 채널 찾기: 기기 간 목록(앱이 자동으로 씀)', public: false, files });
      id = g.id;
    }
    return { read, write, get id() { return id; } };
  }

  /**
   * 한 번 맞추기. getState()는 받은 뒤의 최신 상태, canApply()가 false면 아무것도 바꾸지 않고 'later'.
   * 반환: 'later' | { changed: 이 기기가 바뀜, sent: 올림 }
   */
  async function syncOnce(gist, getState, canApply, onApply) {
    const remote = await gist.read();
    if (!canApply()) return 'later';
    const local = payload(getState());
    const merged = remote ? merge(local, remote) : local;
    const changed = !same(merged, local);
    if (changed) { apply(getState(), merged); onApply(); }
    const sent = !remote || !same(merged, remote);
    if (sent) await gist.write(merged);
    return { changed, sent };
  }

  const api = { FILE, addUse, countUse, payload, snapshot, touch, merge, same, apply, mergeTabs, makeGist, syncOnce, SyncError };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.YTSync = api;
})(typeof self !== 'undefined' ? self : this);
