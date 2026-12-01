const assert = require('node:assert/strict');
const fs = require('node:fs');
module.exports = async (app, root) => {
 const p = app.plugins.plugins['research-agent-reader'];
 const pause = () => new Promise(r => setTimeout(r, 80));
 const wait = async (test, label) => { for(let i=0;i<100;i++){if(test())return;await pause();}throw Error(label); };
 const saved = {read:p.readDashboardCuration, service:p.getCurationService, backend:p.createReadingBackend, http:p.providerHttpRequest};
 let calls=0, v;
 const close = () => { for (const m of [...p.curationModals]) m.close(); };
 globalThis.__summaryCleanup = async () => { close(); p.readDashboardCuration=saved.read;p.getCurationService=saved.service;p.createReadingBackend=saved.backend;p.providerHttpRequest=saved.http; };
 try {
  p.createReadingBackend=p.providerHttpRequest=()=>{calls++;throw Error('unexpected model call');};
  const real = await p.readDashboardCuration();
  let summaryReads = 0;
  p.readDashboardCuration=async()=>{summaryReads++;throw Error('unexpected dashboard summary read');};
  await p.activateDashboardView();
  v=app.workspace.getLeavesOfType('agent-dashboard-research-vault')[0].view;
  v.renderDashboard();
  assert.ok(v.contentEl.querySelector('[data-action-id="paper-library"]'));
  assert.equal(v.contentEl.querySelector('.agent-dashboard-followup'),null);
  assert.equal(summaryReads,0);
  const revisions = new Map(['one','two'].map((id,i)=>[id,{id,state:'applied',created:'2026-09-11T00:00:00Z',writes:[{role:'target',path:`wiki/concepts/${id}.md`,before:'old',after:'new'}]}]));
  const reviews = new Map([['interrupted',{state:'interrupted',updated:'2026-09-11',context:{title:'恢复后的生成记录',target:{path:'wiki/concepts/sample.md'},nodeIds:['n']},suggestions:[]}]]);
  p.getCurationService=()=>({reviews,revisions,errors:[],activeCount:0,changesPending:false,subscribe:()=>()=>{},ready:async()=>{}});
  p.openKnowledgeMaintenance({tab:'history',revisionId:'one'});
  await wait(()=>document.querySelector('.curation-record'),'exact revision');
  assert.equal(document.querySelectorAll('.curation-record').length,1);
  assert.match(document.querySelector('.curation-record').textContent,/one.md/);
  [...document.querySelectorAll('.curation-tabs button')].find(b=>b.textContent==='修订记录').click();
  await wait(()=>document.querySelectorAll('.curation-record').length===2,'all history');close();
  revisions.delete('one');p.openKnowledgeMaintenance({tab:'history',revisionId:'one'});
  await wait(()=>document.querySelector('.curation-maintenance-body')?.textContent.includes('未跳到其他记录'),'missing revision');
  assert.equal(document.querySelectorAll('.curation-record').length,0);close();
  p.openKnowledgeMaintenance({tab:'activity'});
  await wait(()=>document.querySelector('.curation-record')?.textContent.includes('恢复后的生成记录'),'interrupted generation remains reachable');close();
  for(const [id,tab] of [['pending','待审阅'],['stale','需复查'],['history','修订记录']]){
   p.openKnowledgeMaintenance({tab:id});
   await wait(()=>document.querySelector('.curation-tabs [aria-pressed="true"]')?.textContent===tab,id);close();
  }
  assert.equal(calls,0);
  const result={version:p.manifest.version,realSavedSummary:real,exactRevision:true,missingRevision:true,allHistory:true,interruptedGeneration:true,homeSummaryReads:summaryReads,modelCalls:calls};
  fs.writeFileSync(root+'/observations.json',JSON.stringify(result,null,2));return result;
 } catch(e) {await globalThis.__summaryCleanup();throw e;}
};
