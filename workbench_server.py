"""Fotoshoot local dubbing service. Standard library only, private loopback.
Keys are supplied per request; source/MP3 files exist in isolated temporary directories.
No access to PRO+, CONTROL, browser profiles or Fotoshoot's existing storage.
"""
from __future__ import annotations
import argparse, email.message, hashlib, logging, hmac, http.server, ipaddress, json, math, mimetypes, os, re, secrets, shutil, socket, subprocess, sys, tempfile, threading, time, urllib.error, urllib.parse, urllib.request, webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = 18791
VERSION = "v2026.12.27-35"
RUN_MODE = "interactive"
INSTALLATION = hashlib.sha256(os.path.normcase(str(ROOT)).encode("utf-8")).hexdigest()
LOG = logging.getLogger("workbench")
MAX_VIDEO = 250 * 1024**2
MAX_LINK = 100 * 1024**2
MAX_AUDIO = 10 * 1024**2
MAX_FORM = 350 * 1024**2
MAX_DURATION = 1800
TOKEN = secrets.token_urlsafe(32)
RENDER_LOCK = threading.Lock()
PAID_LOCK = threading.Lock()
FFMPEG = shutil.which("ffmpeg")
FFPROBE = shutil.which("ffprobe")
HOSTS = {"youtube.com","www.youtube.com","m.youtube.com","youtu.be","instagram.com","www.instagram.com","vk.com","www.vk.com","vkvideo.ru","www.vkvideo.ru","rutube.ru","www.rutube.ru"}
ID = re.compile(r"[A-Za-z0-9_-]{1,80}\Z")
GEMINI_MODEL = "google/gemini-3.8-flash-tts/text-to-speech"
GEMINI_VOICES = tuple("Achernar Achird Algenib Algieba Alnilam Aoede Arlo Autonoe Bodi Brio Callirrhoe Charon Cleo Cruz Daro Despina Elio Enceladus Enya Enzo Erinome Fenrir Finn Fola Gacrux Gero Hali Iapetus Jett Jori Kira Knox Koda Kore Laomedeia Leda Lora Ludo Lumi Mako Milo Neno Nika Nyla Olin Orus Puck Pulcherrima Rami Rasalgethi Riko Rina Sadachbia Sadaltager Sami Schedar Sola Sulafat Tari Tavi Tova Umbriel Varo Veda Vindemiatrix Zali Zeno Zephyr Zubenelgenubi Zuri".split())
GEMINI_STYLES = ("","whisper","empathetic","vocal_smile","newscaster","promo_hype","deadpan")
GEMINI_PACES = ("","natural","rapid_fire","the_drift","staccato")
DEFAULT_RUSSIAN = "Speak the Russian transcript naturally, as a native Russian speaker. Read the text exactly as written. Do not speak these instructions."

class Problem(Exception): pass

def number(x, low, high, label):
    if isinstance(x, bool): raise Problem(label)
    try: x = float(x)
    except (TypeError, ValueError): raise Problem(label)
    if not math.isfinite(x) or not low <= x <= high: raise Problem(label)
    return x

def ff(args, timeout=1800, cwd=None):
    if not FFMPEG: raise Problem("FFmpeg не найден в PATH. Установите FFmpeg.")
    cmd=[FFMPEG,"-nostdin","-y","-v","error",*map(str,args)]
    try: p=subprocess.run(cmd,capture_output=True,timeout=timeout,cwd=cwd,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    except subprocess.TimeoutExpired: raise Problem("Превышено время обработки FFmpeg.")
    if p.returncode and "-/filter_complex" in cmd and any(x in p.stderr.lower() for x in (b"unrecognized option",b"option not found")):
        cmd[cmd.index("-/filter_complex")]="-filter_complex_script"
        try: p=subprocess.run(cmd,capture_output=True,timeout=timeout,cwd=cwd,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        except subprocess.TimeoutExpired: raise Problem("Превышено время обработки FFmpeg.")
    if p.returncode: raise Problem("FFmpeg не смог обработать входные файлы. Проверьте кодеки и свободное место.")

def probe(path):
    if not FFPROBE: raise Problem("FFprobe не найден в PATH.")
    try:
        p=subprocess.run([FFPROBE,"-v","error","-show_streams","-show_format","-of","json",str(path)],capture_output=True,timeout=45,check=True,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        data=json.loads(p.stdout); duration=float(data["format"]["duration"])
        if not math.isfinite(duration) or duration<=0: raise ValueError()
        return duration, data.get("streams",[])
    except (ValueError, KeyError, subprocess.SubprocessError, OSError): raise Problem("Не удалось прочитать медиафайл.")

def video_info(src):
    d,s=probe(src)
    if d>MAX_DURATION: raise Problem("Видео длиннее 30 минут.")
    v=next((x for x in s if x.get("codec_type")=="video"),None)
    if not v: raise Problem("В файле нет видеодорожки.")
    if int(v.get("width",0))*int(v.get("height",0)) > 4096*4096: raise Problem("Видео больше допустимого 4K.")
    a=next((x for x in s if x.get("codec_type")=="audio"),None)
    return d,v,a

def compatible(v,a):
    return v.get("codec_name")=="h264" and v.get("pix_fmt")=="yuv420p" and (not a or a.get("codec_name")=="aac")

def normalize(src,dst):
    d,v,a=video_info(src)
    args=["-i",src,"-map","0:v:0"]
    if a: args+=["-map","0:a:0"]
    if compatible(v,a): args+=["-c","copy"]
    else:
        args+=["-vf","pad=ceil(iw/2)*2:ceil(ih/2)*2,setsar=1","-c:v","libx264","-preset","veryfast","-crf","20","-pix_fmt","yuv420p"]
        if a: args+=["-c:a","aac","-b:a","192k","-ar","48000"]
    ff([*args,"-movflags","+faststart",dst])
    if dst.stat().st_size>MAX_VIDEO: raise Problem("Нормализованный MP4 превышает 250 МиБ.")
    video_info(dst)

def stamp(s):
    ms=round(max(0,s)*1000); h,ms=divmod(ms,3600000); m,ms=divmod(ms,60000); sec,ms=divmod(ms,1000)
    return f"{h:02}:{m:02}:{sec:02},{ms:03}"

def validate_project(data,duration,fields):
    if not isinstance(data,dict) or data.get("schemaVersion")!=1: raise Problem("Неверная версия проекта.")
    mix=data.get("mix"); lines=data.get("lines")
    if not isinstance(mix,dict) or not isinstance(lines,list) or len(lines)>240: raise Problem("Допустимо 0–240 реплик.")
    voices=number(mix.get("voicesVolume",1),0,2,"Громкость голосов: 0–2.")
    original=0 if mix.get("muteOriginal") is True else number(mix.get("originalVolume",.35),0,1.5,"Громкость исходника: 0–1,5.")
    rows=[]; seen=set(); used=set()
    for line in lines:
        if not isinstance(line,dict): raise Problem("Некорректная реплика.")
        ident=line.get("id","")
        if not isinstance(ident,str) or not ID.fullmatch(ident) or ident in seen: raise Problem("Повторный или некорректный ID реплики.")
        seen.add(ident)
        text=line.get("customText","")
        if not isinstance(text,str) or len(text)>4000: raise Problem("Текст реплики не более 4000 символов.")
        st=number(line.get("startSec"),0,duration,"Начало вне видео.")
        en=number(line.get("endSec"),0,duration+.05,"Конец вне видео.")
        if en<=st: raise Problem("Конец реплики должен быть позже начала.")
        offset=number(line.get("offsetSec",0),-5,5,"Сдвиг от −5 до +5 секунд.")
        pos=max(0,st+offset); end=min(duration,max(pos+.05,en+offset))
        muted=line.get("muted") is True
        field=line.get("audioField"); audio=None; actual=0
        if not muted and field is not None:
            if field!="audio_"+ident or field in used or field not in fields: raise Problem("Не найден фактический MP3 для реплики "+ident)
            used.add(field); audio=fields[field]
            if audio.stat().st_size>MAX_AUDIO: raise Problem("Аудиофайл больше 10 МиБ.")
            actual,streams=probe(audio)
            if actual>600 or not any(x.get("codec_type")=="audio" for x in streams): raise Problem("Некорректная аудиодорожка.")
            if pos>=duration or pos+actual>duration+.05: raise Problem("Озвучка выходит за конец видео. Сдвиньте/сократите реплику "+ident+".")
            end=min(duration,max(end,pos+actual))
        if not muted and not audio and text.strip() and mix.get("subtitlesOnly") is not True:
            raise Problem("Реплика "+ident+" не озвучена. Сгенерируйте, загрузите MP3 или отключите её.")
        if not muted and text.strip() and pos>=duration: raise Problem("Реплика выходит за видео.")
        rows.append((ident,pos,end,text,muted,audio,actual))
    unexpected=set(fields)-{"video","project_json"}-used
    if unexpected: raise Problem("Неожиданные вложения в рендере.")
    return original, voices, rows

def render(src, data, fields, out, wd):
    duration,v,a=video_info(src)
    original,volume,rows=validate_project(data,duration,fields)
    mix=data["mix"]; active=[r for r in rows if r[5] is not None and not r[4]]
    if shutil.disk_usage(wd).free < max(src.stat().st_size*3,256*1024**2): raise Problem("Недостаточно места для рендера.")
    args=["-i",src.name]; graph=[]; labels=[]
    # Resample stereo, delay each voice, mix without normalizing away the dialogue.
    for n,r in enumerate(active,1):
        args+=["-i",r[5].name]
        delay=round(r[1]*1000); graph.append(f"[{n}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,volume={volume:.5f},adelay={delay}:all=1[v{n}]"); labels.append(f"[v{n}]")
    if a: graph.append(f"[0:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,volume={original:.5f},apad,atrim=duration={duration:.6f}[orig]")
    else: graph.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={duration:.6f}[orig]")
    if labels:
        graph.append("".join(labels)+f"amix=inputs={len(labels)}:duration=longest:normalize=0,apad,atrim=duration={duration:.6f}[voices]")
        if mix.get("ducking") is True and a and original>0:
            graph.extend(["[voices]asplit=2[key][voice]","[orig][key]sidechaincompress=threshold=0.035:ratio=10:attack=15:release=220[duck]","[duck][voice]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=0[out]"])
        else: graph.append("[orig][voices]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=0[out]")
    else: graph.append("[orig]alimiter=limit=0.95:level=0[out]")
    captions=[]
    if mix.get("exportMovTextSrt") is True:
        for r in sorted(rows,key=lambda x:x[1]):
            if not r[4] and r[3].strip() and r[2]>r[1]:
                captions.append(f"{len(captions)+1}\n{stamp(r[1])} --> {stamp(r[2])}\n{r[3].strip().replace('-->','—')}\n")
    submap=[]
    if captions:
        srt=wd/"captions.srt";srt.write_text("\n".join(captions),encoding="utf-8")
        args+=["-i",srt.name];submap=["-map",f"{1+len(active)}:s:0","-c:s","mov_text"]
    # Graph in a file avoids Windows command-length issues with many voice inputs.
    graphfile=wd/"mix.ffgraph";graphfile.write_text(";".join(graph),encoding="utf-8")
    # Use dedicated short relative file names and an argument vector; never invoke shell.
    codec=["-c:v","copy"] if v.get("codec_name")=="h264" and v.get("pix_fmt")=="yuv420p" else ["-vf","pad=ceil(iw/2)*2:ceil(ih/2)*2,setsar=1","-c:v","libx264","-preset","veryfast","-crf","18","-pix_fmt","yuv420p"]
    ff([*args,"-/filter_complex",graphfile.name,"-map","0:v:0","-map","[out]",*submap,*codec,"-c:a","aac","-b:a","192k","-ar","48000","-t",f"{duration:.6f}","-movflags","+faststart",out.name],cwd=wd)
    d,vid,aud=video_info(out)
    if not compatible(vid,aud) or not aud or abs(d-duration)>.20: raise Problem("Проверка итогового MP4 не пройдена.")

class Limited:
    def __init__(self,stream,n):self.s=stream;self.n=n
    def line(self,n=65536):
        if self.n<=0:return b""
        chunk=self.s.readline(min(n,self.n));self.n-=len(chunk);return chunk

def multipart(stream, length, content_type, wd):
    if not 0<length<=MAX_FORM:raise Problem("Размер запроса превышает 350 МиБ.")
    msg=email.message.Message();msg["Content-Type"]=content_type
    b=msg.get_param("boundary")
    if msg.get_content_type()!="multipart/form-data" or not isinstance(b,str) or not re.fullmatch(r"[a-zA-Z0-9'()+_,./:=? -]{1,70}",b):raise Problem("Некорректный multipart.")
    delimiter=b"--"+b.encode("ascii"); r=Limited(stream,length)
    if r.line().rstrip(b"\r\n")!=delimiter:raise Problem("Некорректное начало multipart.")
    fields={}
    while True:
        headers=email.message.Message()
        for i in range(24):
            line=r.line(8192)
            if line in (b"\r\n",b"\n"):break
            if not line or len(line)>=8192 or b":" not in line:raise Problem("Некорректный заголовок части.")
            k,val=line.decode("latin1").split(":",1);headers[k]=val.strip()
        else:raise Problem("Слишком много заголовков.")
        name=headers.get_param("name",header="Content-Disposition")
        if not isinstance(name,str) or not re.fullmatch(r"(?:video|project_json|audio_[A-Za-z0-9_-]{1,80})",name) or name in fields or len(fields)>=242:raise Problem("Неверное имя вложения.")
        cap=MAX_VIDEO if name=="video" else 2*1024**2 if name=="project_json" else MAX_AUDIO
        path=wd/("src.mp4" if name=="video" else "project.json" if name=="project_json" else "a"+str(len(fields))+".mp3")
        size=0; tail=b""; at_start=True
        with path.open("wb") as target:
            while True:
                chunk=r.line()
                if not chunk:raise Problem("Передача прервана.")
                if at_start and chunk.rstrip(b"\r\n") in (delimiter,delimiter+b"--"):
                    end=chunk.rstrip(b"\r\n")==delimiter+b"--";break
                if tail:target.write(tail);size+=len(tail)
                if chunk.endswith(b"\r\n"):body,tail=chunk[:-2],b"\r\n"
                elif chunk.endswith(b"\n"):body,tail=chunk[:-1],b"\n"
                else:body,tail=chunk,b""
                target.write(body);size+=len(body);at_start=bool(tail)
                if size+len(tail)>cap+2:raise Problem("Вложение превышает свой лимит.")
        if size>cap:raise Problem("Вложение превышает свой лимит.")
        fields[name]=path
        if end:return fields

def voice_options(s):
    if not isinstance(s,dict):raise Problem("Неверные настройки голоса.")
    return {k:number(s.get(k,v),lo,hi,"Неверная настройка "+k) for k,v,lo,hi in [("stability",.5,0,1),("similarity_boost",.8,0,1),("style",0,0,1),("speed",1,.7,1.2)]} | {"use_speaker_boost":bool(s.get("use_speaker_boost",True))}

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*_args,**_kwargs): return None

def spicy_request(method, path, key, payload=None, idem=None):
    """Only the fixed SpicyAPI endpoint receives the account key."""
    headers={"Authorization":"Bearer "+key,"Accept":"application/json"}
    if payload is not None: headers["Content-Type"]="application/json"
    if idem: headers["Idempotency-Key"]=idem
    url="https://api.spicyapi.ai/api/v1"+path
    req=urllib.request.Request(url,None if payload is None else json.dumps(payload).encode(),headers=headers,method=method)
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=60) as response:
            raw=response.read(2*1024**2+1)
        if len(raw)>2*1024**2:raise Problem("Слишком большой ответ SpicyAPI.")
        doc=json.loads(raw)
    except urllib.error.HTTPError as e:
        raise Problem(f"SpicyAPI HTTP {e.code}. Проверьте ключ, баланс и историю задач; автоматически не повторяем.")
    except (urllib.error.URLError,TimeoutError,ValueError):
        raise Problem("SpicyAPI не подтвердил результат запроса. Проверьте историю задачи, повтор использует тот же ключ операции.")
    if not isinstance(doc,dict) or doc.get("code") not in (None,0,200):
        raise Problem("SpicyAPI отклонил запрос. Проверьте аккаунт и модель; повтор автоматически не выполняется.")
    result=doc.get("data",doc)
    if not isinstance(result,dict):raise Problem("Неизвестный ответ SpicyAPI.")
    return result

def download_gemini_wav(url):
    # The result URL comes only from the authenticated task, never from browser data.
    # Signed storage can redirect; check every hop and never attach the API key.
    for _ in range(4):
        u=urllib.parse.urlsplit(url)
        if u.scheme!="https" or not u.hostname or u.username or u.password or u.port not in (None,443):raise Problem("Небезопасный адрес аудио от провайдера.")
        try:
            ips={entry[4][0] for entry in socket.getaddrinfo(u.hostname,443,type=socket.SOCK_STREAM)}
            if not ips or any(not ipaddress.ip_address(ip).is_global for ip in ips):raise Problem("Недопустимый адрес аудио от провайдера.")
            with urllib.request.build_opener(NoRedirect()).open(urllib.request.Request(url,method="GET"),timeout=90) as response:
                raw=response.read(32*1024**2+1)
            if len(raw)>32*1024**2 or not (raw[:4]==b"RIFF" and raw[8:12]==b"WAVE"):raise Problem("Провайдер вернул не WAV или файл слишком большой.")
            return raw
        except urllib.error.HTTPError as e:
            location=e.headers.get("Location")
            if e.code in (301,302,303,307,308) and location:
                url=urllib.parse.urljoin(url,location)
                continue
            raise Problem("Не удалось получить WAV из задачи. Не запускайте новую генерацию, проверьте историю SpicyAPI.")
        except (urllib.error.URLError,TimeoutError,OSError,ValueError):
            raise Problem("Не удалось получить WAV из задачи. Не запускайте новую генерацию, проверьте историю SpicyAPI.")
    raise Problem("Слишком много перенаправлений результата SpicyAPI.")

def gemini_speech(data):
    text=data.get("text");voice=data.get("voiceId");model=data.get("model")
    if model!=GEMINI_MODEL or voice not in GEMINI_VOICES:raise Problem("Выберите голос из каталога Gemini Flash.")
    if not isinstance(text,str) or not 1<=len(text.strip())<=4000:raise Problem("Введите текст реплики 1–4000 символов.")
    key=data.get("key") or os.getenv("SPICY_API_KEY") or os.getenv("SPICYAPI_API_KEY","")
    if not isinstance(key,str) or not 1<=len(key)<=400 or any(ord(c)<33 or ord(c)>126 for c in key):raise Problem("Введите ключ SpicyAPI в локальной вкладке.")
    idem=data.get("requestId")
    if not isinstance(idem,str) or not ID.fullmatch(idem):raise Problem("Неверный ID операции TTS.")
    settings=data.get("settings",{})
    if not isinstance(settings,dict):raise Problem("Неверные настройки Gemini.")
    instructions=settings.get("instructions",DEFAULT_RUSSIAN)
    style=settings.get("geminiStyle","");pace=settings.get("pace","")
    if not isinstance(instructions,str) or len(instructions)>1000 or style not in GEMINI_STYLES or pace not in GEMINI_PACES:raise Problem("Неверные параметры интонации Gemini.")
    payload={"text":text.strip(),"voice_id":voice,"instructions":instructions or DEFAULT_RUSSIAN}
    if style:payload["style"]=style
    if pace:payload["pace"]=pace
    if "temperature" in settings:payload["temperature"]=number(settings["temperature"],0,2,"Температура Gemini: 0–2.")
    # No creation retry. The client persists the same idempotency key before paying.
    task=spicy_request("POST","/jobs/createTask",key,{"model":GEMINI_MODEL,"input":payload},idem)
    task_id=task.get("taskId") or task.get("id")
    if not isinstance(task_id,str) or not ID.fullmatch(task_id):raise Problem("SpicyAPI не вернул ID задачи; проверьте историю.")
    deadline=time.monotonic()+240
    while time.monotonic()<deadline:
        record=spicy_request("GET","/jobs/recordInfo?taskId="+urllib.parse.quote(task_id,safe=""),key)
        state=record.get("state")
        if state=="succeeded":
            assets=(record.get("output") or {}).get("assets") or []
            ready=next((x for x in assets if isinstance(x,dict) and x.get("url") and not x.get("pending") and not x.get("unavailable")),None)
            if ready:
                wav=download_gemini_wav(ready["url"])
                # Use the same mp3 storage/renderer contract as v32. No additional paid operation.
                with tempfile.TemporaryDirectory(prefix="fotoshoot_gemini_") as folder:
                    wd=Path(folder);source=wd/"voice.wav";out=wd/"voice.mp3";source.write_bytes(wav)
                    d,streams=probe(source)
                    if d>600 or not any(x.get("codec_type")=="audio" for x in streams):raise Problem("Некорректная длительность WAV.")
                    ff(["-i",source,"-vn","-c:a","libmp3lame","-b:a","192k","-ar","48000",out],timeout=120)
                    result=out.read_bytes()
                    if not result or len(result)>MAX_AUDIO:raise Problem("Озвучка превышает лимит 10 МиБ.")
                    return result
            if assets and all(isinstance(x,dict) and x.get("unavailable") for x in assets):raise Problem("Аудио задачи недоступно: "+task_id)
        elif state in ("failed","expired","cancelled","canceled"):
            raise Problem("Gemini TTS: "+str(state)+", задача "+task_id+". Проверьте её в SpicyAPI; новый запрос автоматически не отправлен.")
        elif state not in ("queued","running","pending","processing","succeeded"):
            raise Problem("Неизвестный статус задачи "+task_id+". Проверьте историю SpicyAPI.")
        time.sleep(2.5)
    raise Problem("Ожидание Gemini истекло; задача "+task_id+" может выполняться. Проверьте историю; повтор использует тот же ID операции.")

def synthesize(data):
    if data.get("voiceSource")=="spicy_gemini":return gemini_speech(data)
    text=data.get("text");voice=data.get("voiceId");model=data.get("model");source=data.get("voiceSource")
    if not isinstance(text,str) or not 1<=len(text.strip())<=4000 or not isinstance(voice,str) or not ID.fullmatch(voice):raise Problem("Проверьте текст и ID голоса.")
    settings=voice_options(data.get("settings",{}))
    key=data.get("key") or os.getenv("OPENROUTER_API_KEY" if source=="openrouter" else "ELEVENLABS_API_KEY","")
    if not isinstance(key,str) or not 1<=len(key)<=400 or any(ord(c)<33 or ord(c)>126 for c in key):raise Problem("Нужен корректный ключ выбранного провайдера.")
    if source=="openrouter":
        if model not in ("elevenlabs/eleven-v4","elevenlabs/eleven-v4-turbo","elevenlabs/eleven-multilingual-v2"):raise Problem("Неподдерживаемая модель OpenRouter.")
        if not model.endswith("multilingual-v2"):settings.pop("speed",None)
        body={"model":model,"voice":voice,"input":text,"response_format":"mp3","provider":{"options":{"elevenlabs":{"voice_settings":settings}}}}
        url="https://openrouter.ai/api/v1/audio/speech";headers={"Authorization":"Bearer "+key}
    elif source=="voicelab_direct":
        if model!="eleven_multilingual_v2":raise Problem("Для прямого ElevenLabs выберите multilingual v2.")
        body={"text":text,"model_id":model,"voice_settings":settings}
        url="https://api.elevenlabs.io/v1/text-to-speech/"+urllib.parse.quote(voice,safe="")+"?output_format=mp3_44100_128";headers={"xi-api-key":key}
    else:raise Problem("Неизвестный провайдер.")
    req=urllib.request.Request(url,json.dumps(body).encode(),headers={**headers,"Content-Type":"application/json","Accept":"audio/mpeg"},method="POST")
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=150) as response:
            result=response.read(MAX_AUDIO+1)
    except urllib.error.HTTPError as e:raise Problem(f"Провайдер TTS: HTTP {e.code}. Проверьте ключ, модель и баланс. Повтор автоматически не выполнен.")
    except (urllib.error.URLError,TimeoutError):raise Problem("Сетевой сбой TTS; проверьте историю/баланс перед новым платным запуском.")
    if len(result)>MAX_AUDIO or not (result.startswith(b"ID3") or len(result)>2 and result[0]==255 and result[1]&224==224):raise Problem("Провайдер не вернул MP3.")
    return result

def import_url(data, wd):
    if data.get("authorized") is not True:raise Problem("Подтвердите право на обработку этого видео.")
    url=data.get("url","")
    if not isinstance(url,str) or len(url)>2048:raise Problem("Вставьте HTTPS-ссылку на ролик.")
    u=urllib.parse.urlsplit(url)
    if u.scheme!="https" or u.hostname not in HOSTS or u.username or u.password or u.port not in (None,443):raise Problem("Разрешены только публичные ссылки YouTube, Instagram, VK и Rutube.")
    if u.hostname in ("instagram.com","www.instagram.com") and not re.fullmatch(r"/(?:reel|reels|p|tv)/[A-Za-z0-9_-]+/?",u.path):raise Problem("Нужна ссылка на Reel или видео-публикацию.")
    if not shutil.which("yt-dlp"):
        raise Problem("Загрузчик не установлен: выполните python -m pip install -U yt-dlp[default]. Можно загрузить свой MP4 вручную.")
    if not FFMPEG:raise Problem("Для загрузки нужен FFmpeg.")
    try:
        p=subprocess.run([shutil.which("yt-dlp"),"--ignore-config","--no-playlist","--no-mtime","--socket-timeout","20","--retries","1","--fragment-retries","1","--max-filesize","100M","--match-filter","duration <= 1800","-f","bv*[height<=720]+ba/b[height<=720]/b","--merge-output-format","mp4","-o",str(wd/"link.%(ext)s"),"--",url],capture_output=True,timeout=480,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    except subprocess.TimeoutExpired:raise Problem("Загрузка не завершилась. Используйте локальный файл.")
    candidates=[f for f in wd.glob("link.*") if f.suffix.lower() in (".mp4",".webm",".mkv",".mov")]
    if p.returncode or not candidates:
        error=p.stderr.decode("utf8","replace").lower()
        reason="auth_required" if any(x in error for x in ("sign in","login","cookie","private","authentication")) else "age_gate" if "age" in error and "restrict" in error else "geo_blocked" if "region" in error or "country" in error else "size_limit" if "filesize" in error else "no_video"
        http_code=re.search(r"http(?:\s+error|\s+status)?[ :]+(4\d\d|5\d\d)\b",error)
        LOG.warning("URL import failed: %s; HTTP=%s",reason,http_code.group(1) if http_code else "unknown")
        raise Problem(reason+": Сайт не предоставил доступный ролик. Загрузите разрешённый MP4 вручную. Ограничения не обходятся.")
    src=max(candidates,key=lambda f:f.stat().st_size)
    if src.stat().st_size>MAX_LINK:raise Problem("size_limit: видео больше 100 МиБ.")
    out=wd/"normalized.mp4";normalize(src,out)
    if out.stat().st_size>MAX_LINK:raise Problem("size_limit: MP4 больше 100 МиБ.")
    return out

class Handler(http.server.BaseHTTPRequestHandler):
    server_version="FotoshootWorkbench/1"
    def log_message(self,*a):pass
    def safe_host(self):return self.headers.get("Host")==f"127.0.0.1:{self.server.server_port}"
    def send(self,status,mime,body,extra=None):
        self.send_response(status);self.send_header("Content-Type",mime);self.send_header("Content-Length",str(len(body)));self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.send_header("X-Frame-Options","DENY");self.send_header("Referrer-Policy","no-referrer");self.send_header("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        for k,v in (extra or {}).items():self.send_header(k,v)
        self.end_headers();self.wfile.write(body)
    def json(self,status,data):self.send(status,"application/json; charset=utf-8",json.dumps(data,ensure_ascii=False).encode())
    def file(self,path):
        self.send_response(200);self.send_header("Content-Type","video/mp4");self.send_header("Content-Length",str(path.stat().st_size));self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.end_headers()
        with path.open("rb") as f:shutil.copyfileobj(f,self.wfile,1024*1024)
    def do_GET(self):
        if not self.safe_host():return self.json(403,{"error":"Недопустимый Host."})
        if self.path=="/":
            return self.send(200,"text/html; charset=utf-8",(ROOT/"workbench.html").read_bytes().replace(b"__WORKBENCH_TOKEN__",TOKEN.encode()))
        if self.path=="/workbench.js":return self.send(200,"application/javascript; charset=utf-8",(ROOT/"workbench.js").read_bytes())
        if self.path=="/api/status":return self.json(200,{"ok":True,"service":"FotoshootWorkbenchLocal","version":VERSION,"launchMode":RUN_MODE,"installation":INSTALLATION,"busy":RENDER_LOCK.locked() or PAID_LOCK.locked(),"ffmpeg":bool(FFMPEG and FFPROBE),"yt_dlp":bool(shutil.which("yt-dlp")),"spicy":bool(os.getenv("SPICY_API_KEY") or os.getenv("SPICYAPI_API_KEY")),"geminiVoices":GEMINI_VOICES,"openrouter":bool(os.getenv("OPENROUTER_API_KEY")),"elevenDirect":bool(os.getenv("ELEVENLABS_API_KEY"))})
        return self.json(404,{"error":"Не найдено."})
    def do_POST(self):
        if not self.safe_host() or self.headers.get("Origin")!=f"http://127.0.0.1:{self.server.server_port}" or not hmac.compare_digest(self.headers.get("X-Workbench-Token",""),TOKEN):return self.json(403,{"error":"Откройте локальную вкладку Fotoshoot."})
        try:
            length=int(self.headers.get("Content-Length",0))
            if self.path=="/api/workbench/tts":
                if not 0<length<=32768:raise Problem("Неверный размер запроса.")
                data=json.loads(self.rfile.read(length))
                if not isinstance(data,dict):raise Problem("Нужен объект.")
                if not PAID_LOCK.acquire(False):return self.json(409,{"error":"Другая генерация уже запущена."})
                try: result=synthesize(data)
                finally: PAID_LOCK.release()
                return self.send(200,"audio/mpeg",result)
            if self.path not in ("/api/workbench/render","/api/media/normalize","/api/video/import-url"):return self.json(404,{"error":"Не найдено."})
            if not RENDER_LOCK.acquire(False):return self.json(409,{"error":"Другая обработка уже выполняется."})
            try:
                with tempfile.TemporaryDirectory(prefix="fotoshoot_dub_") as folder:
                    wd=Path(folder)
                    if self.path=="/api/video/import-url":
                        if not 0<length<=8192:raise Problem("Неверный размер запроса.")
                        return self.file(import_url(json.loads(self.rfile.read(length)),wd))
                    fields=multipart(self.rfile,length,self.headers.get("Content-Type",""),wd)
                    if "video" not in fields:raise Problem("Нет исходного видео.")
                    out=wd/"result.mp4"
                    if self.path=="/api/media/normalize":
                        if set(fields)!={"video"}:raise Problem("Лишние вложения.")
                        normalize(fields["video"],out)
                    else:
                        if "project_json" not in fields:raise Problem("Нет манифеста реплик.")
                        render(fields["video"],json.loads(fields["project_json"].read_text("utf-8")),fields,out,wd)
                    return self.file(out)
            finally:RENDER_LOCK.release()
        except (BrokenPipeError,ConnectionResetError):pass
        except (Problem,ValueError,TypeError,KeyError,json.JSONDecodeError) as e:
            self.json(400,{"error":str(e) if isinstance(e,Problem) else "Некорректный запрос или файл."})
        except Exception as exc:
            LOG.error("Local request failed: %s",type(exc).__name__)
            self.json(500,{"error":"Ошибка локального сервера. Проверьте файлы, FFmpeg и свободное место."})

def main():
    parser=argparse.ArgumentParser();parser.add_argument("--port",type=int,default=PORT);parser.add_argument("--no-browser",action="store_true");args=parser.parse_args()
    with http.server.ThreadingHTTPServer(("127.0.0.1",args.port),Handler) as server:
        url=f"http://127.0.0.1:{server.server_port}/"
        print("Fotoshoot • Обработка видео:",url,flush=True)
        print("FFmpeg / FFprobe:", "OK" if FFMPEG and FFPROBE else "НЕ НАЙДЕНЫ",flush=True)
        if not args.no_browser:threading.Timer(.25,lambda:webbrowser.open(url)).start()
        try:server.serve_forever()
        except KeyboardInterrupt:pass
if __name__=="__main__":main()
