const fs=require('fs'), vm=require('vm'), assert=require('assert/strict');
const text=fs.readFileSync(require('path').join(__dirname,'photoshoot.html'),'utf8');
const pick=(a,b)=>text.slice(text.indexOf(a),text.indexOf(b));
assert(text.includes('grid-template-rows:minmax(0,1fr)'));assert(text.includes('.cinema-sidebar>*,.cinema-main>*{flex-shrink:0;}'));
for(const id of ['cinemaRefAFile','cinemaRefBFile','cinemaCharA','cinemaCharB','cinemaUnlockAll'])assert.equal((text.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
assert(!text.includes('cinemaTarget'));assert(!text.includes('Удержать 60s'));
const setup=pick('  const cinemaMin=','  function cinemaDB(){')+pick('  const cvStatuses=','  async function measureVideoDurationSec');
const mocks=`
const APP_VERSION='test';
const cinemaStateTest={};
`;
vm.runInNewContext(mocks+setup+`
let count=0;
let sb=cinemaDefault();assert.equal(sb.lockTotal,false);assert.equal(sb.durationSec,60);
sb=rebalanceCinemaDurations(sb,0,6);sb=rebalanceCinemaDurations(sb,1,8);assert.equal(sb.durationSec,54);assert.equal(sb.targetDurationSec,54);assert.equal(sb.scenes[2].durationSec,10);
let locked=cinemaLockAll(sb,true);assert.equal(locked.targetDurationSec,54);assert.equal(locked.durationSec,54);
for(let i=0;i<6;i++)for(let sec=2;sec<=25;sec++){let next=rebalanceCinemaDurations(locked,i,sec);assert.equal(next.durationSec,54);assert.equal(next.scenes.reduce((s,v)=>s+v.durationSec,0),54);count++}
for(let mask=0;mask<64;mask++){
 const sample={...locked,scenes:locked.scenes.map((s,i)=>({...s,lockedDuration:!!(mask&(1<<i))}))};
 for(let i=0;i<6;i++)for(let sec=2;sec<=25;sec++){
 let next=rebalanceCinemaDurations(sample,i,sec);
 assert.equal(next.durationSec,54);
 for(let j=0;j<6;j++)if(sample.scenes[j].lockedDuration)assert.equal(next.scenes[j].durationSec,sample.scenes[j].durationSec);
 count++;
 }
}
let legacy={...sb,timingModeVersion:undefined,lockTotal:true,hasDuo:true,hasRefA:undefined,hasRefB:undefined};let migrated=cinemaNormalize(legacy);
assert.equal(migrated.lockTotal,false);assert.equal(migrated.durationSec,54);assert(migrated.hasRefA&&migrated.hasRefB&&migrated.hasDuo);
const reopened=cinemaNormalize({...sb,hasRefA:true,hasRefB:false,hasDuo:false});assert.equal(reopened.hasRefA,true);assert.equal(reopened.hasRefB,false);assert.equal(reopened.hasDuo,false);
assert.equal(cinemaNormalize(locked).lockTotal,true);
assert.equal(buildRenderManifest(sb).targetDurationSec,54);
console.log('PASS '+count+' timing cases, lock migration, independent reference metadata and manifest');
`,{assert,console,Promise,Map,setTimeout,clearTimeout});
const refs=pick('  async function cinemaImport(file,mode,character=null){','  async function openCinemaEditor(){');
(async()=>{
 const saved=new Map(), controls=new Map();
 const el=id=>{if(!controls.has(id))controls.set(id,{value:'',disabled:false});return controls.get(id)};
 const sb={hasRefA:false,hasRefB:false,hasDuo:false,characterAId:'',characterBId:'',duoLock:{left:'A',right:'B'},scenes:[{hasFrame:false}]};
 const make=x=>new Blob([x],{type:'image/png'});
 const a=make('A'),b=make('B'),c=make('C');
 const scope={CINEMA_KEY:'project',Blob,console,$:el,cinemaOpen:true,cinemaBusy:false,cinemaActiveIndex:0,cinemaState:sb,cinemaDisableImport:()=>{},cinemaStatus:(s)=>{console.log(s)},
   cinemaFrameThumb:async f=>f,cinemaRead:async k=>saved.get(k),cinemaPairCover:async (a,b)=>make(await a.text()+'|'+await b.text()),cinemaFlushSave:async()=>{},cinemaSnapshot:()=>JSON.parse(JSON.stringify(sb)),cinemaQueue:async entries=>{for(const [k,v] of entries)saved.set(k,v);},scheduleCinemaSave:()=>{},cinemaRefreshMedia:async()=>{},cinemaFillCharacterSelectors:()=>{}};
 vm.createContext(scope);vm.runInContext(refs+';this.importOne=cinemaImport;',scope);
 await scope.importOne(a,'A',{id:'a',name:'Алиса'});assert(sb.hasRefA&&!sb.hasRefB&&!sb.hasDuo);assert.equal(sb.duoLock.left,'Алиса');assert(!saved.has('duo-b'));assert(!saved.has('duo-cover'));
 await scope.importOne(b,'B',{id:'b',name:'Борис'});assert(sb.hasDuo);assert.equal(await saved.get('duo-cover').text(),'A|B');assert.equal(saved.get('duo-original-a'),a);assert.equal(saved.get('duo-original-b'),b);
 await scope.importOne(c,'A');assert.equal(await saved.get('duo-cover').text(),'C|B');assert.equal(saved.get('duo-original-b'),b);assert.equal(sb.characterAId,'');assert.equal(sb.characterBId,'b');assert.equal(sb.duoLock.right,'Борис');assert.equal(saved.get('project').hasDuo,true);
 console.log('PASS independent A/B originals, cover order and replacement');
})().catch(e=>{console.error(e);process.exitCode=1});
