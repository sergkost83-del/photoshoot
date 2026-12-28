'use strict';
const WORKBENCH_VERSION='v2026.12.28-41';
const $=id=>document.getElementById(id);
const token=document.querySelector('meta[name=wb-token]').content;
const MAX_VIDEO=250*1024**2,MAX_AUDIO=10*1024**2,MAX_LINES=240;
const dbName='WorkbenchAudioDB_v1',storeName='tts_blobs';
const GEMINI_MODEL='google/gemini-3.8-flash-tts/text-to-speech';
const GEMINI_VOICES='Achernar Achird Algenib Algieba Alnilam Aoede Arlo Autonoe Bodi Brio Callirrhoe Charon Cleo Cruz Daro Despina Elio Enceladus Enya Enzo Erinome Fenrir Finn Fola Gacrux Gero Hali Iapetus Jett Jori Kira Knox Koda Kore Laomedeia Leda Lora Ludo Lumi Mako Milo Neno Nika Nyla Olin Orus Puck Pulcherrima Rami Rasalgethi Riko Rina Sadachbia Sadaltager Sami Schedar Sola Sulafat Tari Tavi Tova Umbriel Varo Veda Vindemiatrix Zali Zeno Zephyr Zubenelgenubi Zuri'.split(' ');
const STYLE_LABELS={'':'Естественная','whisper':'Шёпот','empathetic':'Сочувственная','vocal_smile':'С улыбкой','newscaster':'Диктор','promo_hype':'Энергичная','deadpan':'Сухая'};
const PACE_LABELS={'':'Обычный темп','natural':'Естественный','rapid_fire':'Быстрый','the_drift':'Неторопливый','staccato':'Отрывистый'};
const RUSSIAN_INSTRUCTIONS='Speak the Russian transcript naturally, as a native Russian speaker. Read the text exactly as written. Do not speak these instructions.';
const SAMPLE_TEXT='Привет! Как здорово, что мы наконец-то встретились. Ну что, начинаем?';
let voiceCatalog={selected:'Kore',items:{}},previewURL='';
const geminiSettings=()=>({instructions:RUSSIAN_INSTRUCTIONS,geminiStyle:'',pace:'',temperature:.7});
function voiceMeta(id){return voiceCatalog.items[id]||{name:id,fav:false,hidden:false}}
function voiceLabel(id){return voiceMeta(id).name||id}
function activeVoices(){return GEMINI_VOICES.filter(id=>!voiceMeta(id).hidden).sort((a,b)=>Number(voiceMeta(b).fav)-Number(voiceMeta(a).fav)||voiceLabel(a).localeCompare(voiceLabel(b),'ru'))}
function preferredVoice(){return activeVoices().includes(voiceCatalog.selected)?voiceCatalog.selected:activeVoices()[0]||'Kore'}
function geminiOptions(l){const ids=activeVoices();if(!ids.includes(l.voiceId)&&GEMINI_VOICES.includes(l.voiceId))ids.unshift(l.voiceId);return ids.map(id=>'<option value="'+id+'" '+(id===l.voiceId?'selected':'')+'>'+esc((voiceMeta(id).fav?'★ ':'')+voiceLabel(id)+(voiceMeta(id).hidden?' (скрыт; используется)':''))+'</option>').join('')}

let caps={},db=null,busy=false,stopRequested=false,sourceBlob=null,sourceURL='',resultURL='',saveChain=Promise.resolve(),monitor=null;
const uid=()=>crypto.randomUUID().replace(/-/g,'');
const blankTts=()=>({status:'idle',hash:'',audioKey:null,actualSec:null,overlapSec:0,error:''});
const defaults=()=>({schemaVersion:1,mode:'custom_dub',source:{id:uid(),type:'file',url:'',localFileName:'',durationSec:0,localOnly:true,normalized:false},mix:{preset:'ducking',originalVolume:.35,voicesVolume:1,ducking:true,muteOriginal:false,exportMovTextSrt:true,subtitlesOnly:false,burnSubtitles:false},lines:[]});
let project=defaults();
const makeLine=(start,end,text='')=>({id:'seg_'+uid(),startSec:start,endSec:end,speakerId:'speaker_1',sourceText:'',customText:text,voiceId:preferredVoice(),voiceSource:'spicy_gemini',model:GEMINI_MODEL,settings:geminiSettings(),offsetSec:0,muted:false,tts:blankTts()});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function note(s,error=false){$('global').textContent=s;$('global').className='status'+(error?' error':'')}
function qnote(s){$('queueStatus').textContent=s}
function openDB(){return new Promise((ok,no)=>{const r=indexedDB.open(dbName,3);r.onupgradeneeded=()=>{for(const t of [storeName,'project','source','voices','voice_samples','jobs'])if(!r.result.objectStoreNames.contains(t))r.result.createObjectStore(t)};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);r.onblocked=()=>no(Error('Закройте другую вкладку обработки видео.'))})}
function read(store,key){return new Promise((ok,no)=>{const t=db.transaction(store),r=t.objectStore(store).get(key);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)})}
function write(store,key,value){return new Promise((ok,no)=>{const t=db.transaction(store,'readwrite');t.objectStore(store).put(value,key);t.oncomplete=()=>ok();t.onabort=t.onerror=()=>no(t.error||Error('Не удалось сохранить данные'))})}
function save(){const snapshot=structuredClone(project);saveChain=saveChain.catch(()=>{}).then(()=>write('project','current',snapshot));saveChain.catch(e=>note('Не удалось сохранить проект: '+e.message,true));return saveChain}
function persistSource(blob,next){return new Promise((ok,no)=>{const t=db.transaction(['source','project'],'readwrite');t.objectStore('source').put(blob,'current');t.objectStore('project').put(next,'current');t.oncomplete=ok;t.onabort=t.onerror=()=>no(t.error)})}
function setSourcePreview(){if(sourceURL)URL.revokeObjectURL(sourceURL);sourceURL=sourceBlob?URL.createObjectURL(sourceBlob):'';$('video').removeAttribute('src');if(sourceURL)$('video').src=sourceURL;$('video').load();$('sourceInfo').textContent=sourceBlob?project.source.localFileName+' • '+(sourceBlob.size/1024**2).toFixed(1)+' МиБ • '+fmt(project.source.durationSec):'Выберите видео.'}
function fmt(t){const s=Math.max(0,Math.floor(t||0));return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')}
function stamp(s){let ms=Math.round(Math.max(0,s)*1000),h=Math.floor(ms/3600000);ms%=3600000;let m=Math.floor(ms/60000);ms%=60000;let sec=Math.floor(ms/1000);ms%=1000;return [h,m,sec].map(x=>String(x).padStart(2,'0')).join(':')+','+String(ms).padStart(3,'0')}
function clamp(n,lo,hi){return Math.min(hi,Math.max(lo,n))}
function effective(l){return Math.max(0,l.startSec+clamp(Number(l.offsetSec)||0,-5,5))}
function validLine(l){return Number.isFinite(l.startSec)&&Number.isFinite(l.endSec)&&l.startSec>=0&&l.endSec>l.startSec&&(!project.source.durationSec||l.endSec<=project.source.durationSec+.01)&&Math.abs(l.offsetSec)<=5}
function overlap(){const active=project.lines.filter(l=>!l.muted&&l.customText.trim()).sort((a,b)=>effective(a)-effective(b));for(const l of project.lines)l.tts.overlapSec=0;let count=0;for(let i=0;i<active.length;i++){let l=active[i];if(l.tts.status!=='ready'||!l.tts.actualSec)continue;const start=effective(l),end=start+l.tts.actualSec;let miss=Math.max(0,end-Math.min(project.source.durationSec||Infinity,active[i+1]?effective(active[i+1]):Infinity));if(miss>.05){l.tts.overlapSec=+miss.toFixed(2);count++}}$('overlapInfo').textContent=count?count+' реплик накладываются на следующую или выходят за конец видео. Проверьте длительности.':'';return count}
function timeline(){const el=$('timeline');el.replaceChildren();let d=project.source.durationSec;if(!d)return;let sorted=[...project.lines].sort((a,b)=>effective(a)-effective(b));sorted.forEach((l,i)=>{const b=document.createElement('button');b.type='button';b.className='bar'+(l.muted?' mutedbar':l.tts.overlapSec?' bad':'');b.style.left=clamp(effective(l)/d*100,0,100)+'%';b.style.width=clamp(((l.tts.status==='ready'?l.tts.actualSec:Math.max(.05,l.endSec-l.startSec))/d)*100,.5,100)+'%';b.style.top=(i%2*22+5)+'px';b.textContent=(i+1)+' '+l.customText.slice(0,25);b.title=l.customText;b.onclick=()=>{$('video').currentTime=clamp(effective(l),0,d);document.getElementById(l.id)?.scrollIntoView({block:'nearest'})};el.append(b)});let pointer=document.createElement('span');pointer.id='playhead';pointer.className='bar playhead';pointer.style.left=clamp(($('video').currentTime||0)/d*100,0,100)+'%';el.append(pointer)}
function syncClock(){const v=$('video');$('clock').textContent=fmt(v.currentTime)+' / '+fmt(project.source.durationSec);if($('playhead')&&project.source.durationSec)$('playhead').style.left=clamp(v.currentTime/project.source.durationSec*100,0,100)+'%'}
function voiceWarning(l){if(l.voiceSource==='spicy_gemini'){if(!GEMINI_VOICES.includes(l.voiceId))return 'Выберите голос Gemini.';if(!($('spicyKey').value||'').trim()&&!caps.spicy)return 'Введите ключ SpicyAPI.';return ''}if(l.voiceSource==='voicelab_direct'&&!$('elevenKey').value.trim()&&!caps.elevenDirect)return 'Нужен прямой ключ ElevenLabs для собственного голоса.';if(l.voiceSource==='openrouter'&&!$('routerKey').value.trim()&&!caps.openrouter)return 'Нужен ключ OpenRouter.';if(!/^[A-Za-z0-9_-]{1,80}$/.test(l.voiceId))return 'Укажите ID голоса.';return ''}
async function hashLine(l){const s=l.settings;const v={text:l.customText.trim(),voiceId:l.voiceId,voiceSource:l.voiceSource,model:l.model,settings:l.voiceSource==='spicy_gemini'?{instructions:s.instructions||RUSSIAN_INSTRUCTIONS,geminiStyle:s.geminiStyle||'',pace:s.pace||'',temperature:Number(s.temperature??.7)}:{stability:s.stability,similarity_boost:s.similarity_boost,style:s.style,speed:s.speed,use_speaker_boost:s.use_speaker_boost}};return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(v))))].map(x=>x.toString(16).padStart(2,'0')).join('')}
function setBusy(on,voiceQueue=false){busy=on;for(const id of ['sourceControls','keyControls','mixControls','importControls','voiceControls','analysisControls'])$(id).disabled=on;for(const id of ['addNow','generateAll','clearProject','renderVideo','quickRender','exportSrt','exportProject'])$(id).disabled=on;$('stopQueue').disabled=!on||!voiceQueue;draw();drawCatalog();drawAnalysis()}
function mixView(){let m=project.mix;for(const k of ['preset','originalVolume','voicesVolume'])$(k).value=m[k];for(const k of ['ducking','muteOriginal','subtitlesOnly'])$(k).checked=m[k];$('subtitles').checked=m.exportMovTextSrt;$('origValue').textContent=Math.round(m.originalVolume*100)+'%';$('voicesValue').textContent=Math.round(m.voicesVolume*100)+'%'}
function modelOptions(l){return (l.voiceSource==='spicy_gemini'?[GEMINI_MODEL]:l.voiceSource==='voicelab_direct'?['eleven_multilingual_v2']:['elevenlabs/eleven-v4','elevenlabs/eleven-v4-turbo','elevenlabs/eleven-multilingual-v2']).map(v=>'<option '+(l.model===v?'selected':'')+'>'+v+'</option>').join('')}
function settingsFields(l){
 if(l.voiceSource==='spicy_gemini')return `<div class="row"><label>Эмоция<select data-setting="geminiStyle">${Object.entries(STYLE_LABELS).map(([v,n])=>'<option value="'+v+'" '+((l.settings.geminiStyle||'')===v?'selected':'')+'>'+n+'</option>').join('')}</select></label><label>Темп<select data-setting="pace">${Object.entries(PACE_LABELS).map(([v,n])=>'<option value="'+v+'" '+((l.settings.pace||'')===v?'selected':'')+'>'+n+'</option>').join('')}</select></label><label>Вариативность<input type="number" data-setting="temperature" min="0" max="2" step=".1" value="${Number(l.settings.temperature??.7)}"></label></div><label>Указание актёру (не читается вслух)<textarea data-setting="instructions" maxlength="1000">${esc(l.settings.instructions||RUSSIAN_INSTRUCTIONS)}</textarea></label>`;
 return `<div class="row">${['stability','similarity_boost','style','speed'].map(k=>`<label>${k}<input type="number" data-setting="${k}" min="${k==='speed'?'.7':0}" max="${k==='speed'?'1.2':1}" step=".05" value="${l.settings[k]}" ${k==='speed'&&l.voiceSource==='openrouter'&&!l.model.endsWith('multilingual-v2')?'disabled':''}></label>`).join('')}<label><input type="checkbox" data-setting="use_speaker_boost" ${l.settings.use_speaker_boost?'checked':''}>Speaker boost</label></div>`;
}
function drawCatalog(){
 const box=$('voiceList');if(!box)return;let ids=activeVoices();const search=($('voiceSearch').value||'').trim().toLowerCase();if($('favOnly').checked)ids=ids.filter(id=>voiceMeta(id).fav);if(search)ids=ids.filter(id=>(id+' '+voiceLabel(id)).toLowerCase().includes(search));
 $('voiceCount').textContent=activeVoices().length+' / '+GEMINI_VOICES.length;
 $('voiceDefault').textContent='Новые реплики: '+voiceLabel(preferredVoice())+' ('+preferredVoice()+'). Прослушивание по запросу; сохранённый образец бесплатен.';
 box.innerHTML=ids.map(id=>{const m=voiceMeta(id);return `<div class="voice-card ${preferredVoice()===id?'selected':''}" data-voice="${id}"><strong>${esc(voiceLabel(id))}</strong><small>Gemini · ${id}</small><div class="row"><button data-va="listen">▶ Прослушать</button><button class="${m.fav?'fav':''}" data-va="fav" title="Избранное">${m.fav?'★':'☆'}</button><button data-va="choose">Выбрать</button></div><div class="row"><button data-va="rename">Переименовать</button><button data-va="hide" class="danger">Удалить из списка</button></div></div>`}).join('')||'<p class="muted">Нет подходящих голосов.</p>';
}
async function saveCatalog(){await write('voices','catalog',voiceCatalog)}
async function updateCatalog(id,op){if(!GEMINI_VOICES.includes(id))return;const m={...voiceMeta(id)};
 if(op==='fav')m.fav=!m.fav;
 else if(op==='rename'){const n=prompt('Имя голоса в вашем каталоге',voiceLabel(id));if(n===null)return;m.name=n.trim().slice(0,80)||id;}
 else if(op==='hide'){if(!confirm('Скрыть '+voiceLabel(id)+'? Готовые реплики сохранятся, восстановление доступно.'))return;if(activeVoices().length<=1)throw Error('Оставьте хотя бы один голос.');m.hidden=true;}
 else if(op==='choose'){voiceCatalog.selected=id;await saveCatalog();drawCatalog();note('Выбран '+voiceLabel(id)+' для новых реплик.');return;}
 voiceCatalog.items[id]=m;if(m.hidden&&voiceCatalog.selected===id)voiceCatalog.selected=preferredVoice();await saveCatalog();draw();drawCatalog();
}
async function stableJob(hash){let item=await read('jobs',hash);if(item?.id&&!['settled','terminal'].includes(item.state)){if(Date.now()-item.createdAt>23*3600000)throw Error('Старый запрос с неизвестным результатом. Проверьте историю SpicyAPI, прежде чем создавать новый.');return item.id}let id='tts_'+uid();await write('jobs',hash,{id,createdAt:Date.now(),state:'pending'});return id}
async function settleJob(hash,state){const item=await read('jobs',hash);if(item)await write('jobs',hash,{...item,state})}
async function sampleVoice(id){
 if(!GEMINI_VOICES.includes(id)||busy)return;setBusy(true);let key='gemini_ru_demo_v1_'+id;
 try{let blob=await read('voice_samples',key);
 // A saved sample is always played locally, without another paid request.
 if(!blob){if(!($('spicyKey').value||'').trim()&&!caps.spicy)throw Error('Введите ключ SpicyAPI.');
 if(!confirm('Создать один короткий платный образец «'+voiceLabel(id)+'»? Тариф $0,00032/сек. SpicyAPI резервирует до $0,2112 на задачу. Повторное прослушивание сохранённого образца бесплатно.'))return;
 $('voicePreviewStatus').textContent='Создаю образец '+voiceLabel(id)+'…';const requestId=await stableJob(key);blob=await request('/api/workbench/tts',{text:SAMPLE_TEXT,voiceId:id,voiceSource:'spicy_gemini',model:GEMINI_MODEL,settings:geminiSettings(),key:$('spicyKey').value.trim(),requestId});await measure(blob);await write('voice_samples',key,blob);await settleJob(key,'settled');}
 const audio=$('voicePreview');audio.pause();if(previewURL)URL.revokeObjectURL(previewURL);previewURL=URL.createObjectURL(blob);audio.src=previewURL;audio.hidden=false;$('voicePreviewStatus').textContent='AI-голос: '+voiceLabel(id)+' · сохранённый русский образец';await audio.play().catch(()=>{});
 }catch(e){if(/^Gemini TTS: (failed|expired|cancelled|canceled),/.test(e.message))await settleJob(key,'terminal');$('voicePreviewStatus').textContent=e.message;note(e.message,true);}finally{setBusy(false)}
}
let dialogueSaveTimer=null;
function flushDialogueEdit(){
 if(dialogueSaveTimer!==null){clearTimeout(dialogueSaveTimer);dialogueSaveTimer=null;return save()}
 return saveChain;
}
function editDialogueText(line,value){
 if(typeof value!=='string'||line.customText===value)return false;
 line.customText=value;line.tts=blankTts();
 if(dialogueSaveTimer!==null)clearTimeout(dialogueSaveTimer);
 dialogueSaveTimer=setTimeout(()=>{dialogueSaveTimer=null;save()},220);
 return true;
}
function sizeDialogue(el,on){
 if(!el?.style)return;
 el.style.height='';
 if(on)el.style.height=Math.max(34,el.scrollHeight+2)+'px';
}
function resizeCompactTextareas(){
 const box=$('lines');
 if(!box?.classList?.contains('dialog-compact'))return;
 for(const el of box.querySelectorAll('textarea[data-f="customText"]'))sizeDialogue(el,true);
}
function setCompactDialogues(on,{persist=true}={}){
 const box=$('lines'),toggle=$('compactDialogues');
 if(!box||!toggle)return;
 toggle.checked=!!on;box.classList.toggle('dialog-compact',!!on);
 for(const el of box.querySelectorAll('textarea[data-f="customText"]'))sizeDialogue(el,!!on);
 if(persist){try{localStorage.setItem('fotoshoot_workbench_compact',on?'1':'0')}catch{};flushDialogueEdit()}
 // CSS only: all existing editable inputs remain the same DOM nodes.
}
function initCompactDialogues(){
 let on=false;try{on=localStorage.getItem('fotoshoot_workbench_compact')==='1'}catch{}
 setCompactDialogues(on,{persist:false});
}
function draw(){overlap();timeline();const box=$('lines');box.innerHTML=project.lines.map((l,i)=>`<article class="line" id="${l.id}"><div class="lineTitle"><b>#${i+1} · ${fmt(effective(l))} · ${esc(speakerLabel(l.speakerId))}</b><span class="${l.tts.status==='error'?'error':l.tts.status==='ready'?'ok':'muted'}">${esc(l.tts.status)} ${l.tts.actualSec?l.tts.actualSec.toFixed(2)+' с':''} ${l.tts.overlapSec?' · наложение '+l.tts.overlapSec+' с':''}</span></div><fieldset ${busy?'disabled':''}><div class="row"><label>Начало <input data-f="startSec" type="number" min="0" step=".01" value="${l.startSec}"></label><label>Конец <input data-f="endSec" type="number" min="0" step=".01" value="${l.endSec}"></label><label>Сдвиг <input data-f="offsetSec" type="number" min="-5" max="5" step=".1" value="${l.offsetSec}"></label><label><input data-f="muted" type="checkbox" ${l.muted?'checked':''}>Без голоса / субтитра</label></div>${l.sourceText?'<div class="muted source-transcript">Оригинал: '+esc(l.sourceText)+'</div>':''}<textarea data-f="customText" maxlength="4000" placeholder="Текст реплики для озвучки">${esc(l.customText)}</textarea><div class="lineControls"><label>Движок<select data-f="voiceSource"><option value="spicy_gemini" ${l.voiceSource==='spicy_gemini'?'selected':''}>Gemini Flash · SpicyAPI</option><option value="openrouter" ${l.voiceSource==='openrouter'?'selected':''}>OpenRouter</option><option value="voicelab_direct" ${l.voiceSource==='voicelab_direct'?'selected':''}>ElevenLabs напрямую</option></select></label><label>Голос ${l.voiceSource==='spicy_gemini'?'<select data-f="voiceId">'+geminiOptions(l)+'</select>':'<input type="text" data-f="voiceId" value="'+esc(l.voiceId)+'" placeholder="alice / ID голоса">'}</label><select data-f="model">${modelOptions(l)}</select></div><details><summary>Голос и эмоции</summary>${settingsFields(l)}</details><div class="row"><button data-act="gen">Озвучить / проверить кэш</button><button data-act="voiceSpeaker" ${!l.speakerId||l.speakerId==='speaker_unknown'?'disabled':''}>Голос всем репликам говорящего</button><button data-act="audio">Загрузить свой MP3</button><input type="file" data-audio accept="audio/mpeg,.mp3" hidden><button data-act="play" ${l.tts.status!=='ready'?'disabled':''}>▶ Реплика</button><button data-act="seek">▶ В видео</button><button data-act="remove" class="danger">Удалить</button></div></fieldset><div class="muted">${l.tts.error?'<span class="error">'+esc(l.tts.error)+'</span>':esc(voiceWarning(l))} ${!validLine(l)?'<span class="warning">Неверный интервал</span>':''}</div></article>`).join('') || '<p class="muted">Добавьте первую реплику или импортируйте SRT. Ничего не генерируется автоматически.</p>';resizeCompactTextareas();
}
async function request(path,body,isForm=false){let res=await fetch(path,{method:'POST',headers:{'X-Workbench-Token':token,...(!isForm?{'Content-Type':'application/json'}:{})},body:isForm?body:JSON.stringify(body)});if(!res.ok){let error;try{error=(await res.json()).error}catch{}throw Error(error||'HTTP '+res.status)}return res.blob()}
async function measure(blob,kind='audio'){return new Promise((ok,no)=>{const m=document.createElement(kind);const url=URL.createObjectURL(blob);let finished=false;function done(err,d){if(finished)return;finished=true;clearTimeout(timer);m.removeAttribute('src');m.load();URL.revokeObjectURL(url);err?no(err):ok(d)}const timer=setTimeout(()=>done(Error('Не удалось прочитать длительность')),12000);m.preload='metadata';m.onloadedmetadata=()=>Number.isFinite(m.duration)&&m.duration>0?done(null,m.duration):done(Error('Недопустимая длительность'));m.onerror=()=>done(Error('Формат не воспроизводится. Нормализуйте видео в MP4.'));m.src=url})}
async function replaceSource(blob,name,type,url='',normalized=false){if(!blob.size||blob.size>MAX_VIDEO)throw Error('Видео должно быть до 250 МиБ');let d=await measure(blob,'video');if(d>1800)throw Error('Видео длиннее 30 минут.');if(project.lines.length&&!confirm('Заменить исходник? Реплики сохранятся; проверьте их таймкоды для нового видео.'))return false;await saveChain.catch(()=>{});let next=structuredClone(project);next.source={id:uid(),type,url,localFileName:name,durationSec:d,localOnly:true,normalized};next.analysis=blankAnalysis(next.source.id);await persistSource(blob,next);project=next;sourceBlob=blob;setSourcePreview();draw();drawAnalysis();return true}
async function withBusy(fn){if(busy)return;setBusy(true);try{await fn()}catch(e){note(e.message,true);analysisNote('Операция остановлена: '+e.message)}finally{setBusy(false)}}
async function invalidate(l){l.tts=blankTts();await save();if(!busy)draw()}
function addLine(now=false){if(busy||project.lines.length>=MAX_LINES)return;let d=project.source.durationSec||1800;let start=now?$('video').currentTime||0:Math.min(d-.1,project.lines.length?Math.max(...project.lines.map(l=>l.endSec)):0);if(start<0||start>=d){note('Нет места для новой реплики',true);return}let l=makeLine(+start.toFixed(2),Math.min(d,+(start+4).toFixed(2)));project.lines.push(l);save();draw();$(l.id)?.querySelector('textarea')?.focus()}
function parseClock(raw){let m=raw.trim().match(/^(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})$/);if(!m)throw Error('Неверный SRT-таймкод: '+raw);return +m[1]*3600+ +m[2]*60+ +m[3]+ +m[4]/1000}
function parseSrt(text){const blocks=text.replace(/^\uFEFF/,'').replace(/\r/g,'').trim().split(/\n\s*\n/);return blocks.map((block,i)=>{let r=block.split('\n'),idx=r.findIndex(x=>x.includes('-->'));if(idx<0)throw Error('Нет таймкода в записи '+(i+1));let times=r[idx].split('-->');if(times.length!==2)throw Error('Неверный SRT');let a=parseClock(times[0]),b=parseClock(times[1]),s=r.slice(idx+1).join('\n').trim();if(b<=a||!s)throw Error('Неверная запись '+(i+1));return makeLine(a,b,s)})}
function cueTimes(l,d=project.source.durationSec||Infinity){const start=effective(l);return {start,end:Math.min(d,Math.max(start+.05,l.endSec+l.offsetSec,start+(l.tts.status==='ready'?l.tts.actualSec||0:0)))}}
const sameInterval=(a,b,c,d)=>Math.abs(a-c)<.0015&&Math.abs(b-d)<.0015;
async function mergeLines(incoming,srtMode=false){
 if(!incoming.length||incoming.length>MAX_LINES||incoming.some(l=>!validLine(l)||l.customText.length>4000))throw Error('Проверьте интервалы, длительность видео и лимит 240 реплик.');
 if(project.lines.length&&!confirm(srtMode?'Обновить список из SRT? Отключённые реплики сохранятся; совпадающие сохранят кэш.':'Заменить список реплик? Кэш совпадающих реплик сохранится.'))return;
 const old=project.lines,used=new Set(),matches=new Map();
 const eligible=old.filter(p=>!srtMode||!p.muted);
 const sameText=(inc,p)=>inc.customText.trim()===p.customText.trim();
 const sameBase=(inc,p)=>sameInterval(inc.startSec,inc.endSec,p.startSec,p.endSec);
 const sameCue=(inc,p)=>{const t=cueTimes(p);return sameInterval(inc.startSec,inc.endSec,t.start,t.end)};
 // Match globally, in priority order, before changing any IDs or consuming a cache.
 // An inserted duplicate must not steal an unchanged cue that occurs later in the file.
 function matchUnique(predicate,exactCue=false){
  const fresh=incoming.filter(inc=>!matches.has(inc)),available=eligible.filter(p=>!used.has(p.id));
  const candidates=fresh.map(inc=>({inc,rows:available.filter(p=>predicate(inc,p))}));
  const counts=new Map();
  for(const {rows} of candidates)for(const p of rows)counts.set(p.id,(counts.get(p.id)||0)+1);
  for(const {inc,rows} of candidates)if(rows.length===1&&counts.get(rows[0].id)===1){
   const prev=rows[0];matches.set(inc,{prev,exactCue});used.add(prev.id);
  }
 }
 if(srtMode){
  matchUnique((inc,p)=>sameCue(inc,p)&&sameText(inc,p),true);
  // Identical text AND time cannot encode different speakers in SRT. When the
  // cues are indistinguishable, retain the previous stable order.
  for(const inc of incoming){
   if(matches.has(inc))continue;
   const pending=incoming.filter(x=>!matches.has(x)&&sameText(x,inc)&&sameBase(x,inc));
   const prior=eligible.filter(p=>!used.has(p.id)&&sameCue(inc,p)&&sameText(inc,p));
   if(prior.length>0&&pending.every(x=>prior.every(p=>sameCue(x,p)))){
    pending.slice(0,prior.length).forEach((x,i)=>{matches.set(x,{prev:prior[i],exactCue:true});used.add(prior[i].id);});
   }
  }
  matchUnique(sameCue,true);
  matchUnique(sameText);
 }else{
  matchUnique((inc,p)=>sameBase(inc,p)&&sameText(inc,p));
  matchUnique(sameBase);
  matchUnique(sameText);
 }
 for(const inc of incoming){
  const match=matches.get(inc);if(!match)continue;
  const {prev,exactCue}=match,start=inc.startSec,end=inc.endSec;
  Object.assign(inc,{id:prev.id,sourceText:prev.sourceText,speakerId:prev.speakerId,voiceId:prev.voiceId,voiceSource:prev.voiceSource,model:prev.model,settings:structuredClone(prev.settings),offsetSec:prev.offsetSec,muted:prev.muted});
  // SRT export contains EFFECTIVE time (offset and actual audio length). Do not apply offset twice.
  if(srtMode&&exactCue&&validLine(prev)){inc.startSec=prev.startSec;inc.endSec=prev.endSec;}
  else if(srtMode){
   const shift=Number(prev.offsetSec)||0;
   inc.startSec=start-shift;inc.endSec=end-shift;
   // If the original offset is incompatible with the new cue, reset it rather
   // than clamping the underlying time and silently changing the requested cue.
   if(!validLine(inc)||Math.abs(effective(inc)-start)>.0015){inc.offsetSec=0;inc.startSec=start;inc.endSec=end;}
  }
  const h=await hashLine(inc);
  if(prev.tts.hash===h&&prev.tts.audioKey&&await read(storeName,prev.tts.audioKey))inc.tts={...prev.tts,status:'ready',error:''};
  else inc.tts={...blankTts(),hash:h};
 }
 if(srtMode)incoming.push(...old.filter(p=>p.muted&&!used.has(p.id)));
 if(incoming.length>MAX_LINES)throw Error('После сохранения выключенных реплик превышен лимит 240.');
 incoming.sort((a,b)=>a.startSec-b.startSec);
 project.lines=incoming;overlap();await save();draw();note('Импортировано '+incoming.length+' реплик.');
}
async function importText(s){if(s.includes('-->'))return mergeLines(parseSrt(s),true);const step=Number($('textStep').value);if(!Number.isFinite(step)||step<.1||step>60)throw Error('Шаг от 0,1 до 60 секунд');return mergeLines(s.replace(/\r/g,'').split('\n').map(x=>x.trim()).filter(Boolean).map((text,i)=>makeLine(i*step,(i+1)*step,text)))}
function srt(){return project.lines.filter(l=>!l.muted&&l.customText.trim()&&validLine(l)).map(l=>({l,...cueTimes(l)})).filter(l=>l.end>l.start).sort((a,b)=>a.start-b.start).map((x,i)=>i+1+'\n'+stamp(x.start)+' --> '+stamp(x.end)+'\n'+x.l.customText.trim().replaceAll('-->','—')).join('\n\n')+'\n'}
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)}
async function planVoices(ids){
 const work=[],missing=new Map();
 for(const id of ids){
  const l=project.lines.find(x=>x.id===id);
  if(!l||l.muted||!l.customText.trim()||!validLine(l))continue;
  const hash=await hashLine(l);
  let cached=null,cachedKey=hash;
  if(l.tts.hash===hash&&l.tts.audioKey){
   cached=await read(storeName,l.tts.audioKey);
   if(cached)cachedKey=l.tts.audioKey;
  }
  if(!cached)cached=await read(storeName,hash);
  if(l.tts.status==='ready'&&l.tts.hash===hash&&l.tts.audioKey===cachedKey&&cached)continue;
  const job={l,hash,cached,cachedKey};work.push(job);
  if(!cached&&!missing.has(hash))missing.set(hash,job);
 }
 return {work,missing:[...missing.values()]};
}
async function generate(ids,{quick=false}={}){
 if(busy)return false;
 setBusy(true,true);stopRequested=false;let n=0;
 try{
  const {work,missing}=await planVoices(ids),paid=missing.length;
  if(!work.length){qnote('Все необходимые реплики уже озвучены.');return true}
  for(const job of missing){
   const warn=voiceWarning(job.l);if(warn){qnote(warn);return false}
   if(quick&&job.l.voiceSource==='spicy_gemini'){
    const prior=await read('jobs',job.hash);
    if(prior?.state==='terminal'){qnote('Одна из задач завершилась ошибкой. Проверьте её реплику; готовая озвучка сохранена.');return false}
   }
  }
  if(stopRequested)return false;
  const gemini=missing.filter(j=>j.l.voiceSource==='spicy_gemini');
  const rough=gemini.reduce((sum,j)=>sum+Math.max(0,j.l.endSec-j.l.startSec),0)*.00032;
  const estimate=paid?'Новых запросов до '+paid+(gemini.length?'; Gemini ≈ $'+rough.toFixed(3)+' по исходным таймкодам':'')+'. Фактическая цена зависит от длительности. ':'Все голоса из кэша. ';
  qnote(estimate+'Подготовка…');
  for(const job of work){
   if(stopRequested)return false;
   const {l,hash}=job;let cached=job.cached,cachedKey=job.cachedKey;
   // Recheck here: repeated identical text+voice can be cached by an earlier
   // slot in this very queue, even when both were missing at planning time.
   if(!cached){cached=await read(storeName,hash);cachedKey=hash}
   if(stopRequested)return false;
   l.tts={...blankTts(),status:'generating',hash};qnote(estimate+'Озвучка '+(n+1)+' / '+work.length);draw();
   try{
    let blob=cached;
    if(!blob){
     const requestId=l.voiceSource==='spicy_gemini'?await stableJob(hash):undefined;
     if(stopRequested){l.tts=blankTts();await save();return false}
     blob=await request('/api/workbench/tts',{text:l.customText.trim(),voiceId:l.voiceId,voiceSource:l.voiceSource,model:l.model,settings:l.settings,key:l.voiceSource==='spicy_gemini'?$('spicyKey').value.trim():l.voiceSource==='openrouter'?$('routerKey').value.trim():$('elevenKey').value.trim(),requestId});
     if(blob.size>MAX_AUDIO)throw Error('MP3 слишком большой');
     await write(storeName,hash,blob);if(l.voiceSource==='spicy_gemini')await settleJob(hash,'settled');cachedKey=hash;
    }
    const actual=await measure(blob);l.tts={...blankTts(),hash,audioKey:cachedKey,actualSec:actual,status:'ready'};
    await save();n++;draw();
   }catch(e){
    if(l.voiceSource==='spicy_gemini'&&/^Gemini TTS: (failed|expired|cancelled|canceled),/.test(e.message))await settleJob(hash,'terminal');
    l.tts={...blankTts(),hash,status:'error',error:e.message};await save();qnote('Остановлено на реплике №'+(project.lines.indexOf(l)+1)+': '+e.message);return false;
   }
  }
  if(stopRequested){qnote('Остановлено. '+n+'/'+work.length+' реплик сохранены.');return false}
  qnote('Готово: '+n+'/'+work.length+' реплик проверены.');return true;
 }finally{if(stopRequested)qnote('Остановлено после текущей. Готовая озвучка сохранена.');stopRequested=false;setBusy(false)}
}
async function voiceAndRender(){
 if(busy)return;
 if(!sourceBlob)throw Error('Сначала загрузите видео.');
 if(project.lines.some(l=>!l.muted&&!validLine(l)))throw Error('Исправьте неверные таймкоды перед озвучкой.');
 if(!project.mix.subtitlesOnly&&!await generate(project.lines.map(l=>l.id),{quick:true}))return;
 if(busy)return;
 // No hidden spend: only this explicit button can start the paid queue.
 // Overlaps remain visible in the editor; do not silently shift or cut speech.
 setBusy(true);try{
  const overlaps=project.mix.subtitlesOnly?0:overlap();
  const warning=overlaps?' Есть наложения: '+overlaps+'; таймкоды остаются исходными.':'';
  qnote('FFmpeg собирает MP4…'+warning);
  await render({quick:true});qnote('Готовый MP4 собран.'+warning);
 }catch(e){qnote('Сборка остановлена: '+e.message);throw e}
 finally{setBusy(false)}
}

async function render({quick=false}={}){if(!sourceBlob)throw Error('Загрузите видео');if(project.lines.some(l=>!validLine(l)&&!l.muted))throw Error('Исправьте неверные таймкоды.');if(overlap()&&!project.mix.subtitlesOnly&&!quick&&!confirm('Есть наложения голосов. Продолжить без автоматической обрезки реплик?'))return;const fd=new FormData();fd.append('video',sourceBlob,'source.mp4');const lines=[];let total=sourceBlob.size;
for(const l of project.lines){const {tts,...rest}=l;let audioField=null;if(!l.muted&&!project.mix.subtitlesOnly&&l.customText.trim()){let hash=await hashLine(l);if(tts.status!=='ready'||tts.hash!==hash||!tts.audioKey)throw Error('Есть реплики без актуальной озвучки.');const blob=await read(storeName,tts.audioKey);if(!blob)throw Error('MP3 отсутствует. Повторите озвучку.');audioField='audio_'+l.id;fd.append(audioField,blob,l.id+'.mp3');total+=blob.size}lines.push({...rest,audioField,actualSec:tts.actualSec})}
if(total>345*1024**2)throw Error('Суммарные вложения слишком большие (до 350 МиБ с учётом накладных данных).');fd.append('project_json',JSON.stringify({schemaVersion:1,source:project.source,mix:project.mix,lines}));note('FFmpeg собирает MP4 на компьютере…');const result=await request('/api/workbench/render',fd,true);if(resultURL)URL.revokeObjectURL(resultURL);resultURL=URL.createObjectURL(result);const name='Fotoshoot_dub_'+new Date().toISOString().replaceAll(/[:.]/g,'-')+'.mp4';$('result').textContent='Готово: '+(result.size/1024**2).toFixed(1)+' МиБ. Исходник не изменён.';const a=document.createElement('a');a.href=resultURL;a.download=name;a.textContent='↓ Скачать готовый MP4';$('resultLink').replaceChildren(a);a.click();note('MP4 собран.')}
async function purge(){if(busy||!confirm('Удалить исходник, реплики и весь кэш только этой Обработки видео? Файлы на диске, остальные вкладки и ПРО+ не изменятся.'))return;await saveChain.catch(()=>{});await new Promise((ok,no)=>{const t=db.transaction([storeName,'project','source'],'readwrite');for(const s of [storeName,'project','source'])t.objectStore(s).clear();t.oncomplete=ok;t.onabort=t.onerror=()=>no(t.error)});if(monitor){monitor.pause();monitor=null}if(resultURL)URL.revokeObjectURL(resultURL);resultURL='';$('result').textContent='';$('resultLink').replaceChildren();project=defaults();sourceBlob=null;setSourcePreview();mixView();draw();note('Проект и его кэш очищены.')}
function blankAnalysis(sourceId){return {sourceId,scenes:[],transcript:[],asr:null}}
function analysisForSource(){
 if(!project.analysis||project.analysis.sourceId!==project.source.id)project.analysis=blankAnalysis(project.source.id);
 return project.analysis;
}
function analysisNote(s){$('analysisStatus').textContent=s}
function drawAnalysis(){
 const a=analysisForSource(),host=$('sceneList'),asr=a.asr||{};
 host.replaceChildren();
 for(const scene of a.scenes||[]){const b=document.createElement('button');b.type='button';b.textContent='#'+scene.index+' · '+stamp(scene.startSec)+' – '+stamp(scene.endSec);b.onclick=()=>{if(sourceBlob){$('video').currentTime=scene.startSec;$('video').pause()}};host.append(b)}
 if(!(a.scenes||[]).length)host.textContent='Сцены пока не размечены.';
 const trans=a.transcript||[],preview=$('transcriptPreview');preview.textContent=trans.slice(0,12).map(l=>fmt(l.startSec)+' · '+speakerLabel(l.speakerId)+': '+l.text).join('\n')+(trans.length>12?'\n… ещё '+(trans.length-12):'');
 $('transcriptInfo').textContent=trans.length?trans.length+' реплик · '+(asr.language||'язык не определён'):'Речевые реплики пока не распознаны.';
 $('useTranscript').disabled=busy||!trans.length;$('saveTranscript').disabled=busy||!trans.length;
 $('asrTaskId').textContent=asr.taskId?'Задача: '+asr.taskId:'';
 $('recoverAsrId').hidden=!(asr.state==='submitting'&&!asr.taskId);
 $('recoverAsrBtn').hidden=$('recoverAsrId').hidden;
 $('resetAsr').disabled=busy||!a.asr;
 $('asrBtn').textContent=asr.taskId&&(['queued','running','pending','processing','submitting'].includes(asr.state)||(asr.state==='succeeded'&&!asr.resultReady))?'Проверить задачу':'Распознать речь';
 $('asrEstimate').textContent=sourceBlob?'Оценка ASR: $'+(project.source.durationSec*.000042).toFixed(4)+' · Seed ASR 2.0':'Сначала загрузите видео.';
}
function speakerLabel(id){if(!id||id==='speaker_unknown')return 'Говорящий не определён';const m=String(id).match(/^speaker_(\d+)$/);return m?'Говорящий '+m[1]:String(id).slice(0,80)}
function analysisForm(data){
 if(!sourceBlob)throw Error('Сначала загрузите исходное видео.');
 const form=new FormData();form.append('video',sourceBlob,'source');form.append('project_json',JSON.stringify(data));return form;
}
async function analysisJson(path,data,isForm=false){return JSON.parse(await (await request(path,data,isForm)).text())}
function requireSpicy(){if(!$('spicyKey').value.trim()&&!caps.spicy)throw Error('Введите ключ SpicyAPI в блоке «Голоса и ключи».');return $('spicyKey').value.trim()}
async function localScenes(){
 const sourceId=project.source.id;
 analysisNote('FFmpeg ищет смены кадров локально…');const out=await analysisJson('/api/workbench/scenes',analysisForm({threshold:Number($('sceneThreshold').value)}),true);
 if(project.source.id!==sourceId||!Array.isArray(out.scenes))throw Error('Некорректный результат разметки.');
 analysisForSource().scenes=out.scenes;await save();drawAnalysis();analysisNote('Найдено '+out.scenes.length+' отрезков. Нажмите на сцену, чтобы перейти к ней. Резкие смены ≠ смысловые сцены.');
}
function asrSrt(rows){return rows.map((x,i)=>String(i+1)+'\n'+stamp(x.startSec)+' --> '+stamp(x.endSec)+'\n'+x.text.replaceAll('-->','—')).join('\n\n')+'\n'}
function asrLine(row){
 const l=makeLine(Number(row.startSec),Math.min(Number(row.endSec),project.source.durationSec||Infinity),String(row.text||'').trim());
 l.sourceText=l.customText;l.speakerId=String(row.speakerId||'speaker_unknown').slice(0,80);return l;
}
async function applyTranscript(ask=true){
 const a=analysisForSource(),rows=a.transcript||[];
 if(!rows.length)throw Error('Нет распознанных реплик.');
 const lo=Math.max(1,Math.floor(Number($('asrFrom').value)||1)),hi=Math.min(rows.length,Math.floor(Number($('asrTo').value)||rows.length));
 if(hi<lo||hi-lo+1>MAX_LINES)throw Error('Выберите диапазон до 240 реплик; полный SRT можно скачать.');
 const incoming=rows.slice(lo-1,hi).map(asrLine);
 if(incoming.some(l=>!validLine(l)||!l.customText))throw Error('Некорректные таймкоды распознавания; скачайте SRT для проверки.');
 if(project.lines.length&&ask&&!confirm('Перенести '+incoming.length+' распознанных реплик вместо текущих? Текущий список изменится; исходное видео и локальные аудиофайлы останутся. Для сохранения действующих реплик отмените и скачайте SRT.'))return;
 // This explicitly replaces the editable list, without deleting prior audio blobs.
 project.lines=incoming;overlap();await save();draw();analysisNote('Перенесено '+incoming.length+' реплик. Оригинал сохранён отдельно от текста озвучки.');
}
const ASR_ACTIVE=['submitting','queued','running','pending','processing'];
async function pollAsr(a,key){
 const job=a.asr;if(!job?.taskId)throw Error('Нет ID задачи. Сначала проверьте её в истории SpicyAPI.');
 for(let n=0;n<60;n++){
  const out=await analysisJson('/api/workbench/transcribe/status',{taskId:job.taskId,durationSec:job.durationSec,key});
  job.state=out.state;job.cost=out.cost;
  analysisNote('Распознавание: '+out.state+' · '+job.taskId);
  if(out.state==='succeeded'){
   if(!Array.isArray(out.lines))throw Error('Ответ распознавания без реплик.');
   a.transcript=out.lines;job.language=out.language||'';job.resultReady=true;await save();
   $('asrFrom').value='1';$('asrTo').value=String(Math.min(MAX_LINES,out.lines.length));
   drawAnalysis();
   if(!project.lines.length&&out.lines.length<=MAX_LINES&&out.lines.length)await applyTranscript(false);
   else analysisNote(out.lines.length?'Готово: '+out.lines.length+' реплик. Перенесите выбранный диапазон в редактор или скачайте полный SRT.':'Речь не распознана.');
   return;
  }
  await save();if(!ASR_ACTIVE.includes(out.state))throw Error('Задача завершилась: '+out.state+'. Проверьте её в SpicyAPI; новый запрос не отправлялся.');
  await new Promise(r=>setTimeout(r,2500));
 }
 analysisNote('Задача ещё выполняется. Нажмите «Проверить задачу» позже — повторного списания не будет.');
}
async function runAsr(){
 if(!sourceBlob)throw Error('Сначала загрузите видео.');const key=requireSpicy(),a=analysisForSource();
 if(a.asr?.taskId&&(ASR_ACTIVE.includes(a.asr.state)||(a.asr.state==='succeeded'&&!a.asr.resultReady)))return pollAsr(a,key);
 if(a.asr?.state==='submitting'&&!a.asr.taskId)throw Error('Статус предыдущего запуска неизвестен. Проверьте историю SpicyAPI и вставьте ID найденной задачи; новый платный запрос не отправляется.');
 if(a.asr?.state==='succeeded'&&a.asr.resultReady&&Array.isArray(a.transcript)){analysisNote('Готовый результат уже есть. Используйте его или явно сбросьте распознавание.');return;}
 if(!$('asrRights').checked)throw Error('Подтвердите право передать аудиодорожку провайдеру.');
 const d=project.source.durationSec;if(!confirm('Распознать речь через Seed ASR 2.0? Примерно $'+(d*.000042).toFixed(4)+'. Только аудиодорожка отправится в SpicyAPI; видео остаётся локально. Загруженное аудио хранится до суток у провайдера.'))return;
 const job={requestId:'asr_'+uid(),state:'submitting',taskId:null,durationSec:d,language:$('asrLanguage').value};
 a.asr=job;await save();analysisNote('Извлекаю звук и отправляю одну задачу…');
 const out=await analysisJson('/api/workbench/transcribe',analysisForm({authorized:true,key,requestId:job.requestId,language:job.language}),true);
 if(!out.taskId)throw Error('ID задачи неизвестен. Проверьте историю SpicyAPI.');
 Object.assign(job,{taskId:out.taskId,state:out.state||'queued',durationSec:out.durationSec||d,estimatedCost:out.estimatedCost});await save();return pollAsr(a,key);
}
async function recoverAsr(){
 const a=analysisForSource(),id=$('recoverAsrId').value.trim(),key=requireSpicy();
 if(!/^job_[A-Za-z0-9_-]{1,76}$/.test(id)||a.asr?.state!=='submitting'||a.asr.taskId)throw Error('Вставьте ID задачи, созданной для этого исходника.');
 if(!confirm('Проверить эту существующую задачу распознавания? Убедитесь, что она относится к открытому ролику. Новый запрос не создаётся.'))return;
 a.asr.taskId=id;await save();return pollAsr(a,key);
}
async function resetAsr(){
 const a=analysisForSource();if(!a.asr)return;
 if(!confirm('Сбросить только локальный результат/статус распознавания? Уже созданная задача у провайдера не отменяется. Перед новым запуском проверьте историю и баланс. Реплики и видео останутся.'))return;
 a.asr=null;a.transcript=[];await save();drawAnalysis();analysisNote('Локальный статус сброшен.');
}
async function translationBatch(lines,key){
 const hash='translate_'+[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(lines))))].map(x=>x.toString(16).padStart(2,'0')).join('');
 let job=await read('jobs',hash);
 // Recover a paid v37/v38 result before creating any new request.
 // Explicit provider rejection is final; no resubmission or fallback.
 if(job?.state==='rejected')throw Error('Провайдер отклонил перевод. Исходные реплики сохранены; повтор не выполняется.');
 if(job&&['failed','expired','canceled','cancelled'].includes(job.state)){
  throw Error('Предыдущая задача перевода завершилась: '+job.state+'. Проверьте её в SpicyAPI; новый запрос не отправлен.');
 }
 let retried=false;
 for(;;){
  if(!job){job={id:'translate_'+uid(),createdAt:Date.now(),state:'pending',formatVersion:2};await write('jobs',hash,job)}
  if(job.state==='invalid_output'&&!job.retryable)throw Error(job.message||'Провайдер не вернул структурированный перевод. Оригинал сохранён.');
  if(!job.taskId){
   if(Date.now()-job.createdAt>23*3600000)throw Error('Старый перевод с неизвестным результатом. Проверьте историю SpicyAPI.');
   const out=await analysisJson('/api/workbench/translate',{authorized:true,key,requestId:job.id,formatVersion:job.formatVersion||1,lines});
   if(!out.taskId)throw Error('Нет ID задачи перевода. Повтор использует тот же ID операции.');
   job={...job,taskId:out.taskId,state:out.state};await write('jobs',hash,job);
  }
  let retry=false;
  for(let i=0;i<60;i++){
   const out=await analysisJson('/api/workbench/translate/status',{key,taskId:job.taskId,lines});
   job.state=out.state;job.message=out.message||'';job.retryable=out.retryable===true;job.cost=out.cost||'';await write('jobs',hash,job);
   if(out.state==='succeeded')return out.lines;
   if(out.state==='rejected')throw Error(out.message||'Провайдер отклонил перевод; повтор не выполняется.');
   if(out.state==='invalid_output'){
    // A structural failure, not a refusal. Ask once before a separate paid request.
    if(out.retryable&&!retried&&!job.previous&&confirm('Существующая задача вернула повреждённый JSON. Перевести заново только эти '+lines.length+' реплик в строгом формате? Это отдельный платный запрос. Остальные реплики и таймкоды не изменятся.')){
     const prior={taskId:job.taskId,state:job.state,cost:job.cost};
     job={id:'translate_'+uid(),createdAt:Date.now(),state:'pending',formatVersion:2,previous:prior};
     await write('jobs',hash,job);retried=true;retry=true;break;
    }
    throw Error(out.message||'Ответ не прошёл проверку. Исходные реплики сохранены.');
   }
   if(!ASR_ACTIVE.includes(out.state))throw Error('Перевод завершился: '+out.state+'. Непереведённые реплики сохранены.');
   await new Promise(r=>setTimeout(r,2000));
  }
  if(retry)continue;
  throw Error('Перевод ещё выполняется. Следующий запуск продолжит ту же задачу.');
 }
}
function translationBatches(lines){
 let batches=[],batch=[],chars=0;
 for(let l of lines){const text=(l.sourceText||l.customText||'').trim();if(!text||l.muted||l.translatedFrom===text)continue;
  if(batch.length>=20||chars+text.length>12000){batches.push(batch);batch=[];chars=0}
  batch.push({id:l.id,text});chars+=text.length;
 }
 if(batch.length)batches.push(batch);return batches;
}
function applyTranslations(lines,expected,returned){
 if(!Array.isArray(returned)||returned.length!==expected.length)throw Error('Неполный перевод.');
 const translated=new Map();for(const r of returned){if(!r||typeof r.id!=='string'||typeof r.text!=='string'||!r.text.trim()||r.text.length>4000||translated.has(r.id))throw Error('Некорректные строки перевода.');translated.set(r.id,r.text.trim())}
 const changes=expected.map(e=>{const l=lines.find(x=>x.id===e.id);if(!l||!translated.has(e.id)||(l.sourceText||l.customText||'').trim()!==e.text)throw Error('Реплики изменились, перевод не применён.');return [l,e.text,translated.get(e.id)]});
 for(const [l,source,ru] of changes){l.sourceText=source;l.translatedFrom=source;if(l.customText!==ru){l.customText=ru;l.tts=blankTts()}}
 return changes.length;
}
async function applySpeakerVoice(source){
 if(!source.speakerId||source.speakerId==='speaker_unknown')return;
 const peers=project.lines.filter(l=>l.id!==source.id&&l.speakerId===source.speakerId);
 if(!peers.length){note('Других реплик этого говорящего нет.');return}
 if(!confirm('Назначить выбранный голос и настройки ещё '+peers.length+' репликам? Платной генерации не будет; несовпадающая озвучка станет неактуальной.'))return;
 for(const l of peers){const before=await hashLine(l);Object.assign(l,{voiceSource:source.voiceSource,voiceId:source.voiceId,model:source.model,settings:structuredClone(source.settings)});if(await hashLine(l)!==before)l.tts=blankTts();}
 await save();draw();note('Голос назначен всем репликам говорящего.');
}
async function translateAll(){
 const key=requireSpicy(),batches=translationBatches(project.lines),n=batches.reduce((a,b)=>a+b.length,0);
 if(!n){analysisNote('Нет новых реплик для перевода.');return}
 if(!confirm('Перевести '+n+' реплик на русский через Gemini 3.8 Flash ('+batches.length+' пакет(а))? Отправляется только текст; платно по токенам. Исходный текст и таймкоды сохранятся; изменённая озвучка станет неактуальной.'))return;
 let done=0;
 for(const batch of batches){
  analysisNote('Перевод: '+done+' / '+n+' реплик…');const rows=await translationBatch(batch,key);
  done+=applyTranslations(project.lines,batch,rows);overlap();await save();draw();
 }
 analysisNote('Переведено '+done+' реплик. Проверьте текст, назначьте голоса и нажмите «Озвучить недостающие».');
}

$('video').addEventListener('timeupdate',syncClock);
$('sceneBtn').onclick=()=>withBusy(localScenes);
$('asrBtn').onclick=()=>withBusy(runAsr);
$('recoverAsrBtn').onclick=()=>withBusy(recoverAsr);
$('resetAsr').onclick=()=>withBusy(resetAsr);
$('useTranscript').onclick=()=>withBusy(()=>applyTranscript(true));
$('saveTranscript').onclick=()=>download(new Blob([asrSrt(analysisForSource().transcript)],{type:'text/srt;charset=utf-8'}),'Fotoshoot_original.srt');
$('translateBtn').onclick=()=>withBusy(translateAll);

$('videoFile').onchange=()=>withBusy(async()=>{let file=$('videoFile').files[0];if(!file)return;try{await replaceSource(file,file.name,'file')}catch(e){if(!caps.ffmpeg||!confirm(e.message+' Подготовить совместимый MP4 через локальный FFmpeg?'))throw e;let fd=new FormData();fd.append('video',file,'source');let blob=await request('/api/media/normalize',fd,true);await replaceSource(blob,file.name.replace(/\.[^.]+$/,'.mp4'),'file','',true)}finally{$('videoFile').value=''}});
$('normalizeVideo').onclick=()=>withBusy(async()=>{if(!sourceBlob)throw Error('Выберите исходник');let fd=new FormData();fd.append('video',sourceBlob,'source');let b=await request('/api/media/normalize',fd,true);await replaceSource(b,project.source.localFileName.replace(/\.[^.]+$/,'.mp4'),project.source.type,project.source.url,true)});
$('importUrl').onclick=()=>withBusy(async()=>{if(!$('rights').checked)throw Error('Подтвердите право на обработку');let url=$('url').value.trim();note('Загрузка разрешённого видео…');let b=await request('/api/video/import-url',{url,authorized:true});await replaceSource(b,'video_from_url.mp4','url',url,true);note('Видео загружено.')});
$('addNow').onclick=()=>addLine(true);$('addLine').onclick=()=>addLine();
$('generateAll').onclick=()=>generate(project.lines.map(l=>l.id)).catch(e=>note(e.message,true));
$('stopQueue').onclick=()=>{stopRequested=true;qnote('Остановка после текущей реплики…')};
$('importSrt').onclick=()=>$('srtFile').click();$('srtFile').onchange=()=>withBusy(async()=>{const f=$('srtFile').files[0];if(f){if(f.size>2*1024**2)throw Error('SRT слишком большой');await importText(await f.text());$('srtFile').value=''}});
$('loadText').onclick=()=>withBusy(()=>importText($('plainText').value));
$('quickRender').onclick=()=>voiceAndRender().catch(e=>note(e.message,true));
$('renderVideo').onclick=()=>withBusy(()=>render());
$('exportSrt').onclick=()=>download(new Blob([srt()],{type:'text/srt;charset=utf-8'}),'Fotoshoot_dub.srt');
$('exportProject').onclick=()=>download(new Blob([JSON.stringify(project,null,2)],{type:'application/json'}),'Fotoshoot_dub_project.json');
$('clearProject').onclick=()=>purge().then(drawAnalysis).catch(e=>note(e.message,true));
$('preset').onchange=()=>{let p=$('preset').value,m=project.mix;m.preset=p;if(p!=='custom'){m.muteOriginal=p==='clean_dub';m.ducking=p!=='clean_dub';m.originalVolume=p==='clean_dub'?0:p==='over_music'?.18:.35;m.voicesVolume=1}mixView();save()};
for(const k of ['originalVolume','voicesVolume','ducking','muteOriginal','subtitles','subtitlesOnly'])$(k).onchange=()=>{project.mix[k==='subtitles'?'exportMovTextSrt':k]=['originalVolume','voicesVolume'].includes(k)?Number($(k).value):$(k).checked;if(['originalVolume','voicesVolume','ducking','muteOriginal'].includes(k))project.mix.preset='custom';mixView();save()};
function renderKeyStatus(){
 const stored=caps.spicySaved===true,env=caps.spicyEnvironment===true,available=!!caps.spicyStorage;
 $('spicyKey').placeholder=stored?'Ключ сохранён — вводить повторно не нужно':env?'Ключ настроен на сервере':'Ключ SpicyAPI';
 $('spicyKeyStatus').textContent=stored?'Ключ сохранён защищённо. Доступен после перезапуска и обновления.':env?'Используется ключ, настроенный на этой машине.':available?'Введи ключ один раз — он сохранится автоматически.':'Защищённое хранилище недоступно; ключ действует в этой вкладке.';
 $('saveSpicyKey').disabled=!available;$('forgetSpicyKey').disabled=!stored;
}
let keySavePromise=null;
function saveKey(){
 if(!caps.spicyStorage||!$('spicyKey').value.trim())return Promise.resolve();
 if(keySavePromise)return keySavePromise;
 const value=$('spicyKey').value.trim();
 keySavePromise=(async()=>{
  try{
   const status=JSON.parse(await (await request('/api/workbench/key/save',{key:value})).text());
   if(!status.spicySaved)throw Error('Сохранение ключа не подтверждено.');
   Object.assign(caps,status);
   if($('spicyKey').value.trim()===value)$('spicyKey').value='';
   renderKeyStatus();draw();
  }catch(e){$('spicyKeyStatus').textContent=e.message+' Ключ пока действует в этой вкладке.'}
  finally{keySavePromise=null}
 })();return keySavePromise;
}
$('spicyKey').onchange=()=>{draw();saveKey()};
$('saveSpicyKey').onclick=()=>saveKey();
$('forgetSpicyKey').onclick=async()=>{
 if(!confirm('Удалить сохранённый ключ SpicyAPI с этой машины? Проекты и видео останутся.'))return;
 try{await keySavePromise;const status=JSON.parse(await (await request('/api/workbench/key/forget',{confirmed:true})).text());Object.assign(caps,status);$('spicyKey').value='';renderKeyStatus();draw()}
 catch(e){$('spicyKeyStatus').textContent=e.message}
};
for(const k of ['routerKey','elevenKey'])$(k).onchange=()=>draw();
$('compactDialogues').onchange=()=>setCompactDialogues($('compactDialogues').checked);
$('lines').addEventListener('input',e=>{
 if(busy||e.target.dataset.f!=='customText')return;
 const el=e.target,l=project.lines.find(x=>x.id===el.closest('.line')?.id);if(!l)return;
 if(editDialogueText(l,el.value)){
  const badge=el.closest('.line')?.querySelector('.lineTitle span');if(badge){badge.textContent='idle';badge.className='muted'}
 }
 if($('lines').classList.contains('dialog-compact'))sizeDialogue(el,true);
});

$('lines').addEventListener('change',async e=>{if(busy)return;const el=e.target,l=project.lines.find(x=>x.id===el.closest('.line')?.id);if(!l)return;try{if(el.matches('[data-audio]')){let blob=el.files[0];if(!blob)return;if(blob.size>MAX_AUDIO||!/\.mp3$/i.test(blob.name))throw Error('Выберите MP3 до 10 МиБ');let hash=await hashLine(l),actual=await measure(blob);const key='manual_'+uid();await write(storeName,key,blob);l.tts={...blankTts(),status:'ready',hash,audioKey:key,actualSec:actual};await save();draw();return}let key=el.dataset.f,setting=el.dataset.setting;if(key){let val=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value;if(el.type==='number'&&!Number.isFinite(val))throw Error('Введите число');if(key==='customText'){editDialogueText(l,val);await flushDialogueEdit();if(!busy){overlap();timeline();const badge=el.closest('.line')?.querySelector('.lineTitle span');if(badge){badge.textContent=l.tts.status;badge.className=l.tts.status==='ready'?'ok':'muted'}}return}l[key]=val;if(key==='offsetSec')l.offsetSec=clamp(val,-5,5);if(key==='voiceSource'){l.voiceId=val==='spicy_gemini'?preferredVoice():val==='openrouter'?'alice':'';l.model=val==='spicy_gemini'?GEMINI_MODEL:val==='openrouter'?'elevenlabs/eleven-v4':'eleven_multilingual_v2';l.settings=val==='spicy_gemini'?geminiSettings():{stability:.5,similarity_boost:.8,style:0,speed:1,use_speaker_boost:true}}if(['startSec','endSec','offsetSec','muted'].includes(key)){await save();draw()}else await invalidate(l)}else if(setting){l.settings[setting]=el.type==='checkbox'?el.checked:['instructions','geminiStyle','pace'].includes(setting)?el.value:clamp(Number(el.value)||0,setting==='speed'?.7:0,setting==='temperature'?2:setting==='speed'?1.2:1);await invalidate(l)}}catch(err){note(err.message,true);draw()}});
$('lines').addEventListener('click',async e=>{const btn=e.target.closest('button[data-act]');if(!btn||busy)return;const l=project.lines.find(x=>x.id===btn.closest('.line').id);if(!l)return;try{switch(btn.dataset.act){case'gen':await generate([l.id]);break;case'voiceSpeaker':await applySpeakerVoice(l);break;case'audio':btn.closest('.line').querySelector('[data-audio]').click();break;case'play':{let b=await read(storeName,l.tts.audioKey);if(!b)throw Error('MP3 не найден');if(monitor)monitor.pause();let u=URL.createObjectURL(b);monitor=new Audio(u);monitor.addEventListener('ended',()=>URL.revokeObjectURL(u),{once:true});monitor.addEventListener('pause',()=>URL.revokeObjectURL(u),{once:true});await monitor.play();break}case'seek':if(sourceBlob){$('video').currentTime=effective(l);await $('video').play()}break;case'remove':if(confirm('Удалить эту реплику? Кэш останется до очистки проекта.')){project.lines=project.lines.filter(x=>x.id!==l.id);await save();draw()}break}}catch(err){note(err.message,true)}});
$('voiceSearch').oninput=drawCatalog;
$('favOnly').onchange=drawCatalog;
$('restoreVoices').onclick=async()=>{if(busy)return;try{for(const id of GEMINI_VOICES)if(voiceMeta(id).hidden)voiceCatalog.items[id]={...voiceMeta(id),hidden:false};await saveCatalog();draw();drawCatalog();note('Скрытые голоса восстановлены.')}catch(e){note(e.message,true)}};
$('voiceList').addEventListener('click',async e=>{const btn=e.target.closest('button[data-va]');if(!btn||busy)return;let id=btn.closest('[data-voice]').dataset.voice;try{if(btn.dataset.va==='listen')await sampleVoice(id);else await updateCatalog(id,btn.dataset.va)}catch(err){note(err.message,true)}});
window.addEventListener('pagehide',()=>{flushDialogueEdit();if(previewURL)URL.revokeObjectURL(previewURL);if(sourceURL)URL.revokeObjectURL(sourceURL);if(resultURL)URL.revokeObjectURL(resultURL);if(monitor)monitor.pause()});
(async()=>{try{caps=await fetch('/api/status').then(r=>r.json());$('wbVersion').textContent=(caps.version||'Старая версия')+(caps.launchMode==='background'?' · тихий запуск':'');$('health').textContent=caps.ffmpeg?'FFmpeg подключён':'FFmpeg / FFprobe не найдены';$('health').className=caps.ffmpeg?'ok':'warning';$('keyInfo').textContent='yt-dlp: '+(caps.yt_dlp?'установлен':'не установлен (для ссылок)');renderKeyStatus();db=await openDB();voiceCatalog=await read('voices','catalog')||{selected:'Kore',items:{}};project=await read('project','current')||defaults();sourceBlob=await read('source','current')||null;for(const l of project.lines){if(['queued','generating'].includes(l.tts.status)){l.tts.status='error';l.tts.error='Предыдущая сессия прервана. Проверьте баланс перед повтором.'}if(l.tts.status==='ready'&&!await read(storeName,l.tts.audioKey))l.tts=blankTts()}setSourcePreview();mixView();draw();initCompactDialogues();drawCatalog();drawAnalysis();if(caps.version!==WORKBENCH_VERSION){note('Запущена прежняя версия сервера. Нажмите «Обновить обработчик» и запустите скачанный файл.',true);setBusy(true);$('wbUpdate').hidden=false;return}await save();note('Готово к работе.')}catch(e){note('Не удалось запустить: '+e.message,true);setBusy(true)}})();
