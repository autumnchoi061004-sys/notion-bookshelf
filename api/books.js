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
  spineColor: '책등 색상'
};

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

// ISBN으로 구글 북스에서 쪽수 찾기 (카카오는 쪽수를 주지 않음)
async function findPages(isbn) {
  const list = String(isbn || '').split(/\s+/).filter(Boolean);
  // ISBN-13을 먼저 시도
  list.sort((a, b) => b.length - a.length);
  for (const code of list) {
    try {
      const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(code)}`);
      if (!r.ok) continue;
      const d = await r.json();
      const n = d.items?.[0]?.volumeInfo?.pageCount;
      if (n) return n;
    } catch (e) { /* 다음 ISBN 시도 */ }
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

  const notion = new Client({ auth: process.env.NOTION_API_KEY });
  const databaseId = process.env.NOTION_DATABASE_ID;

  try {
    // ---------- 책 추가 ----------
    if (req.method === 'POST') {
      const b = await readBody(req);
      const title = String(b.title || '').trim();
      if (!title) return res.status(400).json({ error: '책 제목이 비어 있어요.' });

      const status = b.status === '읽는 중' ? '읽는 중' : '완독';
      let pages = Number(b.pages) || 0;
      if (!pages && b.isbn) pages = await findPages(b.isbn);

      const props = {
        [P.title]: { title: text(title) },
        [P.author]: { rich_text: text(b.author) },
        [P.publisher]: { rich_text: text(b.publisher) },
        [P.status]: { status: { name: status } }
      };
      if (pages) props[P.pages] = { number: pages };
      const date = b.date || (status === '완독' ? todayKST() : '');
      if (date) props[P.date] = { date: { start: date } };
      if (b.cover && /^https:\/\//.test(b.cover)) {
        props[P.cover] = { files: [{ name: 'cover', type: 'external', external: { url: b.cover } }] };
      }
      if (b.spineColor) props[P.spineColor] = { rich_text: text(b.spineColor) };

      const page = await notion.pages.create({
        parent: { database_id: databaseId },
        properties: props,
        ...(b.cover && /^https:\/\//.test(b.cover)
          ? { cover: { type: 'external', external: { url: b.cover } } }
          : {})
      });
      return res.status(200).json({ ok: true, id: page.id, pages });
    }

    // ---------- 책 목록 ----------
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
