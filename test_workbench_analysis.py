import json, re, tempfile, threading, urllib.request, urllib.error
from pathlib import Path
from unittest.mock import patch
import workbench_server as w
from test_workbench import ff, multipart

def run():
    with tempfile.TemporaryDirectory() as folder:
        wd=Path(folder);src=wd/'src.mp4'
        ff('-f','lavfi','-i','color=c=red:s=160x120:r=25:d=2','-f','lavfi','-i','color=c=blue:s=160x120:r=25:d=2','-f','lavfi','-i','color=c=green:s=160x120:r=25:d=2','-f','lavfi','-i','sine=frequency=440:duration=6','-filter_complex','[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]','-map','[v]','-map','3:a','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',src)
        scenes=w.detect_scenes(src,wd,.22)
        assert len(scenes)>=2,scenes
        assert scenes[0]['startSec']==0 and abs(scenes[-1]['endSec']-6)<.1,scenes
        assert any(abs(s['startSec']-2)<.1 for s in scenes) or any(abs(s['startSec']-4)<.1 for s in scenes),scenes
        assert all(a['endSec']==b['startSec'] for a,b in zip(scenes,scenes[1:]))
        print('OK: local FFmpeg scene change detection on synthetic colors',scenes)
        orig=[{"word":"Hello","start":0.5,"end":0.9,"speaker_id":0},{"word":"there","start":1,"end":1.2,"speaker_id":0},{"word":"Yes","start":1.3,"end":1.7,"speaker_id":1},{"word":"again","start":3.0,"end":3.4,"speaker_id":1}]
        grouped=w.group_words({"words":orig},6)
        assert [x['text'] for x in grouped]==['Hello there','Yes','again']
        assert [x['speakerId'] for x in grouped]==['speaker_1','speaker_2','speaker_2']
        assert w.group_words({'words':[]},6)==[]
        try:w.group_words({'words':[{'text':'missing','speaker_id':0}]},6);raise AssertionError('Invented timestamps')
        except w.Problem:pass
        with w.http.server.ThreadingHTTPServer(('127.0.0.1',0),w.Handler) as s:
            t=threading.Thread(target=s.serve_forever,daemon=True);t.start()
            origin='http://127.0.0.1:'+str(s.server_port)
            def post(path,data,form=False,authorized=True):
                if form:body,ct=multipart([('video',src.read_bytes()),('project_json',json.dumps(data).encode())])
                else:body,ct=json.dumps(data).encode(),'application/json'
                h={'Content-Type':ct,'Origin':origin,'X-Workbench-Token':w.TOKEN if authorized else 'bad'}
                return json.load(urllib.request.urlopen(urllib.request.Request(origin+path,body,h),timeout=120))
            assert post('/api/workbench/scenes',{'threshold':.22},True)['scenes']==scenes
            # HTTP contract: status never includes plaintext; token and origin required.
            fake="sk-spicy-test-placeholder-no-network"
            keyfile=wd/"spicyapi.dpapi"
            def mock_dpapi(raw,protect):return bytes(x^0xA5 for x in raw)
            with patch.object(w,"key_storage_kind",return_value="windows"),patch.object(w,"key_path",return_value=keyfile),patch.object(w,"dpapi_transform",side_effect=mock_dpapi):
                try:post('/api/workbench/key/save',{'key':fake},authorized=False);raise AssertionError('Key write without CSRF')
                except urllib.error.HTTPError as e:assert e.code==403
                assert not keyfile.exists()
                saved=post('/api/workbench/key/save',{'key':fake})
                assert saved['spicySaved'] and fake not in json.dumps(saved)
                assert fake.encode() not in keyfile.read_bytes()
                assert w.spicy_key({})==fake
                assert w.spicy_key({'key':'temporary-override'})=='temporary-override'
                assert w.saved_spicy_key()==fake
                state=json.load(urllib.request.urlopen(origin+'/api/status'))
                assert state['spicySaved'] and fake not in json.dumps(state)
                try:post('/api/workbench/key/forget',{'confirmed':False});raise AssertionError('Unconfirmed forget')
                except urllib.error.HTTPError as e:assert e.code==400
                assert keyfile.exists()
                assert not post('/api/workbench/key/forget',{'confirmed':True})['spicySaved']
                assert not keyfile.exists()
            with patch.object(w,'key_storage_kind',return_value=''),patch.dict(w.os.environ,{'SPICY_API_KEY':'env-fake-key'}):
                assert w.spicy_key({})=='env-fake-key'
                try:post('/api/workbench/key/save',{'key':fake});raise AssertionError('Plaintext fallback')
                except urllib.error.HTTPError as e:assert e.code==400

            def fake_upload(path,key):
                dur,streams=w.probe(path)
                assert 5.9<dur<6.2 and streams[0]['codec_name']=='mp3' and streams[0]['channels']==1
                return 'spicy://f/fil_mock'
            asr={'key':'fake-local-test','authorized':True,'requestId':'asr_fixture','language':'en-US'}
            with patch.object(w,'audio_upload',side_effect=fake_upload),patch.object(w,'spicy_request',return_value={'taskId':'job_mock','state':'queued','estimatedCost':'0.000252'}) as api:
                r=post('/api/workbench/transcribe',asr,True)
                assert r['taskId']=='job_mock'
                assert api.call_count==1
                assert api.call_args.args[3]=={'model':w.ASR_MODEL,'input':{'audio_url':'spicy://f/fil_mock','audio_input_format':'mp3','word_timestamps':True,'diarize':True,'text_normalization':False,'filler_words':True,'language':'en-US'}}
                assert api.call_args.args[4]=='asr_fixture'
            with patch.object(w,'spicy_request',return_value={'model':w.ASR_MODEL,'state':'succeeded','cost':'0.000252','settled':True,'output':{'transcript':{'words':orig,'language':'en','duration':6}}}) as api:
                r=post('/api/workbench/transcribe/status',{'key':'fake-local-test','taskId':'job_mock','durationSec':6})
                assert r['lines']==grouped and api.call_count==1 and api.call_args.args[0]=='GET'
            with patch.object(w,'audio_upload') as upload:
                try:post('/api/workbench/transcribe',{**asr,'authorized':False},True);raise AssertionError('Missing consent')
                except urllib.error.HTTPError as e:assert e.code==400
                assert upload.call_count==0
            rows=[{'id':'a','text':'Hello'},{'id':'b','text':'Goodbye'}];tr={'authorized':True,'key':'fake-local-test','requestId':'translate_fixture','lines':rows}
            with patch.object(w,'spicy_request',return_value={'taskId':'job_trans','state':'queued'}) as api:
                assert post('/api/workbench/translate',tr)['taskId']=='job_trans'
                inp=api.call_args.args[3]
                assert inp['model']==w.CHAT_MODEL and inp['input']['response_format']=={'type':'json_object'}
                assert json.loads(inp['input']['messages'][1]['content'])['lines']==rows
                post('/api/workbench/translate',{**tr,'formatVersion':2})
                fmt=api.call_args.args[3]['input']['response_format']
                assert fmt['type']=='json_schema' and fmt['json_schema']['strict']
                assert fmt['json_schema']['schema']['properties']['lines']['items']['properties']['id']['enum']==['a','b']

            status={'key':'fake-local-test','taskId':'job_trans','lines':rows}
            translated=[{'id':'b','text':'До свидания'},{'id':'a','text':'Привет'}]
            with patch.object(w,'spicy_request',return_value={'state':'succeeded','model':w.CHAT_MODEL,'output':{'text':json.dumps({'lines':translated})}}):
                assert [x['text'] for x in post('/api/workbench/translate/status',status)['lines']]==['Привет','До свидания']
            with patch.object(w,'spicy_request',return_value={'state':'succeeded','output':{'text':json.dumps({'lines':[translated[0],translated[0]]})}}):
                result=post('/api/workbench/translate/status',status)
                assert result['state']=='invalid_output' and result['retryable'] and 'lines' not in result
            for payload in [
                chr(96)*3+'json\n'+json.dumps({'lines':translated})+'\n'+chr(96)*3,
                json.dumps(translated),
                json.dumps({'translations':[{'id':'b','translation':'До свидания'},{'id':'a','translation':'Привет'}]}),
                json.dumps({'a':'Привет','b':'До свидания'}),
                json.dumps(json.dumps({'lines':translated})),
            ]:
                with patch.object(w,'spicy_request',return_value={'state':'succeeded','output':{'text':payload}}) as api:
                    result=post('/api/workbench/translate/status',status)
                    assert [x['text'] for x in result['lines']]==['Привет','До свидания']
                    assert api.call_count==1 and api.call_args.args[0]=='GET'
            for payload,retry in [('{"lines":',True),('I cannot fulfill this request.',False),('{"refusal":"No"}',False),('{"a":"one","a":"two","b":"three"}',True)]:
                with patch.object(w,'spicy_request',return_value={'state':'succeeded','output':{'text':payload}}):
                    result=post('/api/workbench/translate/status',status)
                    assert result['state']=='invalid_output' and result['retryable']==retry and 'lines' not in result
            with patch.object(w,'spicy_request',return_value={'state':'failed','errorCode':'content_rejected'}):
                assert post('/api/workbench/translate/status',status)['state']=='rejected'
            try:post('/api/workbench/scenes',{'threshold':.22},True,False);raise AssertionError('Missing token accepted')
            except urllib.error.HTTPError as e:assert e.code==403
            s.shutdown()
        print('OK: multipart ASR -> real MP3 extraction -> mocked upload/create/poll, speaker mapping, consent, original text, strict translation ID validation, CSRF.')
if __name__=='__main__':run()
