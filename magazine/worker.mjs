const VERSION = '2025-09-03';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const slugFormat = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const teamFormat = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
const props = {title:'标题',issue:'期号',date:'发布日期',category:'分类',slug:'短链接',status:'状态'};
const RELEASED = '已发行（私人小家）';
const ENCODER = new TextEncoder(), DECODER = new TextDecoder();
const baseHeaders = {
  'Cache-Control':'private, no-store, max-age=0',
  'X-Content-Type-Options':'nosniff',
  'X-Robots-Tag':'noindex, nofollow, noarchive',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
};
function json(value, status=200) {
  return Response.json(value,{status,headers:baseHeaders});
}
function decode64(s) {
  if(!/^[A-Za-z0-9_-]+$/.test(s)) throw Error('invalid input');
  return Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')), x=>x.charCodeAt(0));
}
function decodeJson(s) { return JSON.parse(DECODER.decode(decode64(s))); }
let keyCache;
async function isAuthorized(req, env, request, now) {
  const team=env.CF_ACCESS_TEAM_ORIGIN, aud=env.CF_ACCESS_AUDIENCE;
  if(!teamFormat.test(team||'') || typeof aud!=='string' || !aud || /\s/.test(aud)) return false;
  const token=req.headers.get('Cf-Access-Jwt-Assertion') || '';
  if(token.length>8192) return false;
  try {
    const [a,b,c,...extra]=token.split('.');
    if(!a||!b||!c||extra.length) return false;
    const header=decodeJson(a), claims=decodeJson(b), t=Math.floor(now/1000);
    if(header.alg!=='RS256'||typeof header.kid!=='string'||claims.iss!==team ||
       !(Array.isArray(claims.aud)?claims.aud:[claims.aud]).includes(aud) ||
       !Number.isFinite(claims.exp)||claims.exp<=t || !Number.isFinite(claims.iat)||claims.iat>t+30 ||
       (claims.nbf!==undefined && (!Number.isFinite(claims.nbf)||claims.nbf>t+30)) ||
       typeof claims.email!=='string'||!claims.email || !claims.sub) return false;
    if(!keyCache||keyCache.team!==team||keyCache.until<t||!keyCache.keys.some(x=>x.kid===header.kid)) {
      const res=await request(team+'/cdn-cgi/access/certs',{redirect:'error',signal:AbortSignal.timeout(5000)});
      if(!res.ok) return false;
      const body=await res.json();
      if(!Array.isArray(body.keys)) return false;
      keyCache={team,until:t+300,keys:body.keys};
    }
    const jwk=keyCache.keys.find(x=>x.kid===header.kid&&x.kty==='RSA');
    if(!jwk) return false;
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode64(c),ENCODER.encode(a+'.'+b));
  } catch {return false;}
}
function rich(items) {
  if(!Array.isArray(items)) return '';
  return items.filter(x=>x.type==='text').map(x=>x.plain_text ?? x.text?.content ?? '').join('');
}
function validSlug(s) {return typeof s==='string'&&s.length<=72&&slugFormat.test(s);}
function metadata(page,today) {
  const p=page?.properties;
  if(page?.object!=='page'||page.archived||page.in_trash||!uuid.test(page.id||'')||!p||
    p[props.status]?.status?.name!==RELEASED) return null;
  const title=rich(p[props.title]?.title).trim(), issue=rich(p[props.issue]?.rich_text).trim();
  const slug=rich(p[props.slug]?.rich_text).trim(), date=p[props.date]?.date?.start, category=p[props.category]?.select?.name;
  if(!title||title.length>140||!issue||issue.length>30||!validSlug(slug)||!category||
      typeof date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||date>today) return null;
  return {id:page.id,edited:page.last_edited_time,public:{title,issue,slug,date,category}};
}
function notionClient(env,request) {
  if(!env.NOTION_TOKEN||!uuid.test(env.NOTION_DATA_SOURCE_ID||'')) throw Error('not configured');
  return async (path,body) => {
    const res=await request('https://api.notion.com/v1'+path,{
      method:body?'POST':'GET', redirect:'error', signal:AbortSignal.timeout(7000),
      headers:{Authorization:'Bearer '+env.NOTION_TOKEN,'Notion-Version':VERSION,'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})
    });
    if(!res.ok) throw Error('notion unavailable');
    return res.json();
  };
}
async function released(notion,source,today,slug=null) {
  const filters=[{property:props.status,status:{equals:RELEASED}},{property:props.date,date:{on_or_before:today}}];
  if(slug) filters.push({property:props.slug,rich_text:{equals:slug}});
  const items=[];
  let cursor;
  for(let i=0;i<8;i++){
    const v=await notion('/data_sources/'+source+'/query',{
      filter:{and:filters},page_size:100,
      sorts:[{property:props.date,direction:'descending'}],...(cursor?{start_cursor:cursor}:{})
    });
    if(!Array.isArray(v.results)) throw Error('invalid source');
    for(const page of v.results) {
      const x=metadata(page,today);
      if(x&&(!slug||x.public.slug===slug)) items.push(x);
    }
    if(!v.has_more) return items;
    if(!v.next_cursor||v.next_cursor===cursor) throw Error('invalid cursor');
    cursor=v.next_cursor;
  }
  throw Error('too many issues');
}
const safeKinds={paragraph:'paragraph',heading_1:'heading',heading_2:'heading',heading_3:'subheading',quote:'quote',bulleted_list_item:'bullet',numbered_list_item:'number',divider:'divider'};
async function readBody(notion,id) {
  const result=[]; let calls=0, total=0;
  async function visit(target,depth) {
    let cursor;
    if(depth>5) throw Error('too deeply nested');
    do {
      if(++calls>15) throw Error('article too large');
      const q=new URLSearchParams({page_size:'100'});
      if(cursor)q.set('start_cursor',cursor);
      const v=await notion('/blocks/'+target+'/children?'+q);
      if(!Array.isArray(v.results)) throw Error('invalid blocks');
      for(const block of v.results) {
        if(++total>450) throw Error('article too large');
        const kind=Object.hasOwn(safeKinds,block.type)?safeKinds[block.type]:null;
        if(!kind||block.in_trash||block.archived) continue; // no linked/synced pages, embeds, attachments, or mentions
        const text=rich(block[block.type]?.rich_text);
        if(text||kind==='divider')result.push({kind,text});
        if(block.has_children&&uuid.test(block.id||'')) await visit(block.id,depth+1);
      }
      if(v.has_more&&(!v.next_cursor||v.next_cursor===cursor)) throw Error('invalid cursor');
      cursor=v.has_more?v.next_cursor:null;
    } while(cursor);
  }
  await visit(id,0);
  return result;
}
const paths = new Set(['/','/index.html','/reader.mjs','/style.css']);
export function createHandler({request=fetch, now=Date.now}={}) {
  return async (req, env) => {
    if(req.method!=='GET') return json({error:'method_not_allowed'},405);
    const url=new URL(req.url), path=url.pathname;
    if(!await isAuthorized(req,env,request,now())) return json({error:'access_required'},401);
    if(paths.has(path)) {
      if(!env.ASSETS) return json({error:'unavailable'},503);
      const response=await env.ASSETS.fetch(req);
      const headers=new Headers(response.headers);
      for(const [k,v] of Object.entries(baseHeaders)) headers.set(k,v);
      return new Response(response.body,{status:response.status,headers});
    }
    const slug=path.startsWith('/api/articles/')?path.slice('/api/articles/'.length):null;
    if(path!=='/api/articles'&&!validSlug(slug)) return json({error:'not_found'},404);
    try {
      const t=new Date(now()+8*60*60*1000).toISOString().slice(0,10);
      const notion=notionClient(env,request);
      const items=await released(notion,env.NOTION_DATA_SOURCE_ID,t,slug);
      if(!slug) {
        const counts=new Map();
        for(const x of items) counts.set(x.public.slug, (counts.get(x.public.slug)||0)+1);
        return json({items:items.filter(x=>counts.get(x.public.slug)===1).map(x=>x.public)});
      }
      if(items.length!==1) return json({error:'not_found'},404);
      const x=items[0], body=await readBody(notion,x.id);
      const check=metadata(await notion('/pages/'+x.id),t);
      if(!check||check.public.slug!==slug||check.edited!==x.edited) return json({error:'not_found'},404);
      return json({...x.public,body});
    } catch {return json({error:'temporarily_unavailable'},503);}
  };
}
export default {fetch:createHandler()};
