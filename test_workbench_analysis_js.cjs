const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const dummy={value:'4',textContent:'',className:'',checked:false},els={};
const ctx={document:{querySelector:()=>({content:'test'}),getElementById:id=>els[id]??(els[id]={...dummy})},crypto:require('node:crypto').webcrypto,TextEncoder,structuredClone,console,URL,Blob,FormData};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname+'/workbench.js','utf8').split("$('video').addEventListener('timeupdate'")[0],ctx);
(async()=>{let x=await vm.runInContext(`(async()=>{
 project.source.durationSec=15;
 let a=asrLine({startSec:1.2,endSec:2.9,text:'Hello there',speakerId:'speaker_1'}),
 b=asrLine({startSec:4,endSec:5.2,text:'Already Russian',speakerId:'speaker_2'}),
 c=asrLine({startSec:7,endSec:8,text:'Muted',speakerId:'speaker_1'});
 c.muted=true;a.tts={...blankTts(),status:'ready',hash:'fake',audioKey:'old',actualSec:1};b.tts={...blankTts(),status:'ready',hash:'same',audioKey:'keep',actualSec:1};
 let ids=[a.id,b.id,c.id];project.lines=[a,b,c];let batch=translationBatches(project.lines)[0],before=JSON.stringify(project.lines);
 let rejected=false;try{applyTranslations(project.lines,batch,[{id:b.id,text:'bad'},{id:b.id,text:'bad2'}])}catch{rejected=true}
 let untouched=before===JSON.stringify(project.lines);
 applyTranslations(project.lines,batch,[{id:b.id,text:'Already Russian'},{id:a.id,text:'Привет!'}]);
 return {ids,after:project.lines.map(l=>({id:l.id,src:l.sourceText,text:l.customText,start:l.startSec,end:l.endSec,speaker:l.speakerId,status:l.tts.status,key:l.tts.audioKey})),batch:translationBatches(project.lines).length,rejected,untouched,srt:asrSrt([{startSec:1.2,endSec:2.9,text:'Hello there'}])}
})()`,ctx);
assert(x.rejected&&x.untouched);assert.equal(x.batch,0);assert.equal(x.after[0].id,x.ids[0]);assert.equal(x.after[0].src,'Hello there');assert.equal(x.after[0].text,'Привет!');assert.equal(x.after[0].start,1.2);assert.equal(x.after[0].end,2.9);assert.equal(x.after[0].speaker,'speaker_1');assert.equal(x.after[0].status,'idle');assert.equal(x.after[1].key,'keep');assert.equal(x.after[2].text,'Muted');assert.match(x.srt,/00:00:01,200 --> 00:00:02,900/);console.log('OK: source text and speaker IDs, exact timing, rejected duplicate translation, unchanged MP3 cache, original SRT.');
})().catch(e=>{console.error(e);process.exitCode=1});
;(async()=>{
 const x=await vm.runInContext(`(async()=>{
  let batch=[{id:'a',text:'Hello'}],store=new Map(),calls=[],confirms=0;
  let hash='translate_'+[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(batch))))].map(x=>x.toString(16).padStart(2,'0')).join('');
  read=async(_s,k)=>store.get(k);write=async(_s,k,v)=>{store.set(k,structuredClone(v))};
  store.set(hash,{id:'old',taskId:'job_old',state:'pending',createdAt:Date.now()});
  analysisJson=async(path,data)=>{calls.push({path,taskId:data.taskId,formatVersion:data.formatVersion});return {state:'succeeded',lines:[{id:'a',text:'Привет'}]}};
  let got=await translationBatch(batch,'fake');
  let reused=calls.length===1&&calls[0].taskId==='job_old'&&got[0].text==='Привет';
  store.set(hash,{id:'old',taskId:'job_old',state:'pending',createdAt:Date.now()});calls=[];
  globalThis.confirm=()=>{confirms++;return false};
  analysisJson=async(path,data)=>{calls.push({path,taskId:data.taskId});return {state:'invalid_output',retryable:true,message:'bad JSON',cost:'0.001'}};
  let refused=false;try{await translationBatch(batch,'fake')}catch{refused=true}
  let noNew=refused&&confirms===1&&calls.length===1&&store.get(hash).taskId==='job_old';
  let rejected=false;calls=[];confirms=0;store.set(hash,{id:'old',taskId:'job_old',state:'pending',createdAt:Date.now()});
  analysisJson=async(path,data)=>{calls.push(path);return {state:'rejected',message:'provider refused'}};
  try{await translationBatch(batch,'fake')}catch{rejected=true}
  return {reused,noNew,rejected:rejected&&confirms===0&&calls.length===1&&store.get(hash).state==='rejected'};
 })()`,ctx);
 assert(x.reused&&x.noNew&&x.rejected);console.log('OK: old paid ID recovered with GET only, invalid format never creates a new task without approval, rejection is terminal.');
})().catch(e=>{console.error(e);process.exitCode=1});
;(async()=>{
 const elems={},dummy={value:'',checked:false,textContent:'',disabled:false,innerHTML:'',className:''};
 const c={document:{querySelector:()=>({content:'test'}),getElementById:id=>elems[id]??(elems[id]={...dummy})},crypto:require('node:crypto').webcrypto,TextEncoder,structuredClone,console,URL,Blob,FormData};
 vm.createContext(c);vm.runInContext(fs.readFileSync(__dirname+'/workbench.js','utf8').split("$('video').addEventListener('timeupdate'")[0],c);
 const result=await vm.runInContext(`(async()=>{
  let cache=new Map(),paid=0,renders=0,confirmCalls=0,mode='ok';
  caps.spicy=true;sourceBlob=new Blob(['fixture']);project=defaults();project.source.durationSec=20;
  const line=(id,start,text)=>({...makeLine(start,start+2,text),id});
  const a=line('a',1,'Hello'),b=line('b',4,'Hello');project.lines=[a,b];
  read=async(s,k)=>cache.get(s+':'+k);write=async(s,k,v)=>{cache.set(s+':'+k,v)};
  save=async()=>{};draw=()=>{};drawCatalog=()=>{};drawAnalysis=()=>{};overlap=()=>0;
  setBusy=(on)=>{busy=on};qnote=()=>{};note=()=>{};measure=async()=>1;
  globalThis.confirm=()=>{confirmCalls++;return false};
  request=async()=>{paid++;if(mode==='error')throw Error('test failure');if(mode==='stop')stopRequested=true;return new Blob(['fake-mp3'])};
  render=async(opts)=>{if(!opts.quick)throw Error('wrong mode');renders++};
  await voiceAndRender();
  const first=paid===1&&renders===1&&project.lines.every(l=>l.tts.status==='ready')&&confirmCalls===0;
  await voiceAndRender();
  const reused=paid===1&&renders===2;
  // A stale ready status must not fool the plan.
  a.customText='Changed';await voiceAndRender();
  const stale=paid===2&&renders===3&&a.tts.hash===await hashLine(a);
  // Failure stops without rendering; previously generated clips remain.
  a.customText='Error sample';mode='error';await voiceAndRender();
  const failed=paid===3&&renders===3&&a.tts.status==='error'&&b.tts.status==='ready';
  // A stop after current retains ready voice and does not render.
  a.customText='Stop sample';mode='stop';await voiceAndRender();
  const stopped=paid===4&&renders===3&&a.tts.status==='ready';
  mode='ok';await voiceAndRender();const resumed=paid===4&&renders===4;
  project.mix.subtitlesOnly=true;a.customText='No audio needed';await voiceAndRender();
  const subtitle=paid===4&&renders===5;
  project.mix.subtitlesOnly=false;a.endSec=50;
  let invalid=false;try{await voiceAndRender()}catch{invalid=true}
  return {first,reused,stale,failed,stopped,resumed,subtitle,invalid:invalid&&paid===4&&renders===5,confirmCalls};
 })()`,c);
 assert(result.first&&result.reused&&result.stale&&result.failed&&result.stopped&&result.resumed&&result.subtitle&&result.invalid&&result.confirmCalls===0,JSON.stringify(result));
 console.log('OK: one click, duplicate/cache no second charge, stale ready repaired, stop/failure no render, resume, subtitles only, invalid timings before paid request, no expense popup.');
})().catch(e=>{console.error(e);process.exitCode=1});
;(async()=>{
 const elems={},dummy={value:'',checked:false,textContent:'',disabled:false,style:{},scrollHeight:44};
 const classes=new Set(),texts=[{...dummy,style:{},value:'Original edit'},{...dummy,style:{},value:'Second'}];
 elems.lines={classList:{toggle:(k,on)=>on?classes.add(k):classes.delete(k),contains:k=>classes.has(k)},querySelectorAll:()=>texts};
 elems.compactDialogues={...dummy};
 const prefs=new Map();
 const c={document:{querySelector:()=>({content:'test'}),getElementById:id=>elems[id]??(elems[id]={...dummy})},crypto:require('node:crypto').webcrypto,TextEncoder,structuredClone,console,URL,Blob,FormData,setTimeout,clearTimeout,localStorage:{getItem:k=>prefs.get(k),setItem:(k,v)=>prefs.set(k,v)}};
 vm.createContext(c);vm.runInContext(fs.readFileSync(__dirname+'/workbench.js','utf8').split("$('video').addEventListener('timeupdate'")[0],c);
 const r=await vm.runInContext(`(async()=>{
  project.source.durationSec=20;
  const a=makeLine(2,4,'Old translation'),b=makeLine(5,7,'Другой текст');
  a.sourceText='Original';a.translatedFrom='Original';a.tts={...blankTts(),status:'ready',hash:'old',audioKey:'old',actualSec:1};
  b.tts={...blankTts(),status:'ready',hash:'second',audioKey:'keep',actualSec:1};
  project.lines=[a,b];let saved=null,draws=0;
  save=async()=>{saved=structuredClone(project);return saved};draw=()=>{draws++};
  const before=JSON.stringify(project);setCompactDialogues(true);const unchanged=before===JSON.stringify(project);
  const el=$('lines').querySelectorAll()[0];editDialogueText(a,'Исправленный перевод');
  setCompactDialogues(false);await flushDialogueEdit();
  const after=JSON.stringify(project);setCompactDialogues(true);setCompactDialogues(false);
  return {unchanged,preserved:after===JSON.stringify(project)&&project.lines[0].customText==='Исправленный перевод'&&saved.lines[0].customText==='Исправленный перевод',sameNode:el===$('lines').querySelectorAll()[0],draws,original:a.sourceText,start:a.startSec,end:a.endSec,voice:a.voiceId,other:b.tts.audioKey,edited:a.tts.status};
 })()`,c);
 assert(r.unchanged&&r.preserved&&r.sameNode&&r.draws===0&&r.original==='Original'&&r.start===2&&r.end===4&&r.other==='keep'&&r.edited==='idle');
 assert.equal(texts[0].style.height,'');assert.equal(prefs.get('fotoshoot_workbench_compact'),'0');
 console.log('OK: compact switch is CSS only, same textareas, edits committed on toggle, other MP3 and original/timings preserved.');
})().catch(e=>{console.error(e);process.exitCode=1});
