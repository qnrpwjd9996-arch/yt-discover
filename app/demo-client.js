// 화면 확인용 가짜 API(키 없이 「예시로 보기」). 섬네일은 색 상자로 대신한다. 실제 채널이 아니다.
(function (root) {
  'use strict';
  const DAY = 86400000;
  const id = s => 'UC' + (s + '_'.repeat(22)).slice(0, 22);
  const NAMES = {
    same: ['역사 덕후 연구소', '오늘의 과학 한 스푼', '축구 전술 노트', '야구 직관러', '토크 라디오 밤', '세상 읽기 교양',
      '전설의 합방', '스트리머 하이라이트', '이야기 창고', '시사 정리 5분', '썰 푸는 형', '드라마 리뷰관', '경기 분석실', '책 읽어주는 밤'],
    fresh: ['미스터리 아카이브', '댕댕이 하루', '고양이 집사 일기', '세계 여행 브이로그', '10분 요리', '우주 이야기', '목공 공방', '피아노 연주'],
  };
  function makeDemoClient(now) {
    const channels = new Map(), uploads = new Map(), vids = new Map();
    let n = 0;
    const all = [];
    for (const pool of ['same', 'fresh']) {
      NAMES[pool].forEach(name => {
        const k = 'demo' + (n++);
        const subs = n % 7 === 0 ? null : Math.round(30000 + Math.pow((n * 37) % 23, 3) * 300);
        const ch = { id: id(k), title: name, handle: '@' + k, thumb: '', subs, hiddenSubs: subs == null, videoCount: 40 + n * 13,
          viewCount: 1, uploads: 'UU' + id(k).slice(2), pool };
        channels.set(ch.id, ch); all.push(ch);
        const list = [0, 1, 2].map(i => {
          const vid = k + 'v' + i;
          const views = Math.round((subs || 50000) * (0.2 + ((n * 7 + i * 3) % 10) / 6));
          vids.set(vid, { id: vid, title: name + ' 최근 영상 ' + (i + 1) + ': 이 제목은 두 줄까지 보이고 길면 말줄임표로 줄어듭니다',
            channelId: ch.id, thumb: '', publishedAt: now - (1 + i * 5 + n % 4) * DAY, duration: 'PT' + (6 + (n + i) % 30) + 'M' + (10 + i * 7) + 'S',
            views, likes: Math.round(views / 40), comments: (n + i) % 9 === 0 ? null : Math.round(views / 300) });
          return { videoId: vid, title: '', description: '' };
        });
        uploads.set(ch.uploads, list);
      });
    }
    // 인기 영상 예시: 모든 채널 영상에 조회수를 크게, 일부는 쇼츠
    const popVids = [...vids.values()].map((v, i) => Object.assign({}, v, {
      channelTitle: (channels.get(v.channelId) || {}).title || '', title: v.title.replace('최근 영상', '인기 영상') + (i % 5 === 0 ? ' #shorts' : ''),
      views: v.views * 8 + i * 1000, duration: i % 5 === 0 ? 'PT45S' : v.duration, publishedAt: now - (2 + (i * 7) % 150) * 3600e3 }));
    const seedUploads = [{ videoId: 's1', title: '합방', description: '출연 @demo0 @demo1 @demo0\n문의 demo@example.com' }];
    return {
      manualSearch: async (type, query) => {
        const q = query.trim().toLowerCase();
        if (!q) return [];
        if (type === 'channel') return all.filter(ch => ch.title.toLowerCase().includes(q) || ch.handle === q)
          .slice(0, 20).map(channel => ({ channel }));
        return [...vids.values()].filter(v => v.title.toLowerCase().includes(q)).slice(0, 20)
          .map(video => ({ video, channel: channels.get(video.channelId) }));
      },
      searchChannel: async name => ({ id: id('seed-' + name), title: name }),
      uploads: async (pl, max) => (uploads.get(pl) || seedUploads).slice(0, max),
      channelByHandle: async h => channels.get(id(h)) || null,
      sections: async () => [id('demo2'), id('demo3')],
      searchVideos: async (q) => {
        const fresh = /미스테리|강아지/.test(q) || !/(시사|역사|과학|축구|야구|팟캐스트)/.test(q);
        return all.filter(c => c.pool === (fresh ? 'fresh' : 'same')).map(c => ({ channelId: c.id }));
      },
      channelsByIds: async ids => ids.map(x => channels.get(x)).filter(Boolean),
      videos: async ids => ids.map(x => vids.get(x)).filter(Boolean),
      popular: async cat => popVids.filter((v, i) => !cat || i % 3 === +cat % 3).slice(0, 50),
      recentPopular: async (hours, cat) => popVids.filter(v => now - v.publishedAt <= hours * 3600e3).filter((v, i) => !cat || i % 3 === +cat % 3),
      popularList: async (mode, cat, pages, q) => {
        const all = (mode === 'chart' ? popVids : popVids.filter(v => now - v.publishedAt <= +mode * 3600e3)).filter((v, i) => !cat || i % 3 === +cat % 3)
          .filter((v, i) => !q || (i + q.length) % 2 === 0);
        const per = mode === 'chart' ? 50 : 20;
        return { list: all.slice(0, per * pages), more: all.length > per * pages };
      },
      usedToday: () => 0,
    };
  }
  root.YTDemo = { makeDemoClient };
})(typeof self !== 'undefined' ? self : this);
