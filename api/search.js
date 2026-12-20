// 책 검색: /api/search?q=검색어
// YES24_API_KEY가 있으면 예스24 Open API(쪽수·책등 이미지 포함), 없으면 카카오 책 검색을 씁니다.

async function searchYes24(q) {
  const url = `https://apis.yes24.com/v1/goods/itemList?category=BOOK&detail=Y&pageSize=20&query=${encodeURIComponent(q)}`;
  const r = await fetch(url, { headers: { 'X-Api-Key': (process.env.YES24_API_KEY || '').trim() } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.success === false) {
    throw new Error(`예스24 검색 오류 (${data.errorCode || r.status}). YES24_API_KEY를 확인해 주세요.`);
  }
  return (data.data?.items || []).map((d) => ({
    title: d.title,
    author: d.author || '',
    publisher: d.publisher || '',
    isbn: d.isbn13 || d.isbn10 || '',
    pages: d.pages || 0,
    thumbnail: d.cover || '',
    cover: d.cover || '',
    spine: d.sideCover || '',
    link: d.link || ''
  }));
}

async function searchKakao(q) {
  const r = await fetch(
    `https://dapi.kakao.com/v3/search/book?size=20&query=${encodeURIComponent(q)}`,
    { headers: { Authorization: `KakaoAK ${(process.env.KAKAO_REST_API_KEY || '').trim()}` } }
  );
  if (!r.ok) throw new Error(`카카오 검색 오류 (${r.status}). KAKAO_REST_API_KEY를 확인해 주세요.`);
  const data = await r.json();
  return (data.documents || []).map((d) => {
    let cover = d.thumbnail || '';
    const m = cover.match(/[?&]fname=([^&]+)/);
    if (m) {
      try { cover = decodeURIComponent(m[1]); } catch (e) { /* 썸네일 그대로 */ }
    }
    if (cover.startsWith('http://')) cover = 'https://' + cover.slice(7);
    return {
      title: d.title,
      author: (d.authors || []).join(', '),
      publisher: d.publisher,
      isbn: d.isbn,
      pages: 0,
      thumbnail: d.thumbnail,
      cover,
      spine: '',
      link: d.url || ''
    };
  });
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const q = String(req.query?.q || '').trim();
  if (!q) return res.status(400).json({ error: '검색어를 입력해 주세요.' });

  try {
    const useYes24 = !!(process.env.YES24_API_KEY || '').trim();
    const books = useYes24 ? await searchYes24(q) : await searchKakao(q);
    res.status(200).json({ source: useYes24 ? 'yes24' : 'kakao', books });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
