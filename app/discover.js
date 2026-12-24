// 새 채널 찾기 규칙(브라우저 전역 YTDiscover / Node module.exports).
// 알고리즘 밖의 길(출연·합방 링크, 추천 채널, 최근 인기 영상 검색)로 후보를 모아 점수·섞기를 한다.
// API 호출은 client(youtube-api.js 또는 시험용 가짜)에 맡긴다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTDiscover = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 86400000;

  // 씨앗 기본값은 비워 둔다. 웹(공개 저장소)에 올라가는 코드라 사용자의 취향 목록을 넣지 않는다(2026-12-10).
  // 사용자는 화면의 씨앗 칸에 쉼표로 한 번에 넣거나, 다른 기기에서 백업 글로 옮긴다.
  const DEFAULT_SEEDS = [];

  // 같은 결: 좋아하는 분야. 새 분야: 관심 분야(고정) + 안 보던 장르(돌아가며).
  const SAME_TOPICS = [
    { q: '시사 교양', duration: 'long' }, { q: '역사 이야기', duration: 'medium' },
    { q: '과학 해설', duration: 'medium' }, { q: '축구 분석', duration: 'medium' },
    { q: 'KBO 야구', duration: 'medium' }, { q: '팟캐스트 토크', duration: 'long' },
  ];
  const NEW_INTERESTS = [{ q: '미스테리', duration: 'medium' }, { q: '강아지 귀여운 동물', duration: 'medium' }];
  const GENRES = ['다큐멘터리', '여행', '공예 만들기', '요리 대결 예능', '우주 천문', '건축 인테리어', '악기 연주', '캠핑',
    '자동차', '경제 투자 공부', '미술 그림', '심리학', '언어 공부', '운동 홈트', '사진 촬영', '정원 식물'];

  const normName = s => String(s || '').toLowerCase().replace(/[\s·・_\-]+/g, '');

  // 영상 제목·설명에서 다른 채널 링크를 뽑는다. 이메일(a@b.com)은 뺀다.
  function extractChannelRefs(text) {
    const t = String(text || '');
    const handles = new Set(), ids = new Set();
    let m;
    const reId = /youtube\.com\/channel\/(UC[\w-]{22})/g;
    while ((m = reId.exec(t))) ids.add(m[1]);
    const reUrl = /youtube\.com\/@([\w.\-가-힣ㄱ-ㅎ]{3,30})/g;
    while ((m = reUrl.exec(t))) handles.add(m[1].replace(/[.\-]+$/, '').toLowerCase());
    const reAt = /(^|[^\w.@/])@([\w.\-가-힣ㄱ-ㅎ]{3,30})/g;
    while ((m = reAt.exec(t))) {
      const h = m[2].replace(/[.\-]+$/, '');
      const after = t.slice(m.index + m[0].length, m.index + m[0].length + 1);
      if (/\.[a-z]{2,}$/i.test(h) || after === '.' && /^[a-z]/i.test(t.slice(m.index + m[0].length + 1))) continue; // 이메일·도메인
      if (h.length >= 3) handles.add(h.toLowerCase());
    }
    return { handles: [...handles], ids: [...ids] };
  }

  // 시청 기록(analyze.js의 records)에서 채널 이름 → ID, 본 채널 ID 모음.
  function historyChannels(records) {
    const byName = new Map(), watched = new Map();
    for (const r of records || []) {
      const m = String(r.channelUrl || '').match(/\/channel\/(UC[\w-]{22})/);
      if (!m) continue;
      watched.set(m[1], (watched.get(m[1]) || 0) + 1);
      const k = normName(r.channel);
      if (k && !byName.has(k)) byName.set(k, { id: m[1], title: r.channel });
    }
    return { byName, watched };
  }

  // 씨앗 이름을 기록의 채널과 맞춘다(같으면 바로, 아니면 3글자 이상일 때 포함 관계). 못 찾으면 null.
  function matchSeed(name, byName) {
    const k = normName(name);
    if (!k) return null;
    if (byName.has(k)) return byName.get(k);
    if (k.length < 3) return null;
    let best = null;
    for (const [n, v] of byName) {
      if (n.includes(k) || (n.length >= 3 && k.includes(n))) {
        if (!best || Math.abs(n.length - k.length) < Math.abs(normName(best.title).length - k.length)) best = v;
      }
    }
    return best;
  }

  // 같은 결 / 새 분야 검색어 고르기. state.genreIndex로 장르를 돌아가며 고른다.
  // 검색 순서: 조회수 순만 쓰면 늘 같은 큰 채널이 위에 와서, 관련도·최신 순과 번갈아 쓴다.
  const ORDERS = ['viewCount', 'relevance', 'date'];
  const ORDER_WORD = { viewCount: '인기 영상', relevance: '관련 영상', date: '최신 영상' };

  /**
   * 이번 찾기의 검색어. 같은 결은 opts.tasteQueries(👍 채널에서 뽑은 단어)가 2개 이상이면 그것을,
   * 아니면 기본 SAME_TOPICS를 돌아가며 쓴다. 검색어마다 순서를 돌려 같은 검색어도 바퀴마다 다른 순서로 찾는다.
   */
  function markedChannel(state, id) {
    return ['liked', 'subscribed', 'blocked', 'known'].some(list => state[list] && state[list][id]);
  }

  function subscriptionRows(csv) {
    const fields = [], rows = new Map();
    let field = '', quoted = false;
    const endRow = () => {
      fields.push(field);
      const [id, , title] = fields.map(x => x.trim());
      if (/^UC[A-Za-z0-9_-]{22}$/.test(id)) rows.set(id, { id, title: title || id });
      fields.length = 0; field = '';
    };
    csv = csv.replace(/^\uFEFF/, '');
    for (let i = 0; i < csv.length; i++) {
      const c = csv[i];
      if (c === '"') {
        if (quoted && csv[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted;
      } else if (!quoted && c === ',') { fields.push(field); field = ''; }
      else if (!quoted && c === '\n') endRow();
      else field += c;
    }
    if (quoted) throw Error('CSV 따옴표가 닫히지 않았습니다.');
    endRow();
    return [...rows.values()];
  }

  function pickTopics(state, opts) {
    const o = opts || {};
    const sameN = o.sameSearches == null ? 2 : o.sameSearches;
    const genreN = o.genreSearches == null ? 1 : o.genreSearches;
    const run = state.runCount || 0;
    const taste = (o.tasteQueries || []).filter(Boolean);
    const list = taste.length >= 2 ? taste.map(q => ({ q, duration: 'medium', taste: true })) : SAME_TOPICS;
    // sameIndex가 없는 예전 저장본은 찾기 횟수로 시작 위치를 정한다
    const si = state.sameIndex != null ? state.sameIndex : run * sameN;
    const orderAt = (k, len) => ORDERS[Math.floor(k / len) % ORDERS.length]; // 목록을 한 바퀴 돌 때마다 다음 순서
    const same = [];
    for (let i = 0; i < sameN; i++) same.push(Object.assign({}, list[(si + i) % list.length], { order: orderAt(si + i, list.length) }));
    // 관심 검색은 같은 찾기 안에서 다시 해도 새 후보가 없다(하루 캐시)
    const fresh = o.noInterests ? [] : NEW_INTERESTS.map(t => Object.assign({}, t, { order: ORDERS[run % ORDERS.length] }));
    const gi = state.genreIndex || 0;
    for (let i = 0; i < genreN; i++) fresh.push({ q: GENRES[(gi + i) % GENRES.length], duration: 'medium', genre: true, order: orderAt(gi + i, GENRES.length) });
    return { same, fresh, nextGenreIndex: gi + genreN, nextSameIndex: si + sameN };
  }

  // 후보가 모자랄 때 더 해도 되는 검색 수: 오늘 남은 횟수의 1/10, 최대 6회(남은 횟수가 적으면 기본 검색에 남겨 둔다)
  const MAX_EXTRA = 6;
  const extraSearches = left => Math.max(0, Math.min(MAX_EXTRA, Math.floor(left / 10)));
  // 한도에 걸린 오류: 이때까지 모은 후보는 살린다
  const isLimit = e => ['searchQuota', 'quotaExceeded', 'rateLimit'].includes(e && e.reason);

  // 후보 모음: id → { id, pool, score, reasons[] }. 같은 채널이 여러 길에서 나오면 점수를 더한다.
  function createPool() {
    const map = new Map();
    function add(id, pool, points, reason) {
      if (!id) return;
      let c = map.get(id);
      if (!c) { c = { id, pool, score: 0, reasons: [], seeds: new Set() }; map.set(id, c); }
      if (pool === 'same') c.pool = 'same'; // 같은 결 근거가 하나라도 있으면 같은 결
      c.score += points;
      if (reason && !c.reasons.includes(reason)) c.reasons.push(reason);
      return c;
    }
    return { map, add };
  }

  // 최근 영상 반응: 조회수 중앙값 ÷ 구독자(최대 2). 구독자 숨김이면 0.
  function engagement(subs, videos) {
    if (!subs || !videos.length) return 0;
    const v = videos.map(x => x.views || 0).sort((a, b) => a - b);
    const med = v[Math.floor(v.length / 2)];
    return Math.min(2, med / subs);
  }

  // 인기 점수: 10만 기준 로그(1만 → 0, 10만 → 1, 100만 → 2). 작은 채널이 위로 오지 않게.
  function popularity(n) { return n > 0 ? Math.max(0, Math.log10(n / 10000)) : 0; }
  // ---- 인기 영상 ----
  // 한국 인기 차트에서 쓰는 분야(YouTube 동영상 카테고리 ID)
  const POPULAR_CATEGORIES = [
    { id: '', name: '전체' }, { id: 'all', name: '전체 분야 모아 보기' }, { id: 'mine', name: '내 분야(키워드)' }, { id: '10', name: '음악' }, { id: '20', name: '게임' }, { id: '17', name: '스포츠' },
    { id: '24', name: '엔터테인먼트' }, { id: '23', name: '코미디' }, { id: '22', name: '인물·블로그' }, { id: '25', name: '뉴스·정치' },
    { id: '28', name: '과학기술' }, { id: '27', name: '교육' }, { id: '15', name: '동물' }, { id: '1', name: '영화·애니' },
    { id: '2', name: '자동차' }, { id: '26', name: '노하우·스타일' },
  ];
  function seconds(iso) {
    const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
    return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : 0;
  }
  // 쇼츠: 3분 이하(길이를 모르면 쇼츠로 보지 않음) 또는 제목에 #shorts
  function isShort(v) { const s = seconds(v.duration); return (s > 0 && s <= 180) || /#shorts?\b/i.test(v.title || ''); }
  // 음악 카테고리 전체나 긴 영상 전체를 거르지 않고 제목의 형식 표시를 확인한다.
  const stage = /\b(?:live|cover|performance|concert)\b|라이브|커버|콘서트|공연\s*실황/i;
  function isMusicVideo(title, music) {
    if (/\bofficial\s+(?:music\s*video|m\/?v)\b|공식\s*뮤(?:직\s*비디오|비)/i.test(title)) return true;
    if (stage.test(title)) return false;
    return /\bm\/v\b|\bmusic\s*video\b|뮤직\s*비디오|뮤비|(?:^|[[(])\s*mv\b/i.test(title) ||
      /\bMV\s*$/.test(title) || (music && /\b(?:mv|official video)\b/i.test(title));
  }

  function isListeningMix(title, music) {
    if (/노동요|(?:노래|음악|팝송|명곡|OST)\s*모음|작업용\s*(?:음악|브금|BGM)/i.test(title)) return true;
    if (/(?:^|[^\p{L}])플리(?![\p{L}])|플레이\s*리스트|\bplay\s*list\b/iu.test(title) &&
        !/만들기|사용법|설정|추가|삭제|재생목록|\bhow to\b/i.test(title)) return true;
    if (/\b(?:lo[- ]?fi|bgm)\b.*\b(?:radio|beats|study|mix)\b/i.test(title)) return true;

    const repeat = /무한\s*(?:반복|재생|루프)|한\s*곡\s*반복|(?:반복|연속)\s*재생|\b(?:on repeat|looped|infinite loop)\b/i;
    if (repeat.test(title) || /\d+\s*(?:시간|분|회|번)\s*(?:연속\s*)?(?:반복|듣기|루프)/i.test(title)) return true;

    const sounds = /빗소리|파도\s*소리|장작\s*소리|자연의?\s*소리|\b(?:rain|ocean|asmr)\b/i.test(title);
    const tunes = /음악|노래|팝송|발라드|재즈|명곡|브금|로파이|\b(?:music|songs?|bgm|lo[- ]?fi|jazz|k-?pop)\b/i.test(title);
    const long = /\d+\s*(?:시간|hours?\b|hrs?\b|h\b)|24\s*\/\s*7/i.test(title);
    if (long && (sounds || /\b(?:loop|repeat)\b/i.test(title))) return true;
    if (long && (music || tunes) && !stage.test(title) && !/다큐|투어|\bdocumentary\b/i.test(title)) return true;

    if (/(?:수면|숙면|잠들기|잠잘\s*때)/.test(title) && (sounds || tunes || /ASMR/i.test(title))) return true;
    if (/수면\s*(?:용|유도|동화|명상)|숙면\s*(?:유도|명상)|잠잘\s*때\s*(?:듣|틀)|잠이?\s*(?:솔솔\s*)?오는\s*(?:음악|소리|동화)|백색\s*소음|자장가/.test(title)) return true;
    return /\b(?:sleep(?:ing)?\s+(?:music|sounds?|asmr|meditation|stories)|(?:music|sounds?|asmr)\s+for\s+(?:deep\s+)?sleep|white noise|lullab(?:y|ies))\b/i.test(title);
  }

  // 추천에서만 제외한다. 직접 검색과 보관함에서는 같은 영상을 계속 열 수 있다.
  const isTopicChannel = name => /\s[-–—]\s*(?:topic|주제)\s*$/iu.test(name || '');
  function isMusicTrack(v, channelName) {
    const channel = v.channelTitle || channelName || '';
    if (v.autoAudio || isTopicChannel(channel)) return true;
    const title = String(v.title || '').normalize('NFKC').trim();
    if (/\b(?:reaction|review|interview|behind the scenes|making of|explained|tutorial)\b|리액션|리뷰|인터뷰|비하인드|메이킹|촬영기|제작기|제작\s*과정|분석|해설|만드는\s*법|설정\s*방법/i.test(title)) return false;
    if (/\b(?:official\s+(?:audio|visuali[sz]er)|audio\s+only|(?:official\s+)?lyrics?\s+video)\b|공식\s*음원|가사\s*영상/i.test(title)) return true;
    const music = String(v.categoryId) === '10';
    if (isMusicVideo(title, music) || isListeningMix(title, music)) return true;
    const promo = /\b(?:trailer|teaser)\b|트레일러|티저|예고편/i.test(title);
    if (!promo && /\blive\b|라이브|콘서트|공연\s*실황|제작\s*과정|만드는\s*법|쓰는\s*법/i.test(title)) return false;
    // 제목의 형식 표지만 판별해 음원 제작이나 작사 관련 영상을 남긴다.
    const audioTag = /[[(]\s*(?:(?:official|한글|한글자막)\s+)?(?:audio|lyrics?|visuali[sz]er|가사|음원)\s*[\])]/i;
    if (music && (audioTag.test(title) || /(?:\s|^)(?:audio|lyrics?|visuali[sz]er|가사|음원)$/i.test(title))) return true;

    // 신곡 예고편은 음악 분야 또는 발매 단서가 있을 때만 거른다.
    if (!promo) return false;
    if (['1', '20'].includes(String(v.categoryId)) || /영화|게임|드라마|\b(?:film|movie|gameplay)\b/i.test(title)) return false;
    const release = /\b(?:album|single|m\/?v|music video)\b|신곡|앨범|싱글|뮤직비디오|컴백/i.test(title);
    const label = /\b(?:entertainment|music|records|labels)\b|엔터테인먼트/i.test(channel);
    return music || release || (label && /["'“‘「『].+["'”’」』]/.test(title));
  }

  // 조리법을 배우는 영상과 요리 대결·토크를 구분한다. 한 채널 안에서도 영상마다 판정한다.
  const dish = /요리|집밥|반찬|도넛|항정살|짜장면|미역국|오믈렛|수제비|보쌈|샌드위치|피자|카레(?!이)|수육|닭볶음탕|제육|김장(?!훈)|짜장|짬뽕|버섯|애호박|도시락|김치|찌개|볶음|볶이|덮밥|김밥|비빔밥|국수|(?:^|[^가-힣]|컵|신|진)라면|파스타|스테이크|갈비(?!뼈)|불고기|삼겹살|치킨|닭고기|소고기|돼지고기|생선|두부|계란|달걀|양배추|감자|오이무침|삼겹|참치캔|캔참치|통조림|팥죽|새알심|한그릇|국밥|곰탕|떡국|(?:^|[^그])만두(?![고면지었])|잡채|나물|생채|겉절이|장아찌|조림|전골|탕수육|돈[까가]스|샐러드|토스트|된장|고추장|양념|(?:크림|칠리|토마토|파스타)소스|베이킹|디저트|쿠키|케이크|빵(?!빵|\s?터)|티라미수|\b(?:pasta|rice|soup|chicken|steak|bread|cake|cookies?|kimchi|cooking|baking)\b/i;
  const cookingShow = /냉부(?:해)?|냉장고를부탁해|흑백요리사|요리(?:예능|대결|경연|배틀|서바이벌)|셰프(?:대결|특집)|쿡방예능|culinaryclasswars|masterchef/i;
  const recipe = /레시피|조리법|조리방법|양념비율|냉장고파먹기|밀프렙|\brecipes?\b/i;
  const cookChannel = /요리|레시피|쿠킹|집밥|반찬|밥상|키친|뚝딱|\bcook(?:ing|s)?\b|\bkitchen\b|\brecipes?\b/i;
  // 음식 제목과 함께 나오면 조리 요령을 알려 주는 말. 「난리난 빵집」 같은 가게 이야기는 뺀다
  const foodTip = /(?:볶|굽|끓이|삶|데치|씻|넣|붓|버리|반죽하|튀기|찌|불리|담그|그냥(?:먹|드시))지마세요|(?:먹|까|벗기|보관하)는(?:새로운)?(?:법|방법)|이렇게(?:먹|드|하세요|해)|(?:먹어|드셔)보세|꿀팁|팁입니다|삶는|삶다|(?:바삭|쫄깃|고슬고슬)하게|난리난(?!.*(?:집(?!밥|에서)|가게|카페|매장))/;
  // 음식 이름이 나와도 요리를 가르치는 영상이 아닌 것: 회차가 있는 방송, 농사, 장사, 지식, 나들이
  const notCooking = /(?:^|[^a-z])ep\.?\d|\d+[회화]|키우|재배|농사|심는|텃밭|이유|유래|역사|가격|창업|장사|사장님|장인|달인|효능|먹으면|칼로리|노포|시장에서|투어|여행|뉴스|공식예고편/i;

  function isCookingGuide(v, channelName) {
    const title = String(v.title || '').normalize('NFKC').trim();
    const compact = title.replace(/\s+/g, '');
    const channel = v.channelTitle || channelName || '';
    if (/소스코드|오픈소스|마인크래프트|제작레시피|종이접기|색종이|레고|클레이|점토|뜨개|미니어처|슬라임|모형/.test(compact)) return false;
    const food = dish.test(title) || dish.test(channel) || /셰프|주방|키친|쿠킹|레시피|\b(?:chef|kitchen)\b/i.test(channel);
    const show = cookingShow.test(compact);
    const scene = /하이라이트|클립|방송|본편|명대사|셰프들의|요리배틀|승부|심사위원|명장면|몰아보기|선공개|다시보기|심사평|탈락|결승전|비하인드|인터뷰|토크쇼|미션|대결|예능|먹방|맛집|다큐/i.test(compact);
    const lesson = /(?:만드|굽|손질하|찌|튀기|부치)는(?:법|방법|비법|비결)|만들기|굽기|담그기|끓이기|무치기|이렇게(?:구우|굽|끓이|볶|무치|부치|튀기|삶)|집에서만드세요|따라(?:만들|해보|하기)|집에서재현|초간단|실패없는|이렇게(?:해보|드세|만드)|만들어보세요/.test(compact);
    const cooking = /(?:끓이|볶|삶|담그|무치|데치)는(?:법|방법|비법|비결)|요리(?:교실|강좌|초보|꿀팁|비법|쇼츠)/.test(compact) ||
      /\bhow to (?:cook|bake|fry|roast|grill)\b/i.test(title);
    const recreation = /따라(?:만들|해보|하기)|집에서재현/.test(compact);
    if (show && !recreation && (scene || /\d+회|ep\.?\d+|^\[(?:냉부해?|냉장고를부탁해|흑백요리사)\]/i.test(compact))) return false;
    if (cooking || (lesson && (food || show || recipe.test(title)))) return true;
    // 요리 대결이 아닌 방송은 조리법을 알려 주는 조각이면 뺀다(편스토랑 등)
    if (!show && (recipe.test(compact) && v.recipeDetails || /편스토랑/.test(compact) && /레시피|꿀팁|반찬/.test(compact))) return true;
    if (scene || /브이로그|리뷰|후기|챌린지|체험|실험|공장|제작과정/.test(compact)) return false;
    if (/(?:성공|인생|행복)의?레시피|게임/.test(compact) && !food) return false;
    if (recipe.test(title) || recipe.test(compact)) return true;
    if (show) return false;
    if (v.recipeDetails || (food && /\bhow to make\b/i.test(title))) return true;
    if (notCooking.test(compact)) return false;
    if (dish.test(title) && foodTip.test(compact)) return true;
    // 제목에 조리 표현이 없어도 YouTube 분류가 노하우(26)이거나 요리 채널이면 음식 제목은 조리 영상으로 본다
    if (dish.test(title) && (v.categoryId === '26' || cookChannel.test(channel))) return true;
    return food && /간단한|간편한|황금비율|자취요리|밑반찬|반찬만들|뚝딱|한끼완성|한그릇요리|재료\d+개|\d+가지요리|초보도|밥도둑|맛있게(?:먹|만드)|이렇게만|비법공개/.test(compact);
  }

  function excludeRecommendation(v, channelName) {
    return isMusicTrack(v, channelName) || isCookingGuide(v, channelName);
  }

  // 직접 검색과 저장한 취향은 그대로 두고 자동 탐색에 쓸 검색어만 고른다.
  function recommendationQueries(words) {
    return words.filter(q => cookingShow.test(q) || (!recipe.test(q) && !dish.test(q) &&
      !/^(?:조리|간단한|초간단|끓이는|만드는법|자취요리|맛있게|쿠킹|cook|recipes?)$/i.test(q)));
  }

  // 사용자가 요리를 직접 고르거나 넣어 찾는 경우
  const wantsCooking = q => !!q && !recommendationQueries([q]).length;

  // 이전에 저장된 채널 후보도 같은 조건으로 다시 표시한다. 보관된 원본은 건드리지 않는다.
  function recommendationCard(card) {
    if (!card || isTopicChannel(card.channel?.title)) return null;
    if (!card.videos?.length) return card;
    const videos = card.videos.filter(v => !excludeRecommendation(v, card.channel?.title));
    if (!videos.length) return null;
    return videos.length === card.videos.length ? card : { ...card, videos };
  }

  // 시간당 조회수(올린 지 1시간 미만은 1시간으로)
  function viewsPerHour(v, now) { return (v.views || 0) / Math.max(1, ((now || Date.now()) - v.publishedAt) / 3600e3); }
  // 내 분야 키워드: 쉼표·줄바꿈으로 나눠 중복 없이 최대 8개
  function parseTopics(text) {
    const out = [];
    for (const t of String(text || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean)) if (!out.includes(t)) out.push(t);
    return out.slice(0, 8);
  }
  // 여러 목록을 순위대로 번갈아 합치기(1위들, 2위들 …) — 분야가 고르게 섞인다
  function mergeRoundRobin(lists) {
    const out = [], n = Math.max(0, ...lists.map(l => l.length));
    for (let i = 0; i < n; i++) for (const l of lists) if (i < l.length) out.push(l[i]);
    return out;
  }
  /** 인기 영상 정리: 👎 채널·쇼츠·본 영상(hideSeen) 빼기, 정렬(views|rate|new|chart). */
  function arrangePopular(list, o) {
    const p = Object.assign({ sort: 'chart', noShorts: false, blocked: {}, seen: {}, hideSeen: false, now: Date.now() }, o || {});
    const dup = new Set();
    let out = list.filter(v => v && !dup.has(v.id) && !excludeRecommendation(v) && dup.add(v.id) && !markedChannel(p, v.channelId) && !(p.noShorts && isShort(v)) &&
      !(p.hideSeen && p.seen[v.id]));
    const key = { views: v => v.views || 0, rate: v => viewsPerHour(v, p.now), new: v => v.publishedAt }[p.sort];
    if (key) out = out.slice().sort((a, b) => key(b) - key(a));
    return out;
  }

  function medianViews(videos) {
    const v = videos.map(x => x.views || 0).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : 0;
  }

  // 비율대로 섞기. 한쪽이 모자라면 다른 쪽으로 채우고 알린다.
  function mix(cands, ratio, count) {
    const same = cands.filter(c => c.pool === 'same').sort((a, b) => b.score - a.score);
    const fresh = cands.filter(c => c.pool === 'fresh').sort((a, b) => b.score - a.score);
    let wantFresh = Math.round(count * (1 - ratio));
    let wantSame = count - wantFresh;
    const notes = [];
    if (fresh.length < wantFresh) { notes.push('새 분야 후보가 부족해 같은 결로 채웠습니다.'); wantSame += wantFresh - fresh.length; wantFresh = fresh.length; }
    if (same.length < wantSame) { notes.push('같은 결 후보가 부족해 새 분야로 채웠습니다.'); wantFresh = Math.min(fresh.length, wantFresh + wantSame - same.length); wantSame = same.length; }
    const a = same.slice(0, wantSame), b = fresh.slice(0, wantFresh);
    // 번갈아 놓아 한쪽이 몰리지 않게
    const out = [];
    const step = b.length ? Math.max(1, Math.round((a.length + b.length) / b.length)) : 0;
    let ai = 0, bi = 0;
    for (let i = 0; ai < a.length || bi < b.length; i++) {
      if (bi < b.length && (step && i % step === step - 1 || ai >= a.length)) out.push(b[bi++]);
      else out.push(a[ai++]);
    }
    return { list: out, notes };
  }

  /**
   * 한 번 찾기.
   * client: { channelsByIds(ids), channelByHandle(h), searchChannel(name), uploads(uploadsId, max), videos(ids),
   *           sections(channelId), searchVideos(q, opts) }  — 모두 Promise
   * state: { seeds:[{name,id,title}], liked:{id:meta}, blocked:{id:meta}, subscribed:{id:meta}, shown:{id:[run]},
   *          runCount, genreIndex }
   * opts: { ratio(0~1, 같은 결 비율), count, watched(Map id→횟수), now, minSubs(구독자 하한),
   *         minViews(최근 영상 조회수 중앙값 하한, 기본 minSubs÷5), onProgress(text),
   *         extraRounds(더 찾는 바퀴 수), extraSearches(그때 더 해도 되는 검색 수, 없으면 제한 없음) }
   * 반환: { cards, notes, seeds(갱신), stateUpdate, stopped(한도에 걸려 멈췄으면 안내 글) }
   */
  async function runDiscovery(client, state, opts) {
    const o = Object.assign({ ratio: 0.7, count: 20, now: Date.now(), minSubs: 50000, maxHandles: 40 }, opts || {});
    if (o.minViews == null) o.minViews = Math.round(o.minSubs / 5);
    const progress = o.onProgress || (() => {});
    const watched = o.watched || new Map();
    const run = (state.runCount || 0) + 1;
    const notes = [];

    // 1) 씨앗 ID 정하기(없는 것만 검색)
    const seeds = [], waiting = []; // waiting: 검색 한도 때문에 아직 찾지 못한 씨앗(지우지 않고 다음에 다시 찾는다)
    let stopped = '';
    for (const s of state.seeds || []) {
      if (s.id) { seeds.push(s); continue; }
      if (stopped) { waiting.push(s); continue; }
      progress('씨앗 찾는 중: ' + s.name);
      let found;
      try { found = await client.searchChannel(s.name); }
      catch (e) { if (!isLimit(e)) throw e; stopped = e.message; waiting.push(s); continue; }
      if (found) seeds.push(Object.assign({}, s, { id: found.id, title: found.title, thumb: found.thumb }));
      else notes.push('씨앗 「' + s.name + '」 채널을 찾지 못했습니다.');
    }
    const automatic = [...new Set([...Object.keys(state.liked || {}), ...Object.keys(state.subscribed || {})])];
    // 구독 CSV가 커도 매번 모든 채널의 업로드 목록을 조회하지 않는다.
    const seedLimit = 12;
    for (let i = 0; i < Math.min(automatic.length, seedLimit); i++) {
      const id = automatic[((run - 1) * seedLimit + i) % automatic.length];
      if (!seeds.some(s => s.id === id)) {
        const meta = (state.liked || {})[id] || (state.subscribed || {})[id];
        seeds.push({ name: meta.title, id, title: meta.title, auto: true });
      }
    }
    const seedIds = new Set(seeds.map(s => s.id));
    const seedTitle = id => { const s = seeds.find(x => x.id === id); return s ? (s.title || s.name) : id; };

    const pool = createPool();

    // 2) 출연·합방: 씨앗 최근 영상 제목·설명의 채널 링크
    const handleHits = new Map(); // handle → { seeds:Set, n }
    for (const s of seeds) {
      progress('출연·합방 찾는 중: ' + seedTitle(s.id));
      const items = await client.uploads('UU' + s.id.slice(2), 50);
      for (const it of items) {
        const refs = extractChannelRefs(it.title + '\n' + it.description);
        for (const id of refs.ids) if (id !== s.id) pool.add(id, 'same', 2, seedTitle(s.id) + ' 영상에 나옴').seeds.add(s.id);
        for (const h of refs.handles) {
          const e = handleHits.get(h) || { seeds: new Set(), n: 0 };
          e.seeds.add(s.id); e.n++;
          handleHits.set(h, e);
        }
      }
    }
    const topHandles = [...handleHits.entries()].sort((a, b) => b[1].seeds.size - a[1].seeds.size || b[1].n - a[1].n).slice(0, o.maxHandles);
    for (const [h, e] of topHandles) {
      const ch = await client.channelByHandle(h);
      if (!ch || seedIds.has(ch.id)) continue;
      const names = [...e.seeds].map(seedTitle);
      const c = pool.add(ch.id, 'same', 3 * e.seeds.size + Math.min(3, e.n - 1), names.slice(0, 2).join('·') + ' 영상에 ' + e.n + '번 나옴');
      e.seeds.forEach(x => c.seeds.add(x));
    }

    // 3) 추천 채널(씨앗이 걸어 둔 채널)
    for (const s of seeds) {
      const ids = await client.sections(s.id);
      for (const id of ids) if (id !== s.id) pool.add(id, 'same', 3, seedTitle(s.id) + ' 추천 채널').seeds.add(s.id);
    }

    // 5) 빼기: 씨앗·본 채널·👎·이미 고른 채널·최근 3번 보여 줬는데 반응 없던 채널
    // 다른 기기에서 최근 3일 안에 후보로 나온 채널(이 기기에서 나온 것은 아래 찾기 횟수 규칙을 따른다)
    const elsewhere = id => !(state.shown || {})[id] && (state.shownAt || {})[id] > o.now - 3 * 86400000;
    const listed = o.exclude || new Set(); // 「더 찾기」: 지금 목록에 이미 있는 채널
    const excluded = id => listed.has(id) || elsewhere(id) || seedIds.has(id) || watched.has(id) || markedChannel(state, id) || ((state.shown || {})[id] || []).filter(r => run - r <= 3).length >= 1;

    // 4~7을 한 바퀴로 돌고, 거른 뒤 count에 못 미치면 다음 검색어로 최대 extraRounds 바퀴 더 돈다.
    const after = new Date(o.now - 30 * DAY).toISOString().slice(0, 10) + 'T00:00:00Z';
    const pages = Object.assign({}, state.searchDay === after ? state.searchPages : {});
    const continuations = [];

    const done = new Set(); // 채널 정보까지 받아 본 후보(다음 바퀴에서 다시 보지 않음)
    const cards = [];
    let tooSmall = 0, lowViews = 0, rounds = 0, extra = o.extraSearches == null ? Infinity : o.extraSearches;
    let rot = { runCount: state.runCount, genreIndex: state.genreIndex, sameIndex: state.sameIndex };
    try { for (let round = 0; ; round++) {
      // 4) 최근 30일 인기 영상 검색
      const topics = pickTopics(rot, Object.assign({}, o, { noInterests: round > 0 }));
      const prevRot = rot;
      rot = { runCount: rot.runCount, genreIndex: topics.nextGenreIndex, sameIndex: topics.nextSameIndex };
      rounds = round + 1;
      const requests = continuations.splice(0);
      for (const [list, kind] of [[topics.same, 'same'], [topics.fresh, 'fresh']]) {
        for (const t of list) requests.push({ t, kind });
      }
      const requested = new Set();
      for (const { t, kind } of requests) {
          const key = JSON.stringify([t.q, t.duration, t.order]);
          if (stopped || (round && (requested.size >= 3 || extra <= 0))) break;
          if (requested.has(key)) continue;
          if (pages[key] === null) continue;
          requested.add(key);
          if (round) extra--;
          progress((round ? '후보 ' + cards.length + '개라 더 찾는 중: ' : '검색 중: ') + t.q);
          const params = { publishedAfter: after, videoDuration: t.duration, order: t.order };
          let vids;
          try {
            if (client.searchVideoPage) {
              const page = await client.searchVideoPage(t.q, { ...params, pageToken: pages[key] });
              pages[key] = page.next;
              vids = page.list;
              if (page.next) continuations.push({ t, kind });
            } else vids = await client.searchVideos(t.q, params);
          } catch (e) { // 검색만 막혔다: 씨앗 영상·추천 채널에서 모은 후보로 이어 간다
            if (!isLimit(e)) throw e;
            stopped = e.message; rot = prevRot; // 못 한 검색어는 다음 찾기에서 다시
            break;
          }
          const why = (kind === 'same' ? (t.taste ? '👍 채널 단어 · ' : '') : '새 분야 · ') + '「' + t.q + '」 ' + ORDER_WORD[t.order || 'viewCount'];
          vids.forEach((v, i) => {
            if (!isTopicChannel(v.channelTitle)) pool.add(v.channelId, kind, Math.max(0.5, 2 - i * 0.08), why);
          });
      }
      const need = o.count - cards.length;
      const cands = [...pool.map.values()].filter(c => !done.has(c.id) && !excluded(c.id));

      // 6) 채널 정보(50개씩 1단위) → 구독자·Topic·최소 규모 거르기. 상위 후보만.
      cands.sort((a, b) => b.score - a.score);
      const pre = cands.filter(c => c.pool === 'same').slice(0, need * 4).concat(cands.filter(c => c.pool === 'fresh').slice(0, need * 4));
      pre.forEach(c => done.add(c.id));
      progress('채널 정보 받는 중');
      const infos = pre.length ? await client.channelsByIds(pre.map(c => c.id)) : [];
      const infoById = new Map(infos.map(x => [x.id, x]));
      const detailed = [];
      for (const c of pre) {
        const info = infoById.get(c.id);
        if (!info || isTopicChannel(info.title)) continue;
        if (!info.hiddenSubs && info.subs < o.minSubs) continue;
        if (info.videoCount === 0) continue;
        // 규모가 클수록 위로(같은 연결 점수면 큰 채널 먼저). 구독자 숨김은 중간값.
        detailed.push(Object.assign(c, { info, score: c.score + 1.5 * (info.hiddenSubs ? 0.5 : popularity(info.subs)) }));
      }
      tooSmall += pre.length - detailed.length;

      // 7) 최근 영상 3개(채널당 1단위 + 영상 50개당 1단위), 90일 넘게 쉬면 뺌
      const first = mix(detailed, o.ratio, Math.min(detailed.length, need * 2)).list;
      progress('최근 영상 받는 중');
      const recentIds = new Map();
      for (const c of first) {
        const items = await client.uploads(c.info.uploads, 3);
        recentIds.set(c.id, items.map(x => x.videoId));
      }
      const vids = first.length ? await client.videos([].concat(...recentIds.values())) : [];
      const vidById = new Map(vids.map(v => [v.id, v]));
      for (const c of first) {
        const recent = (recentIds.get(c.id) || []).map(id => vidById.get(id)).filter(v => v && !excludeRecommendation(v, c.info.title));
        if (!recent.length || o.now - recent[0].publishedAt > 90 * DAY) continue;
        const med = medianViews(recent);
        if (med < o.minViews) { lowViews++; continue; } // 구독자는 많아도 요즘 영상이 안 보이는 채널
        const eng = engagement(c.info.hiddenSubs ? 0 : c.info.subs, recent);
        cards.push({ id: c.id, pool: c.pool, score: c.score + eng * 2 + 2 * popularity(med), reasons: c.reasons.slice(0, 3), channel: c.info, videos: recent });
      }
      if (stopped || cards.length >= o.count || round >= (o.extraRounds || 0)) break;
      if (extra <= 0) { notes.push('오늘 남은 검색 횟수를 아끼려고 추가 검색을 줄였습니다.'); break; }
    } } catch (e) { // 더 찾는 바퀴에서 채널 정보가 막히면 앞 바퀴까지 모은 후보를 준다
      if (!isLimit(e) || !cards.length) throw e;
      stopped = e.message;
    }
    if (stopped && cards.length) notes.unshift(stopped + ' 그때까지 모은 후보만 보여 줍니다.');
    const skippedWatched = [...pool.map.keys()].filter(id => watched.has(id)).length;
    const mixed = mix(cards, o.ratio, o.count);
    if (rounds > 1) notes.push('거른 뒤 후보가 모자라 검색을 ' + (rounds - 1) + '번 더 했습니다.');
    notes.push(...mixed.notes);
    if (tooSmall + lowViews) notes.push('구독자 ' + koCount(o.minSubs) + ' 미만이거나 최근 조회수가 적은 채널 ' + (tooSmall + lowViews) + '개는 뺐습니다.');
    if (skippedWatched) notes.push('이미 본 채널 ' + skippedWatched + '개는 뺐습니다.');

    const shown = Object.assign({}, state.shown || {});
    for (const c of mixed.list) shown[c.id] = (shown[c.id] || []).concat(run).slice(-5);
    return {
      cards: mixed.list,
      notes,
      stopped,
      seeds: seeds.filter(s => !s.auto).concat(waiting),
      stateUpdate: { searchDay: after, searchPages: pages, runCount: run, genreIndex: rot.genreIndex, sameIndex: rot.sameIndex, shown },
    };
  }

  // ---- 표시용 ----
  function koCount(n) {
    if (n == null || !isFinite(n)) return '-';
    const f = (v, u) => (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10) + u;
    if (n >= 1e8) return f(n / 1e8, '억');
    if (n >= 1e4) return f(n / 1e4, '만');
    if (n >= 1e3) return f(n / 1e3, '천');
    return String(Math.round(n));
  }

  function timeAgo(ms, now) {
    const d = Math.max(0, (now || Date.now()) - ms);
    const m = d / 60000, h = m / 60, day = h / 24;
    if (m < 60) return Math.max(1, Math.floor(m)) + '분 전';
    if (h < 24) return Math.floor(h) + '시간 전';
    if (day < 7) return Math.floor(day) + '일 전';
    if (day < 30) return Math.floor(day / 7) + '주 전';
    if (day < 365) return Math.floor(day / 30) + '개월 전';
    return Math.floor(day / 365) + '년 전';
  }

  // ISO 8601 길이(PT1H2M3S) → 「1:02:03」
  function duration(iso) {
    const m = String(iso || '').match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return '';
    const h = (+m[1] || 0) * 24 + (+m[2] || 0), mi = +m[3] || 0, s = +m[4] || 0;
    const p = x => String(x).padStart(2, '0');
    return h ? h + ':' + p(mi) + ':' + p(s) : mi + ':' + p(s);
  }

  return { DEFAULT_SEEDS, SAME_TOPICS, NEW_INTERESTS, GENRES, ORDERS, extractChannelRefs, historyChannels, matchSeed,
    markedChannel, subscriptionRows, pickTopics, mix, engagement, popularity, medianViews, extraSearches, isLimit, runDiscovery, POPULAR_CATEGORIES, seconds, isShort, isTopicChannel, isMusicTrack, isCookingGuide, excludeRecommendation, recommendationQueries, wantsCooking, recommendationCard, viewsPerHour, arrangePopular, mergeRoundRobin, parseTopics, koCount, timeAgo, duration, normName };
});
