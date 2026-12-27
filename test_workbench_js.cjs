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
