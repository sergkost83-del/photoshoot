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
