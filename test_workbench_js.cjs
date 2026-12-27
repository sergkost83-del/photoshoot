const vm=require('node:vm'), fs=require('node:fs'),assert=require('node:assert/strict');
const calls={},dummy={value:'4',textContent:'',className:'',checked:false},context={document:{querySelector:()=>({content:'test'}),getElementById:id=>calls[id]??(calls[id]={...dummy})},crypto:require('node:crypto').webcrypto,TextEncoder,structuredClone,console,URL,Blob,FormData};
vm.createContext(context);
const source=fs.readFileSync(__dirname+'/workbench.js','utf8').split("$('video').addEventListener('timeupdate'")[0];
vm.runInContext(source,context);
const result=vm.runInContext(`(async()=>{
 project.source.durationSec=60;
 let a=makeLine(0,4,'first'),b=makeLine(5,9,'second'),c=makeLine(3,4,'muted');
 c.muted=true;a.offsetSec=1;a.tts.status='ready';a.tts.actualSec=5;
 project.lines=[c,b,a];
 let n=overlap(),srtText=srt();let h=await hashLine(a);a.offsetSec=2;let h2=await hashLine(a);a.model='elevenlabs/eleven-v4-turbo';let h3=await hashLine(a);
 let invalid=false;try{parseSrt('1\\n00:00:60,000 --> 00:01:02,000\\nbad')}catch{invalid=true}
 const parsed=parseSrt('1\\n00:00:01,300 --> 00:00:02,900\\nhello\\n\\n2\\n00:00:04,000 --> 00:00:06,000\\nworld');
 return {n,over:a.tts.overlapSec,srtText,h,h2,h3,invalid,parsed:parsed.map(l=>[l.startSec,l.endSec,l.customText]),stamp:stamp(59.9996)}
})()`,context);
result.then(x=>{assert.equal(x.n,1);assert.equal(x.over,1);assert.match(x.srtText,/00:00:01,000 --> 00:00:06,000/);assert(!x.srtText.includes('muted'));assert.equal(x.h,x.h2);assert.notEqual(x.h,x.h3);assert.equal(x.invalid,true);assert.equal(JSON.stringify(x.parsed),'[[1.3,2.9,"hello"],[4,6,"world"]]');assert.equal(x.stamp,'00:01:00,000');console.log('OK: SRT carry, offset, muted, overlap skipping muted, strict parse, hash includes model and excludes timing.')}).catch(e=>{console.error(e);process.exit(1)});

const catalog=result.then(()=>vm.runInContext(`(async()=>{
 let count=GEMINI_VOICES.length;
 let selected=GEMINI_VOICES.includes('Kore');
 voiceCatalog={selected:'Kore',items:{Leda:{name:'Леся',fav:true,hidden:false},Kore:{name:'Крис',fav:false,hidden:false}}};
 let favorite=activeVoices()[0];let line=makeLine(0,4,'Привет');
 let h1=await hashLine(line);voiceCatalog.items.Kore.name='Крис новая';let h2=await hashLine(line);
 line.settings.geminiStyle='whisper';let h3=await hashLine(line);
 voiceCatalog.items.Kore.hidden=true;
 let available=activeVoices().length, next=preferredVoice(), opts=geminiOptions(line);
 return {count,selected,favorite,available,next,opts,voiceSource:line.voiceSource,voiceId:line.voiceId,h1,h2,h3}
})()`,context));
catalog.then(x=>{assert.equal(x.count,70);assert.equal(x.selected,true);assert.equal(x.favorite,'Leda');assert.equal(x.available,69);assert.equal(x.next,'Leda');assert.match(x.opts,/Kore/);assert.match(x.opts,/скрыт/);assert.equal(x.voiceSource,'spicy_gemini');assert.equal(x.voiceId,'Kore');assert.equal(x.h1,x.h2);assert.notEqual(x.h1,x.h3);console.log('OK: voice catalog 70, aliases, favorites, hide/retain selected, default provider, cache hash semantics.')}).catch(e=>{console.error(e);process.exit(1)});
const roundtrip=catalog.then(()=>vm.runInContext(`(async()=>{
 let original=makeLine(2,5,'Первая реплика'),changed=makeLine(8,10,'Вторая реплика'),muted=makeLine(13,15,'Выключена');
 original.offsetSec=1.5;changed.offsetSec=-.5;muted.muted=true;
 original.tts={...blankTts(),status:'ready',hash:await hashLine(original),audioKey:'mp3_a',actualSec:4};
 changed.tts={...blankTts(),status:'ready',hash:await hashLine(changed),audioKey:'mp3_b',actualSec:1.5};
 project.lines=[original,changed,muted];project.source.durationSec=60;
 let exported=srt(),resultText=exported.replace('Вторая реплика','Изменённая реплика');
 const originalRead=read, originalSave=save, originalDraw=draw, originalNote=note;
 read=async(s,k)=>['mp3_a','mp3_b'].includes(k)?{blob:true}:null;save=async()=>{};draw=()=>{};note=()=>{};globalThis.confirm=()=>true;
 await mergeLines(parseSrt(resultText),true);
 read=originalRead;save=originalSave;draw=originalDraw;note=originalNote;
 return project.lines.map(l=>({id:l.id,text:l.customText,start:l.startSec,end:l.endSec,offset:l.offsetSec,muted:l.muted,status:l.tts.status,key:l.tts.audioKey})).map((row,i)=>({...row,same:row.id===[original,changed,muted][i].id}));
})()`,context));
roundtrip.then(rows=>{assert.equal(rows.length,3);assert.equal(rows[0].same,true);assert.equal(rows[0].start,2);assert.equal(rows[0].end,5);assert.equal(rows[0].offset,1.5);assert.equal(rows[0].status,'ready');assert.equal(rows[0].key,'mp3_a');assert.equal(rows[1].same,true);assert.equal(rows[1].text,'Изменённая реплика');assert.equal(rows[1].offset,-.5);assert.equal(rows[1].status,'idle');assert.equal(rows[1].key,null);assert.equal(rows[2].muted,true);assert.equal(rows[2].same,true);console.log('OK: SRT export/import roundtrip retains effective offset, IDs, cached MP3, resets only edited line, keeps muted.')}).catch(e=>{console.error(e);process.exit(1)});
const clean=roundtrip.then(()=>vm.runInContext(`(async()=>{
 let touched=[],requests=0;
 const oldDb=db,oldPreview=setSourcePreview,oldMix=mixView,oldDraw=draw,oldNote=note,oldFetch=globalThis.fetch;
 globalThis.fetch=()=>{requests++;throw Error('network must not be used')};
 document.getElementById('resultLink').replaceChildren=()=>{};
 setSourcePreview=()=>{};mixView=()=>{};draw=()=>{};note=()=>{};
 db={transaction(stores,mode){const tx={objectStore(name){return {clear(){touched.push(name)}}}};Promise.resolve().then(()=>tx.oncomplete());return tx}};
 await purge();
 db=oldDb;setSourcePreview=oldPreview;mixView=oldMix;draw=oldDraw;note=oldNote;globalThis.fetch=oldFetch;
 return {touched,requests,lines:project.lines.length,source:sourceBlob}
})()`,context));
clean.then(x=>{assert.equal(JSON.stringify(x.touched),'["tts_blobs","project","source"]');assert.equal(x.requests,0);assert.equal(x.lines,0);assert.equal(x.source,null);console.log('OK: local purge only source/project/TTS cache, no DELETE or network, catalog and samples untouched.')}).catch(e=>{console.error(e);process.exit(1)});
const edgeCases=clean.then(()=>vm.runInContext(`(async()=>{
 let cache=new Map(),saved;
 const r0=read,s0=save,d0=draw,n0=note;
 read=async(s,k)=>cache.get(k);save=async()=>{saved=structuredClone(project)};draw=()=>{overlap()};note=()=>{};
 async function fixture(a,b,text,id,shift=0,mute=false,len=b-a){
  const l=makeLine(a,b,text);l.voiceId=id;l.settings.geminiStyle='whisper';l.settings.temperature=1.2;
  l.offsetSec=shift;l.muted=mute;l.tts={...blankTts(),status:'ready',hash:await hashLine(l),audioKey:l.id,actualSec:len};
  cache.set(l.id,new Blob(['fixture']));return l;
 }
 project.source.durationSec=60;
 const a=await fixture(1,4,'Дубль','Kore',-3,false,8),b=await fixture(4,5,'Удалено','Puck',0,false,1),c=await fixture(8,11,'Дубль','Leda',1,false,3),m=await fixture(3,4,'Без звука','Charon',0,true);
 // The negative offset clamps effective start to zero, while its raw offset must survive.
 project.lines=[a,b,c,m];overlap();
 const beforeOverlap=a.tts.overlapSec,cues=srt().trim().split(/\\n\\n/);
 await mergeLines(parseSrt([cues[2],cues[0]].join('\\n\\n')),true);
 const reordered=project.lines.map(l=>({id:l.id,voice:l.voiceId,settings:l.settings,offset:l.offsetSec,status:l.tts.status,key:l.tts.audioKey,muted:l.muted,start:effective(l),over:l.tts.overlapSec}));
 const afterOverlapSaved=saved.lines.find(l=>l.id===a.id).tts.overlapSec;
 const x=await fixture(12,15,'Повтор','Charon',0,false,3);project.lines=[x];let exported=srt();
 await mergeLines(parseSrt('1\\n00:00:02,000 --> 00:00:05,000\\nПовтор\\n\\n'+exported),true);
 const inserted=project.lines.map(l=>({original:l.id===x.id,start:l.startSec,status:l.tts.status,key:l.tts.audioKey,voice:l.voiceId}));
 // A same-time, same-text duplicate is inherently indistinguishable; retain existing IDs in prior order.
 const y=await fixture(12,15,'Повтор','Leda',0,false,3);project.lines=[x,y];const identical=srt();
 await mergeLines(parseSrt(identical),true);
 const equal=project.lines.map(l=>[l.id,l.voiceId,l.tts.status]);
 // Moving a positive-offset cue earlier than its raw offset must reset offset, not move the cue.
 const z=await fixture(4,8,'Сдвиг','Kore',3,false,2);project.lines=[z];
 await mergeLines(parseSrt('1\\n00:00:01,000 --> 00:00:05,000\\nСдвиг'),true);
 const moved=project.lines.map(l=>[l.id===z.id,l.startSec,l.offsetSec,effective(l),l.tts.status]);
 // A missing Blob must never be reported ready.
 cache.delete(z.id);await mergeLines(parseSrt(srt()),true);
 const missing=project.lines[0].tts.status;
 read=r0;save=s0;draw=d0;note=n0;
 return {ids:[a.id,m.id,c.id],keys:[a.id,m.id,c.id],beforeOverlap,afterOverlapSaved,reordered,inserted,duplicateIds:[x.id,y.id],equal,moved,missing};
})()`,context));
edgeCases.then(x=>{
 assert.deepEqual(Array.from(x.reordered,r=>r.id),Array.from(x.ids));
 assert.deepEqual(Array.from(x.reordered,r=>r.voice),['Kore','Charon','Leda']);
 assert.deepEqual(Array.from(x.reordered,r=>r.settings.geminiStyle),['whisper','whisper','whisper']);
 assert.deepEqual(Array.from(x.reordered,r=>r.settings.temperature),[1.2,1.2,1.2]);
 assert.deepEqual(Array.from(x.reordered,r=>r.key),Array.from(x.keys));
 assert.deepEqual(Array.from(x.reordered,r=>r.status),['ready','ready','ready']);
 assert.deepEqual(Array.from(x.reordered,r=>r.muted),[false,true,false]);
 assert.equal(x.reordered[0].offset,-3);assert.equal(x.reordered[0].start,0);
 assert.equal(x.beforeOverlap,4);assert.equal(x.reordered[0].over,0);assert.equal(x.afterOverlapSaved,0);
 assert.equal(x.inserted[0].original,false);assert.equal(x.inserted[0].status,'idle');assert.equal(x.inserted[0].key,null);
 assert.equal(x.inserted[1].original,true);assert.equal(x.inserted[1].status,'ready');assert.equal(x.inserted[1].key,x.duplicateIds[0]);
 assert.deepEqual(Array.from(x.equal,r=>Array.from(r)),[[x.duplicateIds[0],'Charon','ready'],[x.duplicateIds[1],'Leda','ready']]);
 assert.deepEqual(Array.from(x.moved[0]),[true,1,0,1,'ready']);assert.equal(x.missing,'idle');
 console.log('OK: reorder, middle deletion, duplicate insertion, identical cues, negative offset, exact settings/cache, saved overlap recalculation, shifted cue and missing Blob.');
}).catch(e=>{console.error(e);process.exit(1)});
