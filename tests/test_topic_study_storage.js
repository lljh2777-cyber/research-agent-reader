"use strict";
// Isolated real files are retained, including partial writes. No deletion or live models.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {loadReading}=require('./reading-test-helpers');
const {FileSourceStorage}=loadReading('sources/storage.ts');
const {TopicSessionStore}=loadReading('topic-learning/store.ts');
const {TopicLearningService}=loadReading('topic-learning/service.ts');
const {TopicStudyStore,TOPIC_STUDY_DIRECTORY}=loadReading('topic-learning/study-store.ts');
const {TopicStudyService}=loadReading('topic-learning/study-service.ts');
const {TopicStudyExports}=loadReading('topic-learning/export.ts');
const {TopicWorkspaceController}=loadReading('topic-learning/workspace.ts');
const {comparisonColumns}=loadReading('topic-learning/comparison.ts');
const open=root=>{const io=new FileSourceStorage(root),topics=new TopicLearningService(new TopicSessionStore(io)),store=new TopicStudyStore(io);return{io,topics,store,service:new TopicStudyService(store,topics)}};
(async()=>{
 if(process.argv[2]==='probe'){
  const f=open(process.argv[3]),expected=JSON.parse(await fs.readFile(path.join(process.argv[3],'expected.json'),'utf8'));
  const h=await f.store.read(expected.session.id,expected.routeDigest);assert.deepEqual(h.study,expected);assert.equal(h.pending.length,1);assert.deepEqual(h.errors,[]);
  assert.equal(h.study.nodes[0].understanding.state,'revisit');const exports=new TopicStudyExports(f.service,f.io),review=await exports.review(expected.session.id,expected.routeDigest,expected.head,'session','');assert.equal(review.existing,'same');assert.match(review.text,/还想再看/);
  const {id,route}=JSON.parse(await fs.readFile(path.join(process.argv[3],'comparison.json'),'utf8'));
  const catalog=new TopicWorkspaceController(f.topics,()=>{},f.store);
  await catalog.refresh();
  assert.equal(catalog.reviewCount,3);
  const quiz=catalog.reviewQueue().find(row=>row.interaction==='feedback');
  assert.equal(quiz.question,'样本有多少人？');
  const pairedStudy=await f.service.get(quiz.topicId,quiz.route);
  const reply=pairedStudy.nodes.find(n=>n.id===quiz.nodeId);
  assert.equal(reply.question,'我认为有 57 人');
  assert.equal(pairedStudy.nodes.find(n=>n.id===reply.parentId).interaction,'assessment');
  await f.service.mark(quiz.topicId,quiz.route,pairedStudy.head,quiz.nodeId,'understood');
  await catalog.refresh();
  const item=catalog.reviewQueue().find(row=>row.state==='question');
  const reviewed=await f.service.get(item.topicId,item.route);
  assert.equal(reviewed.session.planOrigin.kind,'selected-papers');
  assert.equal(reviewed.session.planOrigin.papers[1].abstract,'Saved B');
  const columns=comparisonColumns(reviewed.nodes[0].attempts[0].evidence);
  assert.deepEqual(columns.map(c=>c.cells.get('结果')[0].quote),['Result A','Result B']);
  assert.equal(columns[1].cells.get('结果')[0].number,2);
  assert.equal(columns[0].cells.get('样本')[0].cite.text,'Local sample A');
  assert.equal(columns[0].cells.get('样本')[0].number,undefined);
  await f.service.mark(item.topicId,item.route,reviewed.head,item.nodeId,'understood');
  await catalog.refresh(); assert.equal(catalog.reviewCount,1);
  assert.equal(catalog.reviewQueue()[0].topicId,expected.session.id);
  const restored=await f.service.get(id,route), nodes=restored.nodes;
  assert.equal(nodes.length,12);
  assert.equal(nodes[0].content,'证据 [1]（第 4 页）');
  assert.equal(nodes[0].attempts[0].evidence.citations[0].source,'专题 A/检测.pdf');
  assert.equal(nodes[10].attempts[0].evidence.materials.mode,'free');
  assert.equal(nodes[11].content,'证据 [1]');
  assert.equal(nodes[11].attempts[0].evidence.citations[0].source,'B/记录.md');
  const follow=()=>({name:'Mock',model:'after-restart',complete:async request=>{
   const context=JSON.parse(request.prompt).context;
   assert.equal(context.length,9);assert.equal(context[0].answer,'证据 [1]（第 4 页）');
   assert.equal(context.at(-1).id,nodes[11].id);
   return JSON.stringify({title:'继续',content:'重启后继续'});
  }});
  await f.service.generate(id,route,restored.head,{kind:'ask',parentId:nodes[11].id,question:'继续？',newBranch:false},follow,undefined,{mode:'free',papers:[]});
  const continued=await f.service.get(id,route);
  assert.equal(continued.nodes.at(-1).content,'重启后继续');
  assert.deepEqual(continued.nodes.slice(0,12),nodes);
  console.log('STUDY_RESTART_OK');return;
 }
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'rar-topic-study-')),f=open(root);
 assert.deepEqual(await fs.readdir(root),[]);
 const initial=await f.topics.create({topic:'机器学习',goal:'理解训练与评估',background:'零基础'}),id=initial.session.id;
 const edited=await f.topics.editPlan(id,initial.digest,{version:1,modules:[{id:'unit-a',title:'数据',question:'输入是什么？',objective:'辨认输入',prerequisites:[]},{id:'unit-b',title:'评估',question:'为什么评估？',objective:'解释测试数据',prerequisites:['unit-a']}]});
 const confirmed=await f.topics.confirmPlan(id,edited.digest),route=await f.service.start(id,confirmed.digest);
 const folder=path.join(root,TOPIC_STUDY_DIRECTORY,id,route),original=await fs.readdir(folder),bytes=await Promise.all(original.map(name=>fs.readFile(path.join(folder,name))));
 const backend=()=>({name:'Mock',model:'file-test',images:false,complete:async r=>{r.onUsage({input:13,output:7});return JSON.stringify({title:'模拟回答',content:'仅用于真实文件恢复验证。'})}});
 let s=await f.service.get(id,route);await f.service.generate(id,route,s.head,{kind:'next'},backend);s=await f.service.get(id,route);
 await f.service.generate(id,route,s.head,{kind:'ask',parentId:s.nodes[0].id,question:'举一个例子？',newBranch:false},backend);s=await f.service.get(id,route);
 await f.service.mark(id,route,s.head,s.nodes[0].id,'revisit');s=await f.service.get(id,route);const exports=new TopicStudyExports(f.service,f.io);await exports.save(await exports.review(id,route,s.head,'session',''));
 const pending='e-'+require('node:crypto').randomUUID();await f.io.create(`${TOPIC_STUDY_DIRECTORY}/${id}/${route}/${pending}.json`,Buffer.from('{partial'));
 await fs.writeFile(path.join(root,'expected.json'),JSON.stringify(s),{flag:'wx'});
 // An independent branch changes scope twice, then resumes in the fresh process.
 const selected={mode:'selected',papers:['file:专题 A/检测.pdf']};
 const comparison=await f.topics.createMap('比较校准结果',selected), otherId=comparison.session.id;
 const service=new TopicStudyService(f.store,f.topics,async scope=>[{
  source:scope.papers[0].slice(5),kind:'论文原文',title:'校准',text:'原文',at:0,digest:'a'.repeat(64),
  ...(scope.papers[0].endsWith('.pdf')?{page:4}:{})
 }]);
 const otherRoute=await service.start(otherId,comparison.digest);
 const diskRead=f.io.read.bind(f.io);let eventReads=0;
 f.io.read=async(file,...args)=>{if(file.startsWith(TOPIC_STUDY_DIRECTORY+'/'))eventReads++;return diskRead(file,...args)};
 const compare=()=>({name:'Mock',model:'mixed',complete:async()=>JSON.stringify({title:'结果',content:'证据 [1]'})});
 for(let turn=0;turn<12;turn++){
  const state=await service.get(otherId,otherRoute);
  const action=turn?{kind:'ask',parentId:state.nodes.at(-1).id,question:'追问 '+turn,newBranch:false}:{kind:'next'};
  const scope=turn===0?selected:turn===11?{mode:'selected',papers:['file:B/记录.md']}:{mode:'free',papers:[]};
  eventReads=0;
  await service.generate(otherId,otherRoute,state.head,action,compare,undefined,scope);
  assert.equal(eventReads,4,'the verified file journal must only read the new request/result pairs');
 }
 await fs.writeFile(path.join(root,'comparison.json'),JSON.stringify({id:otherId,route:otherRoute}),{flag:'wx'});
 // A paper-based plan, per-paper evidence and the cross-topic queue survive a process boundary together.
 const paired={mode:'selected',papers:['file:A.md','file:B.md']};
 const draft=await f.topics.create({topic:'比较',goal:'比较研究设计',background:''},paired),pairId=draft.session.id;
 const approved=[{index:0,title:'A'},{index:1,title:'B',abstract:'Saved B'}];
 const plan=await f.topics.plan(pairId,draft.digest,{name:'Mock',model:'outline',complete:async()=>JSON.stringify(confirmed.session.plan)},undefined,undefined,approved);
 const pairReady=await f.topics.confirmPlan(pairId,plan.digest);
 const pairService=new TopicStudyService(f.store,f.topics,async(scope,q,signal,query,report)=>{
  report(scope.papers.map((ref,i)=>({id:ref,title:approved[i].title,status:'included',numbers:[i+1],
   comparison:{checks:{样本:'scanned',结果:'scanned'},local:[{title:approved[i].title,source:ref.slice(5),kind:'论文原文',at:10,
    section:'Sample',text:'Local sample '+approved[i].title,digest:'a'.repeat(64)}]}})));
  return approved.map(({title})=>({title,source:title+'.md',kind:'论文原文',at:0,section:'Results',text:'Result '+title,digest:'a'.repeat(64)}));
 });
 const pairRoute=await pairService.start(pairId,pairReady.digest);
 const resultHistory=await pairService.generate(pairId,pairRoute,(await pairService.get(pairId,pairRoute)).head,{kind:'next'},compare);
 const marked=await pairService.mark(pairId,pairRoute,resultHistory.study.head,resultHistory.study.nodes[0].id,'question');
 const mock=content=>()=>({name:'Mock',model:'quiz',complete:async()=>JSON.stringify({title:'自测',content})});
 const test=await f.service.generate(pairId,pairRoute,marked.study.head,{kind:'assessment',parentId:marked.study.nodes[0].id,quote:'共 72 人。'},mock('样本有多少人？'));
 const feedback=await f.service.generate(pairId,pairRoute,test.study.head,{kind:'ask',parentId:test.study.nodes.at(-1).id,question:'我认为有 57 人',newBranch:false},mock('应为 72 人'));
 await f.service.mark(pairId,pairRoute,feedback.study.head,feedback.study.nodes.at(-1).id,'revisit');
 const names=await fs.readdir(folder),snapshot=await Promise.all(names.map(n=>fs.readFile(path.join(folder,n))));
 const result=execFileSync(process.execPath,[__filename,'probe',root],{encoding:'utf8',windowsHide:true});assert(result.includes('STUDY_RESTART_OK'));
 for(let i=0;i<names.length;i++)assert.deepEqual(await fs.readFile(path.join(folder,names[i])),snapshot[i]);
 for(let i=0;i<original.length;i++)assert.deepEqual(await fs.readFile(path.join(folder,original[i])),bytes[i]);
 await assert.rejects(f.io.create(`${TOPIC_STUDY_DIRECTORY}/${id}/${route}/${original[0]}`,Buffer.from('replacement')),/EEXIST/);
 await assert.rejects(f.store.read('../escape',route),/标识/);
 assert.equal(s.nodes.length,2);assert.equal(s.nodes[1].attempts[0].result.usage.output,7);
 console.log('TOPIC_STUDY_STORAGE_OK: separate-process main/branch/usage recovery, exclusive writes and retained partial bytes; fixture '+root);
})().catch(e=>{console.error(e);process.exitCode=1});
