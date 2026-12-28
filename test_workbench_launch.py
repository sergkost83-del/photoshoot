import os, sys, tempfile, pathlib, shutil, subprocess, json, zipfile, base64, hashlib, re
from unittest.mock import patch
import workbench_launch as w
import workbench_control as c
import workbench_server as s
import build_workbench_update as b
from pathlib import Path

def expect_error(fn):
    try:fn()
    except c.ControlError:return
    raise AssertionError("Expected safe refusal")

legacy={"ok":True,"ffmpeg":True,"yt_dlp":True,"openrouter":False,"elevenDirect":False}
def check():
    assert w.known_status(legacy)
    assert w.known_status({**legacy,"spicy":False,"geminiVoices":["Kore"]})
    assert not w.known_status({**legacy,"not_workbench":True})
    assert not w.known_status({"ok":True})
    assert not w.known_status({"service":c.NAME,"launchMode":"background","busy":False,"installation":"invalid"})
    target=Path("test")
    sid="S-1-5-21-1-2-3-1000"
    with patch.object(c,"port_open",return_value=True),patch.object(c,"status",return_value={"ok":True}),patch.object(w,"inspect_listener") as inspector:
        expect_error(lambda:w.stop_previous(sid,target));assert not inspector.called
    with patch.object(c,"port_open",return_value=True),patch.object(c,"status",return_value={**legacy,"service":c.NAME,"launchMode":"background","busy":True,"version":"old","installation":"0"*64}),patch.object(w,"inspect_listener") as inspector:
        expect_error(lambda:w.stop_previous(sid,target));assert not inspector.called
    with patch.object(c,"port_open",return_value=True),patch.object(c,"status",return_value=legacy),patch.object(w,"inspect_listener",return_value={"active":True,"pid":17,"created":"timestamp"}) as inspector:
        expect_error(lambda:w.stop_previous(sid,target));assert inspector.call_count==1
    ident={"active":False,"pid":17,"created":"timestamp"}
    with patch.object(c,"port_open",return_value=True),patch.object(c,"status",return_value=legacy),patch.object(c,"wait_for",return_value=True),patch.object(w,"inspect_listener",return_value=ident) as inspector:
        w.stop_previous(sid,target);assert inspector.call_count==2 and inspector.call_args.kwargs["stop"]==ident
    print("OK: legacy exact schema, foreign/busy refusal, exact PID+creation stop contract")
    with tempfile.TemporaryDirectory() as d:
        target=Path(d)/"Папка с пробелами";target.mkdir()
        (target/"user_video.mp4").write_bytes(b"untouched");(target/"logs").mkdir();(target/"logs"/"workbench.log").write_bytes(b"keep")
        w.install_files(w.c.ROOT,target)
        assert (target/"user_video.mp4").read_bytes()==b"untouched"
        assert (target/"logs"/"workbench.log").read_bytes()==b"keep"
        w.check_package(target)
        data=s.load_assets(target)
        assert c.VERSION.encode() in data[0] and c.VERSION.encode() in data[1]
        (target/"workbench.js").write_text("old")
        try:s.load_assets(target);raise AssertionError("mixed assets accepted")
        except s.Problem:pass
        # The running process retains its startup snapshots even if disk files change.
        assert c.VERSION.encode() in s.JS_ASSET
        archive=Path(d)/"package.zip"
        with zipfile.ZipFile(archive,"w",compression=zipfile.ZIP_DEFLATED) as z:
            for f in w.FILES:z.write(w.c.ROOT/f,f)
        installer=Path(d)/"workbench_update.bat";b.build(archive,installer)
        lines=installer.read_bytes().splitlines();i=lines.index(b":WORKBENCH_PAYLOAD")
        assert hashlib.sha256(base64.b64decode(b"".join(lines[i+1:]),validate=True)).digest()==hashlib.sha256(archive.read_bytes()).digest()
        for line in lines:
            if b' -c "' in line:
                code=line.decode("ascii").split(' -c "',1)[1].rsplit('" "%~f0"',1)[0]
                compile(code,"bat_payload","exec")
        print("OK: Cyrillic path, user files/logs untouched, startup asset version gate, self-contained BAT payload")

def windows_check():
    # Runs on a clean Windows CI worker only. Real loopback listener uses the
    # actual old response shape and process name; no live user projects.
    if os.name!="nt":return
    if c.port_open():raise AssertionError("CI port already occupied")
    sid,_=c.user_identity()
    with tempfile.TemporaryDirectory() as d:
        root=Path(d);old=root/"old";old.mkdir();target=root/"Fotoshoot"/"workbench_local"
        legacy_script=old/"workbench_server.py"
        legacy_script.write_text("""import http.server,json
class H(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  raw=json.dumps({"ok":True,"ffmpeg":True,"yt_dlp":False,"openrouter":False,"elevenDirect":False}).encode()
  self.send_response(200);self.send_header("Content-Length",str(len(raw)));self.end_headers();self.wfile.write(raw)
 def log_message(self,*a):pass
http.server.ThreadingHTTPServer(("127.0.0.1",18791),H).serve_forever()
""",encoding="utf-8")
        proc=subprocess.Popen([sys.executable,str(legacy_script)],cwd=old,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            assert c.wait_for(lambda:c.status()==legacy|{"yt_dlp":False},seconds=15)
            with patch.dict(os.environ,{"LOCALAPPDATA":str(root)}),patch.object(c,"task_xml",return_value=None),patch.object(w.webbrowser,"open") as browser:
                w.launch(c.ROOT)
                assert browser.called
                assert proc.wait(timeout=10) is not None
                assert c.status()["version"]==c.VERSION
                assert c.status()["installation"]==c.path_id(target)
                assert (target/"workbench.js").exists()
                # Current version is reused, not restarted.
                identity=w.inspect_listener(sid);w.launch(c.ROOT)
                assert w.inspect_listener(sid)["pid"]==identity["pid"]
                # Real DPAPI API and process restart, isolated fake test key.
                import urllib.request
                def local_post(path, data, valid=True):
                    with urllib.request.urlopen(w.URL) as f:html=f.read().decode("utf-8")
                    token=re.search(r'<meta name="wb-token" content="([^"]+)"',html).group(1)
                    req=urllib.request.Request(w.URL.rstrip("/")+path,data=json.dumps(data).encode(),headers={"Content-Type":"application/json","Origin":w.URL.rstrip("/"),"X-Workbench-Token":token if valid else "invalid"})
                    return json.load(urllib.request.urlopen(req,timeout=10))
                fake="sk-spicy-test-placeholder-no-network"
                out=local_post("/api/workbench/key/save",{"key":fake})
                assert out["spicySaved"] and fake not in json.dumps(out)
                assert c.status()["spicySaved"] and fake not in json.dumps(c.status())
                stored=root/"Fotoshoot"/"credentials"/"spicyapi.dpapi"
                assert stored.exists() and fake.encode() not in stored.read_bytes()
                w.stop_previous(sid,target)
                assert not c.port_open()
                w.launch(c.ROOT)
                assert c.status()["spicySaved"]
                out=local_post("/api/workbench/key/forget",{"confirmed":True})
                assert not out["spicySaved"] and not stored.exists()
                w.stop_previous(sid,target)
                assert not c.port_open()
            print("OK Windows: real legacy replacement, process reuse, DPAPI credential continues after restart, forget works")
        finally:
            if proc.poll() is None:proc.terminate();proc.wait(timeout=10)
            if c.port_open() and w.known_status(c.status()):
                w.stop_previous(sid,target)

if __name__=="__main__":
    check()
    if "--windows" in sys.argv:windows_check()
