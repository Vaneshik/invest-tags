import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {AccessError} from './invest.mjs';

export function web(origin,links,connect,username) {
  const html = readFileSync(new URL('./index.html',import.meta.url));
  const js = readFileSync(new URL('./link.js',import.meta.url));
  return createServer({requestTimeout:15000},async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    // no-referrer makes native POST forms send Origin: null, even on this site.
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    function send(status,body,type='text/plain') {
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8'});
      res.end(body);
    }
    if (req.method==='GET' && req.url==='/') return send(200,html,'text/html');
    if (req.method==='GET' && req.url==='/link.js') return send(200,js,'text/javascript');
    if (req.method!=='POST' || req.url!=='/connect') return send(404,'');
    const mediaType=req.headers['content-type']?.split(';',1)[0].trim().toLowerCase();
    if (req.headers.origin!==origin || mediaType!=='application/x-www-form-urlencoded')
      return send(403,'Не удалось подтвердить адрес страницы. Запросите /connect и откройте ссылку в обычном браузере.');
    try {
      let body='';
      for await (const chunk of req) {
        body+=chunk;
        if (body.length>4096) return send(413,'');
      }
      const form=new URLSearchParams(body);
      const token=form.get('token')?.trim();
      if (!/^[!-~]{10,512}$/.test(token) || form.get('consent')!=='yes') return send(400,'Проверьте форму.');
      const id=links.consume(form.get('code'));
      if (!id) return send(410,'Ссылка недействительна. Запросите /connect ещё раз.');
      const {count,stamp,values,notified}=await connect(id,token);
      send(200,JSON.stringify({count,stamp,values,notified,username}),'application/json');
    } catch (e) {
      send(400,e instanceof AccessError ?
        'Нужен отдельный токен только для чтения. Если вы ввели торговый токен, отзовите его в банке. Запросите /connect заново.' :
        'Не удалось проверить счета или участие в чате. Проверьте токен и запросите /connect заново.');
    }
  });
}
