const url = 'https://tv.fakings.com/video/fakings-mi-mujer-necesita-3-pollas-para-reventarla-ayudala-por-favor-tranquilo-ponte-comodo-ejem-cornudo-';

async function test() {
  const htmlRes = await fetch(url);
  const html = await htmlRes.text();

  const mp4Match = html.match(/https?:\/\/[^\s"'<>]+\.mp4[^\s"'<>]*/gi);
  if (mp4Match) {
      let videoUrl = mp4Match[0].replace(/\\u0026/g, '&').replace(/\\+$/, '');
      
      const getRes = await fetch(videoUrl, { method: 'GET' });
      console.log("GET without headers:", getRes.status);
      console.log("Content-Type:", getRes.headers.get('content-type'));
  }
}
test();
