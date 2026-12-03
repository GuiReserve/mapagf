// Manchetes de saneamento: lê os RSS públicos de fontes confiáveis e guarda na tabela noticias.
// Roda a cada 15 min (pg_cron) e quando alguém aperta "Atualizar". No mínimo 3 min entre execuções.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// [chave, nome, url, filtrar?]  filtrar = feed geral: só entra o que é de saneamento
const FEEDS: [string, string, string, boolean][] = [
  ['tratabrasil', 'Instituto Trata Brasil', 'https://tratabrasil.org.br/feed/', false],
  ['aesbe', 'Aesbe', 'https://aesbe.org.br/feed/', false],
  ['abcon', 'ABCON SINDCON', 'https://abconsindcon.com.br/feed/', false],
  ['abes', 'ABES', 'https://abes-dn.org.br/feed/', false],
  ['infra', 'Agência iNFRA', 'https://agenciainfra.com/blog/feed/', true],
  ['agbrasil', 'Agência Brasil', 'https://agenciabrasil.ebc.com.br/rss/ultimasnoticias/feed.xml', true],
  ['senado', 'Agência Senado', 'https://www12.senado.leg.br/noticias/feed/todasnoticias/RSS', true],
  ['brasil61', 'Brasil 61', 'https://brasil61.com/rss', true],
];
// no título ou na categoria
const TEMA = /saneamento|esgot|água tratada|agua tratada|abastecimento de água|perdas? de água|tratamento de água|estação de tratamento|\bETE\b|adutora|marco (legal )?do saneamento|tarifas? de água|água e esgoto|\b(sabesp|copasa|sanepar|embasa|cagece|compesa|saneago|casan|corsan|cedae|caesb|cesan|cagepa|caern|caema|casal|agespisa|saneatins|sanesul|cosanpa|cosama|aegea|iguá|brk ambiental|águas do brasil|águas do rio)\b/i;
// pautas de agenda que não são notícia
const RUIDO = /^palestrante confirmad/i;

const ent = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;|&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();
const tag = (x: string, t: string) => { const m = x.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'i')); return m ? ent(m[1]) : ''; };
const tags = (x: string, t: string) => [...x.matchAll(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'gi'))].map(m => ent(m[1])).join(' ');

async function le([chave, nome, url, filtrar]: [string, string, string, boolean]) {
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'MapaGF-Saneamento/1.0 (leitor de RSS)', Accept: 'application/rss+xml, application/xml, text/xml' } });
    if (!r.ok) return { chave, erro: r.status, itens: [] };
    const xml = await r.text();
    const itens = [];
    for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
      const it = m[0], titulo = tag(it, 'title'), link = tag(it, 'link') || tag(it, 'guid');
      if (!titulo || !/^https?:\/\//.test(link) || RUIDO.test(titulo)) continue;
      if (filtrar && !TEMA.test(titulo + ' | ' + tags(it, 'category'))) continue;
      const d = new Date(tag(it, 'pubDate') || tag(it, 'dc:date') || Date.now());
      const data = isNaN(+d) ? new Date() : d;
      if (data.getTime() > Date.now() + 864e5) continue;
      itens.push({ url: link, titulo: titulo.slice(0, 400), fonte: nome, data: data.toISOString(), mes: data.toISOString().slice(0, 7), origem: chave });
    }
    return { chave, itens };
  } catch (e) { return { chave, erro: String((e as Error).message || e), itens: [] }; } finally { clearTimeout(to); }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const adm = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const agora = new Date();
    const { data: b } = await adm.from('noticias_buscas').select('buscado_em').eq('mes', 'feeds').maybeSingle();
    if (b && agora.getTime() - new Date(b.buscado_em).getTime() < 3 * 60e3) return resp({ pulou: true, buscado_em: b.buscado_em });
    await adm.from('noticias_buscas').upsert({ mes: 'feeds', buscado_em: agora.toISOString(), ate: agora.toISOString(), qtd: 0, obs: 'rodando' });
    const res = await Promise.all(FEEDS.map(le));
    const vistos = new Map<string, Record<string, string>>();
    res.forEach(r => r.itens.forEach(i => { if (!vistos.has(i.url)) vistos.set(i.url, i); }));
    const linhas = [...vistos.values()];
    let novos = 0;
    if (linhas.length) {
      const { data: ja } = await adm.from('noticias').select('url').in('url', linhas.map(l => l.url));
      const tem = new Set((ja || []).map(x => x.url));
      const nv = linhas.filter(l => !tem.has(l.url)).sort((a, z) => a.data.localeCompare(z.data));
      novos = nv.length;
      if (nv.length) { const { error } = await adm.from('noticias').insert(nv); if (error) throw error; }
    }
    const erros = res.filter(r => r.erro).map(r => `${r.chave}: ${r.erro}`);
    await adm.from('noticias_buscas').upsert({ mes: 'feeds', buscado_em: agora.toISOString(), ate: agora.toISOString(), qtd: novos, obs: erros.join('; ') || null });
    return resp({ lidas: linhas.length, novos, erros, porFonte: Object.fromEntries(res.map(r => [r.chave, r.itens.length])) });
  } catch (e) {
    return resp({ erro: String((e as Error).message || e) }, 500);
  }
});
