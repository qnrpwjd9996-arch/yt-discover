// YouTube 시청 기록 분석(순수 함수). 브라우저(전역 YTInsight)와 Node(module.exports) 겸용.
// 입력은 Google Takeout의 시청 기록 JSON(또는 그것이 든 zip). 데이터는 이 PC 밖으로 보내지 않는다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTInsight = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NO_TITLE = '(제목 없음)';
  const NO_CHANNEL = '(채널 정보 없음)';
  const OTHER = '기타';
  const DAY_MS = 86400000;

  // Takeout 제목에서 「…을(를) 시청했습니다.」 / "Watched …" 꾸밈말을 뗀다. 제목 대신 URL만 있으면 제목 없음.
  function cleanTitle(raw) {
    let t = String(raw || '').trim();
    t = t.replace(/\s*을\(를\)\s*시청했습니다\.?$/, '').replace(/^Watched\s+/, '');
    if (!t || /^https?:\/\//i.test(t)) return NO_TITLE;
    return t;
  }

  function videoIdOf(url) {
    if (!url) return '';
    const m = String(url).match(/[?&]v=([\w-]{6,})/) || String(url).match(/youtu\.be\/([\w-]{6,})/) ||
      String(url).match(/\/shorts\/([\w-]{6,})/);
    return m ? m[1] : '';
  }

  function isAd(e) {
    return Array.isArray(e.details) && e.details.some(d => /광고|Ads/i.test(String(d && d.name)));
  }

  // Takeout 항목 배열 → 시청 기록. 광고·삭제된 영상·시청이 아닌 항목은 세어서 뺀다.
  function parseHistory(entries) {
    const records = [];
    const skipped = { ads: 0, removed: 0, other: 0 };
    if (!Array.isArray(entries)) throw new Error('시청 기록 JSON은 배열이어야 합니다.');
    for (const e of entries) {
      if (!e || typeof e !== 'object') { skipped.other++; continue; }
      if (isAd(e)) { skipped.ads++; continue; }
      const time = Date.parse(e.time);
      if (!isFinite(time)) { skipped.other++; continue; }
      const videoId = videoIdOf(e.titleUrl);
      if (!videoId) {
        if (/삭제된|removed/i.test(String(e.title))) skipped.removed++; else skipped.other++;
        continue;
      }
      const sub = Array.isArray(e.subtitles) && e.subtitles[0] ? e.subtitles[0] : null;
      records.push({
        title: cleanTitle(e.title),
        videoId,
        url: 'https://www.youtube.com/watch?v=' + videoId,
        channel: (sub && String(sub.name || '').trim()) || NO_CHANNEL,
        channelUrl: (sub && sub.url) || '',
        time,
        music: /Music/i.test(String(e.header || '')),
      });
    }
    records.sort((a, b) => a.time - b.time);
    return { records, skipped };
  }

  // 분류 규칙 글: 줄마다 「분류 = 키워드, 키워드, @채널명」. #으로 시작하는 줄은 메모.
  function parseRules(text) {
    const rules = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const i = s.indexOf('=');
      if (i <= 0) continue;
      const name = s.slice(0, i).trim();
      const rule = { name, keywords: [], channels: [] };
      for (const w of s.slice(i + 1).split(',')) {
        const v = w.trim();
        if (!v) continue;
        if (v.startsWith('@')) { if (v.length > 1) rule.channels.push(v.slice(1).trim().toLowerCase()); }
        else rule.keywords.push(v.toLowerCase());
      }
      if (name && (rule.keywords.length || rule.channels.length)) rules.push(rule);
    }
    return rules;
  }

  // 위에서부터 처음 맞는 규칙. 채널 이름은 정확히 일치, 키워드는 제목·채널 이름에 포함(대소문자 무시).
  function classify(rec, rules) {
    const ch = rec.channel.toLowerCase();
    const hay = (rec.title + ' ' + rec.channel).toLowerCase();
    for (const r of rules || []) {
      if (r.channels.includes(ch)) return r.name;
      if (r.keywords.some(k => hay.includes(k))) return r.name;
    }
    if (rec.music) return '음악';
    return OTHER;
  }

  const DEFAULT_RULES = [
    '# 줄마다: 분류 = 키워드, 키워드, @채널명   (위에서부터 처음 맞는 분류, 맞는 게 없으면 「기타」)',
    '학습·업무 = 강의, 강좌, 튜토리얼, tutorial, 사용법, 기초, 공부, 설명, how to, PLC, CAD, 엑셀, excel, 파이썬, python, 코딩, 프로그래밍, 전기, 배선, 자동화, AI',
    '뉴스·시사 = 뉴스, news, 속보, 시사, 경제',
    '음악 = MV, M/V, official audio, 플레이리스트, playlist, live clip, 노래',
    '게임 = 게임, game, 공략, gameplay',
    '스포츠 = 야구, KBO, MLB, 축구, 하이라이트, 스포츠, 경기, 홈런',
  ].join('\n');

  // 시각(ms)을 지정한 시간대의 달력 값으로. 요일은 월=0 … 일=6.
  function localParts(ms, tz) {
    const d = new Date(ms + tz * 60000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, day: (d.getUTCDay() + 6) % 7, h: d.getUTCHours(),
      date: d.toISOString().slice(0, 10) };
  }

  function countBy(list, keyFn) {
    const map = new Map();
    for (const x of list) { const k = keyFn(x); map.set(k, (map.get(k) || 0) + 1); }
    return map;
  }

  function analyze(records, opts) {
    const o = opts || {};
    const tz = o.tzOffsetMinutes == null ? -new Date().getTimezoneOffset() : o.tzOffsetMinutes;
    const top = o.top || 20;
    const rules = o.rules || parseRules(DEFAULT_RULES);
    const n = records.length;

    const heatmap = Array.from({ length: 7 }, () => new Array(24).fill(0));
    const monthMap = new Map();
    const dates = new Set();
    for (const r of records) {
      const p = localParts(r.time, tz);
      heatmap[p.day][p.h]++;
      const mk = p.y + '-' + String(p.m).padStart(2, '0');
      monthMap.set(mk, (monthMap.get(mk) || 0) + 1);
      dates.add(p.date);
    }

    // 빈 달도 0으로 채워 추이가 끊기지 않게 한다.
    const monthly = [];
    if (n) {
      const a = localParts(records[0].time, tz), b = localParts(records[n - 1].time, tz);
      for (let y = a.y, m = a.m; y < b.y || (y === b.y && m <= b.m); m === 12 ? (y++, m = 1) : m++) {
        const k = y + '-' + String(m).padStart(2, '0');
        monthly.push({ month: k, count: monthMap.get(k) || 0 });
      }
    }

    const chMap = new Map();
    for (const r of records) {
      const c = chMap.get(r.channel) || { channel: r.channel, url: r.channelUrl, count: 0, last: 0 };
      c.count++; c.last = Math.max(c.last, r.time); if (!c.url) c.url = r.channelUrl;
      chMap.set(r.channel, c);
    }
    const channels = [...chMap.values()].sort((x, y) => y.count - x.count || y.last - x.last);

    const vidMap = new Map();
    for (const r of records) {
      const v = vidMap.get(r.videoId) || { videoId: r.videoId, url: r.url, title: r.title, channel: r.channel, count: 0, last: 0 };
      v.count++;
      if (r.time >= v.last) { v.last = r.time; if (r.title !== NO_TITLE) v.title = r.title; }
      else if (v.title === NO_TITLE) v.title = r.title;
      vidMap.set(r.videoId, v);
    }
    const rewatched = [...vidMap.values()].filter(v => v.count >= 2)
      .sort((x, y) => y.count - x.count || y.last - x.last).slice(0, top);

    const catMap = countBy(records, r => classify(r, rules));
    const categories = [...catMap.entries()].map(([name, count]) => ({ name, count, share: n ? count / n : 0 }))
      .sort((x, y) => y.count - x.count);

    const first = n ? records[0].time : null, last = n ? records[n - 1].time : null;
    const spanDays = n ? Math.floor((Date.parse(localParts(last, tz).date) - Date.parse(localParts(first, tz).date)) / DAY_MS) + 1 : 0;
    return {
      summary: { total: n, channels: chMap.size, videos: vidMap.size, first, last, spanDays, activeDays: dates.size,
        perDay: spanDays ? n / spanDays : 0, rewatchedVideos: [...vidMap.values()].filter(v => v.count >= 2).length },
      topChannels: channels.slice(0, top),
      heatmap,
      monthly,
      rewatched,
      categories,
    };
  }

  // ---- 파일 읽기: .json 그대로, .zip이면 안의 시청 기록 JSON을 찾는다(무압축·deflate) ----
  const HISTORY_NAME = /(watch-history|시청 기록)\.json$/i;

  function decodeText(bytes) { return new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, ''); }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 zip 풀기를 지원하지 않습니다. zip을 풀고 JSON 파일을 넣어 주세요.');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function zipEntries(buf) {
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('zip 파일 형식이 아닙니다.');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    if (p === 0xffffffff) throw new Error('너무 큰 zip(ZIP64)입니다. zip을 풀고 JSON 파일을 넣어 주세요.');
    const list = [];
    for (let i = 0; i < count; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('zip 목차가 손상됐습니다.');
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = decodeText(new Uint8Array(buf, p + 46, nlen));
      list.push({ name, method, csize, local });
      p += 46 + nlen + xlen + clen;
    }
    return list;
  }

  async function zipRead(buf, ent) {
    const dv = new DataView(buf);
    const start = ent.local + 30 + dv.getUint16(ent.local + 26, true) + dv.getUint16(ent.local + 28, true);
    const data = new Uint8Array(buf, start, ent.csize);
    if (ent.method === 0) return data;
    if (ent.method === 8) return inflateRaw(data);
    throw new Error('지원하지 않는 zip 압축 방식입니다(' + ent.method + ').');
  }

  function parseJsonText(text) {
    const t = text.trimStart();
    if (/^<(!doctype|html)/i.test(t)) {
      throw new Error('HTML 형식의 기록입니다. Takeout에서 「여러 형식」 → 기록 형식을 JSON으로 바꿔 다시 내보내 주세요.');
    }
    let data;
    try { data = JSON.parse(t); } catch (_) { throw new Error('JSON으로 읽을 수 없는 파일입니다.'); }
    if (!Array.isArray(data)) throw new Error('시청 기록 형식이 아닙니다(배열이 아님).');
    return data;
  }

  async function readHistoryFile(name, buf) {
    const bytes = new Uint8Array(buf);
    const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    if (!isZip) return parseJsonText(decodeText(bytes));
    const ents = zipEntries(buf);
    const ent = ents.find(e => HISTORY_NAME.test(e.name));
    if (!ent) {
      const jsons = ents.filter(e => /\.json$/i.test(e.name)).map(e => e.name);
      throw new Error('zip 안에 시청 기록(시청 기록.json / watch-history.json)이 없습니다.' +
        (jsons.length ? ' 들어 있는 JSON: ' + jsons.slice(0, 5).join(', ') : ' 기록 형식을 JSON으로 내보냈는지 확인해 주세요.'));
    }
    return parseJsonText(decodeText(await zipRead(buf, ent)));
  }

  // ---- 샘플: 같은 seed면 같은 가짜 기록(Takeout 한국어 형식) ----
  function makeSample(count, seed) {
    let s = (seed || 1) >>> 0;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const pick = a => a[Math.floor(rnd() * a.length)];
    const chans = [
      ['전기기사 TV', ['PLC 기초 강의 {n}강', '시퀀스 회로 설명 {n}', '전기 배선 실무 {n}']],
      ['캐드 튜토리얼', ['nanoCAD 사용법 {n}', 'CAD 단축키 모음 {n}', '도면 출력 설정 {n}']],
      ['코딩하는 직장인', ['파이썬 엑셀 자동화 {n}', 'AI 업무 활용 {n}', 'C# WPF 강좌 {n}']],
      ['오늘의 뉴스', ['오늘의 주요 뉴스 {n}', '경제 브리핑 {n}']],
      ['음악 채널', ['Official MV {n}', '작업할 때 듣는 플레이리스트 {n}']],
      ['게임 하이라이트', ['신작 게임 공략 {n}', '게임 플레이 {n}']],
      ['캠핑 브이로그', ['주말 캠핑 {n}', '차박 장비 리뷰 {n}']],
      ['요리 한 끼', ['10분 저녁 레시피 {n}', '자취 요리 {n}']],
    ];
    const weight = [5, 3, 4, 6, 4, 3, 2, 2];
    const wsum = weight.reduce((a, b) => a + b, 0);
    const out = [];
    const kstMidnight = Date.UTC(2026, 11, 9) - 9 * 3600000; // 2026-12-09 00:00 KST
    for (let i = 0; i < count; i++) {
      let w = rnd() * wsum, ci = 0;
      while ((w -= weight[ci]) > 0) ci++;
      const [ch, titles] = chans[ci];
      const no = 1 + Math.floor(rnd() * (ci < 3 ? 12 : 40));
      const title = pick(titles).replace('{n}', no);
      const vid = ('v' + ci + '_' + title.length + '_' + no + 'xxxxxxxx').slice(0, 11).replace(/[^\w-]/g, 'x');
      // 저녁·밤 위주 시간대(KST), 최근 1년
      const hourKst = pick([7, 8, 12, 12, 19, 20, 21, 21, 22, 22, 23, 23, 0, 1]);
      const day = Math.floor(rnd() * 365);
      const t = kstMidnight - day * DAY_MS + hourKst * 3600000 + Math.floor(rnd() * 3600000);
      out.push({
        header: ci === 4 ? 'YouTube Music' : 'YouTube',
        title: title + '을(를) 시청했습니다.',
        titleUrl: 'https://www.youtube.com/watch?v=' + vid,
        subtitles: [{ name: ch, url: 'https://www.youtube.com/channel/UC' + ci }],
        time: new Date(t).toISOString(),
        products: ['YouTube'],
      });
      if (rnd() < 0.04) out.push({ header: 'YouTube', title: '광고 영상을(를) 시청했습니다.', titleUrl: 'https://www.youtube.com/watch?v=adxxxxxxxx' + (i % 10),
        time: new Date(t - 1000).toISOString(), details: [{ name: 'Google 광고에서' }] });
    }
    return out;
  }

  return { parseHistory, analyze, parseRules, classify, readHistoryFile, makeSample, cleanTitle, videoIdOf,
    DEFAULT_RULES, NO_TITLE, NO_CHANNEL };
});
