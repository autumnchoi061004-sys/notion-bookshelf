const { Client } = require('@notionhq/client');

// 노션 DB 속성 이름 (DB 속성 이름과 글자 하나까지 같아야 합니다)
const P = {
  title: '책 제목',
  author: '저자',
  publisher: '출판사',
  pages: '총 페이지',
  status: '현황',
  date: '완독일',
  cover: '책 표지',
  spine: '책등 이미지',
  spineColor: '책등 색상',
  link: '링크' // 없으면 저장하지 않습니다
};

const YES24_KEY = () => (process.env.YES24_API_KEY || '').trim();

// 한국 시간 기준 오늘 날짜 (YYYY-MM-DD)
function todayKST() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function text(value) {
  const s = String(value || '').slice(0, 1900);
  return s ? [{ type: 'text', text: { content: s } }] : [];
}

function plain(prop) {
  if (!prop) return '';
  if (prop.rich_text) return prop.rich_text.map((t) => t.plain_text).join('');
  if (prop.select) return prop.select.name || '';
  return '';
}

function fileUrl(prop) {
  const f = prop?.files?.[0];
  return f?.file?.url || f?.external?.url || '';
}

const https = (u) => /^https:\/\//.test(u || '');
const external = (name, url) => ({ files: [{ name, type: 'external', external: { url } }] });

// ---------- 예스24 ----------
function fromYes24(d) {
  if (!d) return null;
  return {
    title: d.title, author: d.author, publisher: d.publisher,
    pages: d.pages || 0, cover: d.cover || '', spine: d.sideCover || '', link: d.link || ''
  };
}

async function yes24ByIsbn(isbn) {
  if (!YES24_KEY()) return null;
  const codes = String(isbn || '').split(/\s+/).filter((c) => c.length === 13);
  for (const code of codes) {
    try {
      const r = await fetch(
        `https://apis.yes24.com/v1/goods/itemDetail?searchType=ISBN13&detail=Y&query=${code}`,
        { headers: { 'X-Api-Key': YES24_KEY() } }
      );
      if (!r.ok) continue;
      const d = await r.json();
      const item = d.data?.items?.[0];
      if (item) return fromYes24(item);
    } catch (e) { /* 다음 ISBN */ }
  }
  return null;
}

async function yes24ByTitle(title, author) {
  if (!YES24_KEY()) return null;
  const q = [title, (author || '').split(',')[0]].filter(Boolean).join(' ');
  try {
    const r = await fetch(
      `https://apis.yes24.com/v1/goods/itemList?category=BOOK&detail=Y&pageSize=5&query=${encodeURIComponent(q)}`,
      { headers: { 'X-Api-Key': YES24_KEY() } }
    );
    if (!r.ok) return null;
    const d = await r.json();
    const items = d.data?.items || [];
    const norm = (s) => String(s || '').replace(/\s|[^\p{L}\p{N}]/gu, '');
    const best = items.find((i) => norm(i.title) === norm(title)) || items[0];
    return fromYes24(best);
  } catch (e) {
    return null;
  }
}

// ISBN으로 구글 북스에서 쪽수 찾기 (마지막 수단)
async function googlePages(isbn) {
  const list = String(isbn || '').split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const code of list) {
    try {
      const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(code)}`);
      if (!r.ok) continue;
      const d = await r.json();
      const n = d.items?.[0]?.volumeInfo?.pageCount;
      if (n) return n;
    } catch (e) { /* 다음 ISBN */ }
  }
  return 0;
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const notion = new Client({ auth: (process.env.NOTION_API_KEY || '').trim() });
  const databaseId = (process.env.NOTION_DATABASE_ID || '').trim();

  try {
    const db = await notion.databases.retrieve({ database_id: databaseId });
    const hasLink = db.properties?.[P.link]?.type === 'url';

    // ---------- 책 추가 ----------
    if (req.method === 'POST') {
      const b = await readBody(req);
      const title = String(b.title || '').trim();
      if (!title) return res.status(400).json({ error: '책 제목이 비어 있어요.' });

      let pages = Number(b.pages) || 0;
      let spine = https(b.spine) ? b.spine : '';
      let cover = https(b.cover) ? b.cover : '';
      let link = https(b.link) ? b.link : '';

      // 검색 결과에 쪽수나 책등이 없으면 ISBN으로 예스24에서 다시 찾기
      if (b.isbn && (!pages || !spine)) {
        const y = await yes24ByIsbn(b.isbn);
        if (y) {
          pages = pages || y.pages;
          spine = spine || y.spine;
          if (y.link && (!link || /kakao|daum/.test(link))) link = y.link;
          cover = cover || y.cover;
        }
      }
      if (!pages && b.isbn) pages = await googlePages(b.isbn);

      const status = b.status === '읽는 중' ? '읽는 중' : '완독';
      const props = {
        [P.title]: { title: text(title) },
        [P.author]: { rich_text: text(b.author) },
        [P.publisher]: { rich_text: text(b.publisher) },
        [P.status]: { status: { name: status } }
      };
      if (pages) props[P.pages] = { number: pages };
      const date = b.date || (status === '완독' ? todayKST() : '');
      if (date) props[P.date] = { date: { start: date } };
      if (cover) props[P.cover] = external('cover', cover);
      if (spine) props[P.spine] = external('spine', spine);
      if (b.spineColor) props[P.spineColor] = { rich_text: text(b.spineColor) };
      if (hasLink && link) props[P.link] = { url: link };

      const page = await notion.pages.create({
        parent: { database_id: databaseId },
        properties: props,
        ...(cover ? { cover: { type: 'external', external: { url: cover } } } : {})
      });
      return res.status(200).json({ ok: true, id: page.id, pages, spine: !!spine });
    }

    // ---------- 책 목록 읽기 ----------
    const results = [];
    let cursor;
    do {
      const r = await notion.databases.query({
        database_id: databaseId,
        sorts: [{ property: P.date, direction: 'ascending' }],
        start_cursor: cursor,
        page_size: 100
      });
      results.push(...r.results);
      cursor = r.has_more ? r.next_cursor : undefined;
    } while (cursor);

    // ---------- 빈 정보 채우기: /api/books?fill=1 ----------
    // 이미 등록된 책 중 쪽수나 책등 이미지가 빈 책을 예스24에서 찾아 채웁니다 (한 번에 최대 15권)
    if (req.query?.fill) {
      if (!YES24_KEY()) return res.status(400).json({ error: 'YES24_API_KEY가 필요해요.' });
      const todo = results.filter((p) => {
        const pr = p.properties;
        return !pr[P.pages]?.number || !(pr[P.spine]?.files || []).length;
      }).slice(0, 15);
      const report = [];
      for (const page of todo) {
        const pr = page.properties;
        const title = pr[P.title]?.title?.map((t) => t.plain_text).join('') || '';
        const y = await yes24ByTitle(title, plain(pr[P.author]));
        if (!y) { report.push({ title, result: '못 찾음' }); continue; }
        const update = {};
        if (!pr[P.pages]?.number && y.pages) update[P.pages] = { number: y.pages };
        if (!(pr[P.spine]?.files || []).length && https(y.spine)) update[P.spine] = external('spine', y.spine);
        if (!(pr[P.cover]?.files || []).length && https(y.cover)) update[P.cover] = external('cover', y.cover);
        if (hasLink && !pr[P.link]?.url && https(y.link)) update[P.link] = { url: y.link };
        if (Object.keys(update).length) {
          await notion.pages.update({ page_id: page.id, properties: update });
          report.push({ title, result: `채움 → ${y.title}`, filled: Object.keys(update) });
        } else {
          report.push({ title, result: '채울 정보 없음' });
        }
      }
      return res.status(200).json({ checked: todo.length, report });
    }

    const books = results.map((page) => {
      const props = page.properties;
      const finishDate = props[P.date]?.date?.start || '';
      return {
        id: page.id,
        url: page.url,
        title: props[P.title]?.title?.map((t) => t.plain_text).join('') || '제목 없음',
        author: plain(props[P.author]),
        year: finishDate ? finishDate.substring(0, 4) : '미정',
        pages: props[P.pages]?.number || 0,
        status: props[P.status]?.status?.name || props[P.status]?.select?.name || '',
        spineImg: fileUrl(props[P.spine]),
        coverImg: fileUrl(props[P.cover]),
        spineColor: plain(props[P.spineColor])
      };
    });

    res.status(200).json({ books });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
