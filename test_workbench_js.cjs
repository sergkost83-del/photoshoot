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
