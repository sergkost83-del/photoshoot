import importlib.util, io,json, tempfile, subprocess, threading, urllib.request, urllib.error,re
from unittest.mock import patch
from pathlib import Path
import workbench_server as w

def ff(*args):subprocess.run(['ffmpeg','-nostdin','-v','error','-y',*map(str,args)],check=True)
def multipart(parts):
    b='WBtest1234567';data=b''
    for key,value in parts:
        data+=('--'+b+'\r\nContent-Disposition: form-data; name="'+key+'"; filename="test"\r\n\r\n').encode()+value+b'\r\n'
    return data+('--'+b+'--\r\n').encode(),'multipart/form-data; boundary='+b
def check():
    with tempfile.TemporaryDirectory() as d:
        wd=Path(d);src=wd/'source.mp4';audio=wd/'voice.mp3';silent=wd/'silent.mp4'
        ff('-f','lavfi','-i','color=c=navy:s=320x240:r=30:d=6','-f','lavfi','-i','sine=frequency=250:duration=6','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',src)
        ff('-f','lavfi','-i','sine=frequency=600:duration=1.5','-c:a','libmp3lame',audio)
        ff('-i',src,'-an','-c:v','copy',silent)
        base={'schemaVersion':1,'mix':{'voicesVolume':1,'originalVolume':.35,'ducking':True,'exportMovTextSrt':True},'lines':[{'id':'seg_A','startSec':1,'endSec':3,'offsetSec':.2,'muted':False,'customText':'Test cue','audioField':'audio_seg_A'}]}
        with w.http.server.ThreadingHTTPServer(('127.0.0.1',0),w.Handler) as s:
            thread=threading.Thread(target=s.serve_forever,daemon=True);thread.start()
            origin=f'http://127.0.0.1:{s.server_port}'
            assert json.load(urllib.request.urlopen(origin+'/api/status'))['ffmpeg']
            html=urllib.request.urlopen(origin+'/').read().decode();token=re.search(r'name="wb-token" content="([^"]+)',html).group(1)
            assert token==w.TOKEN
            def post(path,parts,headers=True):
                blob,ct=multipart(parts);hdr={'Content-Type':ct}
                if headers:hdr|={'Origin':origin,'X-Workbench-Token':token}
                return urllib.request.urlopen(urllib.request.Request(origin+path,blob,hdr),timeout=120).read()
            def render(p,src=src,include=True):
                parts=[('video',src.read_bytes()),('project_json',json.dumps(p).encode())]
                if include:parts.append(('audio_seg_A',audio.read_bytes()))
                out=wd/'final.mp4';out.write_bytes(post('/api/workbench/render',parts));return w.probe(out)
            d1,streams=render(base); assert abs(d1-6)<.08,(d1,streams); assert any(x['codec_name']=='mov_text' for x in streams);assert any(x['codec_name']=='aac' for x in streams)
            d2,streams=render(base,silent);assert abs(d2-6)<.08;assert any(x['codec_name']=='aac' for x in streams)
            muted=json.loads(json.dumps(base));muted['lines'].append({'id':'seg_mute','startSec':4,'endSec':5,'offsetSec':0,'muted':True,'customText':'Muted cue','audioField':None})
            d3,streams=render(muted);assert abs(d3-6)<.08
            subtext=subprocess.run(['ffmpeg','-v','error','-i',str(wd/'final.mp4'),'-map','0:s:0','-f','srt','pipe:1'],capture_output=True,check=True).stdout
            assert b'Test cue' in subtext and b'Muted cue' not in subtext

            subtitle=json.loads(json.dumps(base));subtitle['lines'][0]['audioField']=None;subtitle['mix']['subtitlesOnly']=True
            assert abs(render(subtitle,include=False)[0]-6)<.08
            try:render(base,include=False);raise AssertionError('missing attachment allowed')
            except urllib.error.HTTPError as e:assert e.code==400
            bad=json.loads(json.dumps(base));bad['lines'][0]['startSec']=5;bad['lines'][0]['endSec']=6;bad['lines'][0]['offsetSec']=1.5
            try:render(bad);raise AssertionError('overrun allowed')
            except urllib.error.HTTPError as e:assert e.code==400
            try:post('/api/media/normalize',[('video',src.read_bytes())],False);raise AssertionError('missing token allowed')
            except urllib.error.HTTPError as e:assert e.code==403
            data=post('/api/media/normalize',[('video',src.read_bytes())]);(wd/'normalized.mp4').write_bytes(data);assert abs(w.probe(wd/'normalized.mp4')[0]-6)<.08
            s.shutdown()
        # Gemini provider contract: offline mock of task creation, status and WAV result.
        assert len(w.GEMINI_VOICES)==len(set(w.GEMINI_VOICES))==70
        original=wd/'voice.wav'
        ff('-f','lavfi','-i','sine=frequency=550:duration=1.5','-ar','24000','-ac','1',original)
        request_data={'text':'Привет!','voiceId':'Kore','voiceSource':'spicy_gemini','model':w.GEMINI_MODEL,'key':'fake-test-key-no-network','requestId':'tts_mock_123','settings':{'instructions':'Native Russian','geminiStyle':'whisper','pace':'natural','temperature':.7}}
        fake=[{'taskId':'task_mock'},{'state':'succeeded','output':{'assets':[{'url':'https://example.com/voice.wav','mime':'audio/wav'}]}}]
        with patch.object(w,'spicy_request',side_effect=fake) as api, patch.object(w,'download_gemini_wav',return_value=original.read_bytes()) as download:
            speech=w.synthesize(request_data)
            assert api.call_count==2
            method,path,key,payload,idem=api.call_args_list[0].args
            assert method=='POST' and path=='/jobs/createTask' and idem=='tts_mock_123'
            assert payload['input']=={'text':'Привет!','voice_id':'Kore','instructions':'Native Russian','style':'whisper','pace':'natural','temperature':.7}
            assert api.call_args_list[1].args[1]=='/jobs/recordInfo?taskId=task_mock'
            assert download.call_count==1
            (wd/'mock.mp3').write_bytes(speech); dur,streams=w.probe(wd/'mock.mp3')
            assert 1.4<dur<1.6 and any(x['codec_name']=='mp3' for x in streams)
        with patch.object(w,'spicy_request',side_effect=[{'taskId':'task_mock'},{'state':'failed'}]) as api:
            try: w.synthesize(request_data); raise AssertionError('terminal status ignored')
            except w.Problem as e: assert 'failed' in str(e) and api.call_count==2
        with patch.object(w,'spicy_request') as api:
            try: w.synthesize({**request_data,'voiceId':'BogusVoice'});raise AssertionError('unknown voice allowed')
            except w.Problem: assert api.call_count==0
        print('OK: 70 voices, mocked Gemini createTask/poll/WAV-to-MP3, terminal errors and voice validation.')
        # multipart must preserve exact binary even across very large lines/chunks
        test=bytes(range(256))*1000+b'\n'+b'a'*100000+b'\r\n'
        payload,ct=multipart([('video',test),('project_json',b'{}')])
        f=w.multipart(io.BytesIO(payload),len(payload),ct,wd);assert f['video'].read_bytes()==test
        assert w.stamp(59.9996)=='00:01:00,000'
        print('OK: HTTP render 6s, AAC, mov_text, silent input, SRT-only, missing MP3, overrun, CSRF, normalization and multipart byte integrity.')
if __name__=='__main__':check()
