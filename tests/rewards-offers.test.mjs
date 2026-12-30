import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import http from 'node:http';
import fs from 'node:fs';
const require=createRequire(import.meta.url), {chromium}=require('playwright'), axe=require.resolve('axe-core/axe.min.js');
const browser=await chromium.launch();
const html=fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'..','index.html'));
const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(html);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+server.address().port+'/?demo=1';
const date=d=>d.toISOString().slice(0,10), now=new Date(), yesterday=date(new Date(Date.now()-2*864e5)), future=date(new Date(Date.now()+864e5*30));
const base={program:'Demo program',title:'Example offer',benefit:'2× points',terms:'Demo only',source_url:'https://example.com/offer',verified_on:yesterday,expires_on:future};
const feed={version:1,checked_at:now.toISOString(),offers:[
  {...base,id:'hotel-1',category:'hotel',found_on:'Demo <b>Blog</b>'},
  {...base,id:'transfer-1',category:'transfer',base_ratio:1,bonus_percent:30,target_unit:'miles'},
  {...base,id:'expired',category:'airline',expires_on:yesterday},
  {...base,id:'unsafe',category:'card',source_url:'javascript:alert(1)'}
]};
try{
 for(const width of [320,390,1440]){
  const ctx=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'}), page=await ctx.newPage();
  let requests=0,fail=false,workerEnabled=false,workerFail=false,workerCalls=0;
  await page.route('**/*',route=>new URL(route.request().url()).origin===new URL(url).origin?route.continue():route.abort());
  await page.route('**/rewards-offers.json',route=>{requests++;return route.fulfill({status:fail?503:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify(feed)});});
  await page.route('**/rewards-worker.json',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({version:1,endpoint:workerEnabled?'https://rewards-agent.test.workers.dev/offers':null})}));
  await page.route('https://rewards-agent.test.workers.dev/offers',route=>{workerCalls++;
    assert.equal(route.request().headers().authorization,undefined);
    return route.fulfill({status:workerFail?503:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify({...feed,source:'cloudflare',manual_scan:true})});
  });
  await page.goto(url);await page.waitForFunction(()=>document.documentElement.classList.contains('v2-ready'));
  assert.equal(await page.evaluate(async()=>{try{await fetch('/private');return false;}catch{return true;}}),true,'demo private requests remain blocked');
  await page.evaluate(()=>{switchTab('rewards');v2RewardsView('discover');});
  await page.waitForFunction(()=>document.querySelectorAll('#rewards-public-panel article').length===2);
  assert.equal(requests,1);
  assert.equal(await page.locator('#rewards-public-panel a').count(),2);
  const cards=await page.locator('#rewards-public-panel article').allTextContents();
  assert.equal(cards.filter(t=>/Read on Demo <b>Blog<\/b>/.test(t)&&/not the program itself/.test(t)&&!/Official offer/.test(t)).length,1,'another site is never called official');
  assert.equal(cards.filter(t=>/Official offer/.test(t)).length,1);
  if(process.env.SHOTS&&width===390)await page.locator('#rewards-public-panel').screenshot({path:process.env.SHOTS+'/offers.png'});
  await page.addScriptTag({path:axe});
  for(const theme of ['dark','light']){
    await page.evaluate(t=>setV2Theme(t),theme); await page.waitForTimeout(400);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'no overflow '+width+' '+theme);
    const violations=await page.evaluate(async()=> (await axe.run('#rewards-public-panel',{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(v=>v.id));assert.deepEqual(violations,[]);
  }
  await page.locator('[data-rw-filter=transfer]').click();
  assert.equal(await page.locator('#rewards-public-panel article').count(),1);
  await page.locator('#rewards-public-panel summary').filter({hasText:'Estimate transferred points'}).click();
  await page.locator('[data-rw-transfer]').fill('10000');
  assert.match(await page.locator('#rewards-public-panel output').textContent(),/13,000 miles/);
  await page.locator('[data-rw-filter=airline]').click();
  assert.equal(await page.locator('#rewards-public-panel article').count(),0);
  fail=true;await page.locator('[data-rw-refresh]').click();
  await page.waitForFunction(()=>document.querySelector('#rewards-public-panel .rw-offer-status').textContent.includes('Could not refresh'));
  await page.locator('[data-rw-filter=all]').click();
  assert.equal(await page.locator('#rewards-public-panel article').count(),2);
  {
    fail=false;workerEnabled=true;
    await page.locator('[data-rw-refresh]').click();
    await page.waitForFunction(()=>document.querySelector('#rewards-public-panel .rw-offer-status').textContent.includes('Independent agent'));
    assert.equal(workerCalls,1);
    assert.equal(await page.locator('[data-rw-scan]').getAttribute('href'),'https://rewards-agent.test.workers.dev/scan');
    assert.equal(await page.locator('[data-rw-scan]').getAttribute('target'),'_blank');
    for(const theme of ['dark','light']){
      await page.evaluate(t=>setV2Theme(t),theme); await page.waitForTimeout(400);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      assert.deepEqual(await page.evaluate(async()=> (await axe.run('#rewards-public-panel',{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))),[]);
    }
    workerFail=true;
    await page.locator('[data-rw-refresh]').click();
    await page.waitForFunction(()=>document.querySelector('#rewards-public-panel .rw-offer-status').textContent.includes('Backup feed'));
    assert.equal(await page.locator('[data-rw-scan]').count(),0);
    assert.equal(await page.locator('#rewards-public-panel article').count(),2);
  }
  await page.locator('[data-v2-rwview=earned]').click();
  assert.equal(await page.locator('#rewards-public-panel').isVisible(),false);
  assert.equal(await page.locator('#rewards-public-teaser').isVisible(),true);
  await ctx.close();
 }
 console.log('ok - public feed, expiry, unsafe links, filters, transfer math, refresh failure, phone/laptop layouts');
}finally{await browser.close();server.close();}
