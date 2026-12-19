// 카카오 책 검색: /api/search?q=검색어
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const q = String(req.query?.q || '').trim();
  if (!q) return res.status(400).json({ error: '검색어를 입력해 주세요.' });

  try {
    const r = await fetch(
      `https://dapi.kakao.com/v3/search/book?size=20&query=${encodeURIComponent(q)}`,
      { headers: { Authorization: `KakaoAK ${process.env.KAKAO_REST_API_KEY}` } }
    );
    if (!r.ok) {
      return res.status(502).json({ error: `카카오 검색 오류 (${r.status}). KAKAO_REST_API_KEY를 확인해 주세요.` });
    }
    const data = await r.json();

    const books = (data.documents || []).map((d) => {
      // 썸네일 주소에서 원본 이미지 주소를 꺼내 더 큰 표지 사용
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
        thumbnail: d.thumbnail,
        cover
      };
    });

    res.status(200).json({ books });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
