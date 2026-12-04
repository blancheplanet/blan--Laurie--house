import test from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../worker.mjs';
const now=()=>Date.parse('2026-12-04T03:00:00Z'), time=now()/1000;
const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test'};
const issuer='https://test.example.invalid'.replace('test.example.invalid','test.cloudflareaccess.com');
const source='186b8e56-2e18-4c83-b369-768b255a6130';
const id='388e6ac8-2ad5-40f0-a240-ae02fb0f1075';
const env={NOTION_TOKEN:'mock-only',NOTION_DATA_SOURCE_ID:source,CF_ACCESS_TEAM_ORIGIN:issuer,CF_ACCESS_AUDIENCE:'test-audience',ASSETS:{fetch:()=>new Response('reader')}};
async function token(extra={}) {
  const base=Buffer.from(JSON.stringify({alg:'RS256',kid:'test'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({iss:issuer,aud:[env.CF_ACCESS_AUDIENCE],exp:time+3600,iat:time,sub:'reviewer',email:'test@example.invalid',...extra})).toString('base64url');
  return base+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,Buffer.from(base))).toString('base64url');
}
const valid=await token();
const rt=x=>[{type:'text',plain_text:x}];
function page({slug='demo-issue',status='已发行（私人小家）',date='2026-12-02',edited='same',title='样稿'}={}) {
 return {object:'page',id,last_edited_time:edited,properties:{
   '标题':{title:rt(title)},'期号':{rich_text:rt('T.01')},'短链接':{rich_text:rt(slug)},
   '发布日期':{date:{start:date}},'分类':{select:{name:'观察'}},'状态':{status:{name:status}},'私人字段':{rich_text:rt('不对外')}
 }};
}
function fixture({pages=[page()], verify=page(), fail=false, paginated=false}={}) {
 const calls=[];
 const handler=createHandler({now, request:async (url,init)=>{
  const U=new URL(url);
  if(U.origin===issuer)return Response.json({keys:[jwk]});
  assert.equal(U.origin,'https://api.notion.com'); assert.equal(init.headers.Authorization,'Bearer mock-only');
  if(U.pathname.includes('/query')) {
   const body=JSON.parse(init.body); calls.push({query:body});
   assert.deepEqual(body.filter.and[0],{property:'状态',status:{equals:'已发行（私人小家）'}});
   assert.equal(body.filter.and[1].date.on_or_before,'2026-12-04');
   if(fail)return new Response('private upstream diagnostic',{status:429});
   return Response.json(paginated&&!body.start_cursor?{results:[],has_more:true,next_cursor:'test-cursor'}:{results:pages,has_more:false});
  }
  if(U.pathname.endsWith('/children')){
   calls.push({blocks:U.pathname});return Response.json({results:[
    {type:'paragraph',paragraph:{rich_text:[...rt('样稿正文'),{type:'mention',plain_text:'不泄露提及名称'}]}},
    {type:'image',image:{external:{url:'https://example.invalid/private-image'}}},
    {type:'child_page',has_children:true,id,child_page:{title:'不遍历子页'}},
    {type:'heading_2',heading_2:{rich_text:rt('小标题')}}],has_more:false});
  }
  if(U.pathname.startsWith('/v1/pages/')) {calls.push({verify:U.pathname});return Response.json(verify);}
  throw Error('Unexpected route: '+url);
 }});
 const get=(path,jwt=valid,conf=env)=>handler(new Request('https://review.example.invalid'+path,{headers:jwt?{'Cf-Access-Jwt-Assertion':jwt}:{}}),conf);
 return {get,calls};
}
test('private assets and APIs require Access authentication before Notion',async()=>{
 const {get,calls}=fixture();
 assert.equal((await get('/',null)).status,401);
 assert.equal((await get('/api/articles',await token({aud:['another-audience']}))).status,401);
 assert.equal((await get('/api/articles',await token({exp:time-1}))).status,401);
 assert.equal((await get('/api/articles',valid,{})).status,401);
 const allowed=await get('/'); assert.equal(allowed.status,200);assert.match(allowed.headers.get('cache-control'),/private, no-store/);
 assert.equal((await get('/fixtures.mjs')).status,404);
 assert.equal(calls.length,0);
});
test('only privately released and already dated entries with allowed metadata reach list, including pagination',async()=>{
 const {get,calls}=fixture({paginated:true,pages:[page(),page({slug:'another',status:'待审稿'}),page({slug:'old-editorial-rule',status:'已批准发行'}),page({slug:'public-label',status:'已发行（公开）'}),page({slug:'future',date:'2027-01-01'}),page({slug:'same'}),page({slug:'same'})]});
 const r=await get('/api/articles');assert.deepEqual(await r.json(),{items:[{title:'样稿',issue:'T.01',slug:'demo-issue',date:'2026-12-02',category:'观察'}]});
 assert.equal(calls[1].query.start_cursor,'test-cursor');
});
test('article only reads allowed body blocks from a privately released record and rechecks status',async()=>{
 const {get,calls}=fixture();const r=await get('/api/articles/demo-issue');
 assert.deepEqual((await r.json()).body,[{kind:'paragraph',text:'样稿正文'},{kind:'heading',text:'小标题'}]);
 assert.equal(calls.filter(a=>a.blocks).length,1);assert.equal(calls.filter(a=>a.verify).length,1);
});
test('draft direct link and revoked release never return articles',async()=>{
 const a=fixture({pages:[page({status:'待审稿'})]});assert.equal((await a.get('/api/articles/demo-issue')).status,404);assert.equal(a.calls.filter(c=>c.blocks).length,0);
 const b=fixture({verify:page({status:'撤回'})});assert.equal((await b.get('/api/articles/demo-issue')).status,404);
 const c=fixture({verify:page({edited:'different'})});assert.equal((await c.get('/api/articles/demo-issue')).status,404);
});
test('upstream failure gives generic error, with no upstream content or credentials',async()=>{
 const a=fixture({fail:true}); const r=await a.get('/api/articles');assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'temporarily_unavailable'});
 const b=fixture();const e=await b.get('/api/articles',valid,{...env,NOTION_TOKEN:''});assert.equal(e.status,503);
});
