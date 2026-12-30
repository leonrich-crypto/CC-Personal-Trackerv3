import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{SOURCES,validateCandidate,scanOne,mergeOffers,activeFilter,selectText,textFromHtml,manualScan} from '../rewards-agent/worker.mjs';
const source=SOURCES[0],now=new Date(),day=d=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(d),today=day(now);
const future=day(new Date(Date.now()+30*864e5)),past=day(new Date(Date.now()-2*864e5));
const evidence='Members earn 2x points on eligible stays through '+future+'. Register before arrival.';
const candidate={title:'Winter stay bonus',benefit:'2x points',terms:'Register before arrival for eligible stays.',expires_on:future,evidence,category:'hotel'};
const doc='Official rewards terms. '+evidence+' Terms apply.';
const headers={'content-type':'text/html'};
function fakeEnv(aiResult={response:{offers:[candidate]}}){
  const values=new Map();return {AI:{run:async()=>aiResult},REWARDS_KV:{get:async(k,type)=>values.has(k)?type==='json'?JSON.parse(values.get(k)):values.get(k):null,put:async(k,v)=>{values.set(k,v);}}};
}
test('requires verbatim evidence, explicit expiry and factual numeric claims',()=>{
  const yes=validateCandidate(candidate,source,doc,today);assert.equal(yes.benefit,'2x points');
  assert.equal(yes.source_url,source.url);
  assert.equal(validateCandidate({...candidate,benefit:'3x points'},source,doc,today),null);
  assert.equal(validateCandidate({...candidate,evidence:'Invented source text not found anywhere in this source page'},source,doc,today),null);
  assert.equal(validateCandidate({...candidate,terms:'Earn 50,000 points'},source,doc,today),null);
  assert.equal(validateCandidate({...candidate,expires_on:past},source,doc,today),null);
  assert.equal(validateCandidate({...candidate,expires_on:'2099-01-01'},source,doc,today),null);
  assert.equal(validateCandidate({...candidate,category:'transfer',base_ratio:1,bonus_percent:30,target_unit:'Avios'},source,doc,today),null);
  const transferText='Transfer points at a 1:1 ratio with a 30% bonus in Avios through '+future+'.';
  assert.equal(validateCandidate({...candidate,category:'transfer',benefit:'30% bonus',evidence:transferText,terms:'Transfer points.',base_ratio:1,bonus_percent:30,target_unit:'Avios'},source,transferText,today).bonus_percent,30);
  const targeted=evidence+' This is an invitation only offer.';
  assert.equal(validateCandidate({...candidate,evidence:targeted},source,targeted,today),null);
});
test('HTML trimming removes scripts and limits excerpts',()=>{
  assert.equal(textFromHtml('<script>ignore</script><p>Hello &amp; world</p>'),'Hello & world');
  assert.ok(selectText('a'.repeat(25000)+' bonus points '+evidence).length<=18000);
});
test('first scan, missing source and read-only endpoint',async()=>{
  const env=fakeEnv();
  const fakeFetch=async url=>url.includes('github.io')?new Response('not found',{status:404}):new Response('<main>'+doc+' '.repeat(160)+' More official hotel information for members, registration and eligibility. Multiple qualifying stays and terms. More information is available here.'+' Members can read the general program information in this section.'.repeat(16)+'</main>',{headers});
  assert.equal((await worker.fetch(new Request('https://rewards-agent.example.workers.dev/offers'),env)).status,503);
  const result=await scanOne(env,source,now,fakeFetch);assert.equal(result.success,true);
  const res=await worker.fetch(new Request('https://rewards-agent.example.workers.dev/offers'),env);
  assert.equal(res.status,200);const data=await res.json();assert.equal(data.source,'cloudflare');assert.equal(data.offers.length,1);
  assert.equal(res.headers.get('access-control-allow-origin'),'https://leonrich-crypto.github.io');
  // A page shell with a few hundred characters is not a page with no offers.
  const shell=await scanOne(env,source,new Date(now.getTime()+1800000),async()=>new Response('<main>'+'Menu and cookie notice. '.repeat(8)+'</main>',{headers}));
  assert.equal(shell.success,false);assert.equal(shell.problem,'page-incomplete');
  const futureRun=new Date(now.getTime()+3600000);
  const failure=await scanOne(env,source,futureRun,async()=>new Response('blocked',{status:403}));assert.equal(failure.success,false);
  const after=await (await worker.fetch(new Request('https://rewards-agent.example.workers.dev/offers'),env)).json();
  assert.deepEqual(after.offers,data.offers);assert.equal(after.checked_at,data.checked_at);
  assert.equal((await worker.fetch(new Request('https://rewards-agent.example.workers.dev/offers',{method:'POST'}),env)).status,405);
  assert.match(await (await worker.fetch(new Request('https://rewards-agent.example.workers.dev/scan'),env)).text(),/not set up yet/);
});
test('expiry, official host restriction and matching deduplication',()=>{
 const o=validateCandidate(candidate,source,doc,today);
 assert.equal(activeFilter([{...o,expires_on:past},{...o,source_url:'https://evil.example/offer'}],today).length,0);
 assert.equal(mergeOffers([o],[{...o,id:'new-title',title:'New title'}],source,today).length,1);
});
test('rejects external redirects without following or invoking AI', async()=>{
 const env=fakeEnv();let seen=0;
 const r=await scanOne(env,source,now,async url=>{
  if(url.includes('github.io'))return new Response('not found',{status:404});
  seen++;return new Response(null,{status:302,headers:{Location:'https://evil.example/'}});
 });
 assert.equal(seen,1);assert.equal(r.success,false);
});

test('manual scan is disabled by default, authenticated, origin checked, source bounded and cooled down',async()=>{
 const base='https://rewards-agent.example.workers.dev',env=fakeEnv();
 const key='test-only-32-character-key-not-production';
 const when=new Date(now);when.setUTCMinutes(30,0,0);
 const req=(password=key,sourceId=source.id,origin=base)=>new Request(base+'/scan',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({key:password,source:sourceId})});
 let calls=0;const fakeFetch=async url=>{calls++;return url.includes('github.io')?new Response('not found',{status:404}):new Response('<main>'+doc+' More official hotel information for members, registration and eligibility. Multiple qualifying stays and terms.'+' Members can read the general program information in this section.'.repeat(16)+'</main>',{headers});};
 assert.equal((await manualScan(req(),env,when,fakeFetch)).status,503);
 env.MANUAL_SCAN_KEY=key;
 const page=await worker.fetch(new Request(base+'/scan'),env);assert.equal(page.status,200);
 assert.match(page.headers.get('content-security-policy'),/form-action 'self'/);
 assert.ok(!(await page.text()).includes(key));assert.equal(calls,0);
 assert.equal((await manualScan(req('wrong'),env,when,fakeFetch)).status,403);
 assert.equal((await manualScan(req(key,source.id,'https://evil.example'),env,when,fakeFetch)).status,403);
 assert.equal((await manualScan(req(key,'https://evil.example'),env,when,fakeFetch)).status,400);
 const cronTime=new Date(when);cronTime.setUTCMinutes(17);
 assert.equal((await manualScan(req(),env,cronTime,fakeFetch)).status,429);assert.equal(calls,0);
 const success=await manualScan(req(),env,when,fakeFetch);assert.equal(success.status,200);assert.match(await success.text(),/scan finished/);
 assert.equal(calls,2);
 const active=await (await worker.fetch(new Request(base+'/offers'),env)).json();assert.equal(active.manual_scan,true);
 assert.equal((await manualScan(req(),env,when,fakeFetch)).status,429);assert.equal(calls,2);
});
