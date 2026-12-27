import os, sys, tempfile, subprocess, shutil, socket, time, json
from pathlib import Path
from unittest.mock import patch
import xml.etree.ElementTree as ET
import workbench_control as c

def check():
    sid="S-1-5-21-1-2-3-1000"
    with tempfile.TemporaryDirectory() as d:
        root=Path(d)/"Папка с пробелами";root.mkdir()
        pythonw=root/"Python"/"pythonw.exe"
        xml=c.build_task_xml(sid,pythonw,root)
        assert c.verify_task(xml,{sid},pythonw,root)
        assert not c.verify_task(xml,{"S-1-5-21-1-2-3-1001"},pythonw,root)
        assert not c.verify_task(xml,{sid},pythonw,root/"other")
        assert not c.verify_task(xml,{sid},root/"another.exe",root)
        t=ET.fromstring(xml);q=c.q
        assert t.findtext(q("Triggers")+"/"+q("LogonTrigger")+"/"+q("UserId"))==sid
        assert t.findtext(q("Settings")+"/"+q("MultipleInstancesPolicy"))=="IgnoreNew"
        assert t.findtext(q("Settings")+"/"+q("ExecutionTimeLimit"))=="PT0S"
        assert t.findtext(q("Principals")+"/"+q("Principal")+"/"+q("RunLevel"))=="LeastPrivilege"
        e=t.find(q("Actions")+"/"+q("Exec")+"/"+q("Arguments"));assert e.text.startswith('"') and "Папка с пробелами" in e.text
        e.text+=' --extra'
        assert not c.verify_task(ET.tostring(t),{sid},pythonw,root)
        print("OK: Unicode/spaces, interactive current-user logon, limited rights, no duplicate, and action/folder/user checks.")
    with patch.object(c,"require_owned"),patch.object(c,"port_open",return_value=True),patch.object(c,"status",return_value={"service":"unrelated"}),patch.object(c,"call_task") as task:
        for fn in (c.start,c.stop):
            try:fn({sid},Path("pythonw.exe"));raise AssertionError("foreign port accepted")
            except c.ControlError:pass
        assert not task.called
    with patch.object(c,"require_owned"),patch.object(c,"port_open",return_value=True),patch.object(c,"status",return_value={"service":c.NAME,"launchMode":"background","installation":c.path_id(),"busy":True}),patch.object(c,"call_task") as task:
        try:c.stop({sid},Path("pythonw.exe"));raise AssertionError("busy instance stopped")
        except c.ControlError:pass
        assert not task.called
    with patch.object(c,"task_xml",return_value=None),patch.object(c,"port_open",return_value=True),patch.object(c,"call_task") as task:
        try:c.install(sid,{sid},Path("pythonw.exe"));raise AssertionError("occupied port accepted")
        except c.ControlError:pass
        assert not task.called
    with patch.object(c,"task_xml",return_value=None),patch.object(c,"port_open",return_value=False),patch.object(c,"call_task",return_value=subprocess.CompletedProcess([],1,b"",b"")) as task:
        try:c.install(sid,{sid},Path("pythonw.exe"));raise AssertionError("failed install accepted")
        except c.ControlError:pass
        args=task.call_args.args
        assert "/create" in args and "/f" not in [x.lower() for x in args]
    print("OK: existing foreign listener, busy workbench, registration refusal; no broad process stop or forced overwrite.")
    # Run the same quiet entry point on isolated Linux fixture, without creating any Windows task.
    if c.port_open():
        print("SKIP: quiet entry point test: port 18791 already in use.")
    else:
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for name in ("workbench_server.py","workbench_background.pyw","workbench.html","workbench.js"):
                shutil.copyfile(c.ROOT/name,root/name)
            proc=subprocess.Popen([sys.executable,str(root/"workbench_background.pyw")],cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                assert c.wait_for(lambda:c.status().get("installation")==c.path_id(root)), "background server did not start"
                s=c.status();assert s["service"]==c.NAME and s["version"]==c.VERSION and s["launchMode"]=="background" and not s["busy"]
                second=subprocess.run([sys.executable,str(root/"workbench_background.pyw")],cwd=root,timeout=10)
                assert second.returncode==1 and proc.poll() is None
                assert c.status()["launchMode"]=="background"
                log=(root/"logs"/"workbench.log").read_text()
                assert "Starting local Workbench" in log and "Startup/server OS error" in log
                print("OK: silent loopback startup, status/version, occupied-port refusal, bounded log.")
            finally:
                proc.terminate();proc.wait(timeout=10)
if __name__=="__main__":check()
