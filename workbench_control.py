"""Explicit, per-user Windows Task Scheduler controls. No admin, no process kill."""
from __future__ import annotations
import argparse, csv, hashlib, io, json, os, re, socket, subprocess, sys, tempfile, time
from pathlib import Path
import urllib.request
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent
PORT = 18791
NAME = "FotoshootWorkbenchLocal"
MARKER = "Fotoshoot local workbench; managed by workbench_control.py; v1"
NS = "http://schemas.microsoft.com/windows/2004/02/mit/task"
VERSION = "v2026.12.28-39"
ET.register_namespace("", NS)

class ControlError(Exception):
    pass

def path_id(path=ROOT):
    return hashlib.sha256(os.path.normcase(str(Path(path).resolve())).encode("utf-8")).hexdigest()

def q(name): return f"{{{NS}}}{name}"
def child(parent, name, value=None, **attrs):
    node = ET.SubElement(parent, q(name), attrs)
    if value is not None: node.text = str(value)
    return node

def build_task_xml(sid, interpreter, root=ROOT):
    root = Path(root)
    task = ET.Element(q("Task"), {"version":"1.2"})
    reg = child(task,"RegistrationInfo");child(reg,"Description",MARKER);child(reg,"URI","\\"+NAME)
    triggers = child(task,"Triggers");login=child(triggers,"LogonTrigger");child(login,"Enabled","true");child(login,"UserId",sid)
    principals=child(task,"Principals");principal=child(principals,"Principal",id="Owner")
    child(principal,"UserId",sid);child(principal,"LogonType","InteractiveToken");child(principal,"RunLevel","LeastPrivilege")
    settings=child(task,"Settings");child(settings,"MultipleInstancesPolicy","IgnoreNew")
    child(settings,"DisallowStartIfOnBatteries","false");child(settings,"StopIfGoingOnBatteries","false")
    child(settings,"AllowHardTerminate","true");child(settings,"StartWhenAvailable","true")
    child(settings,"AllowStartOnDemand","true");child(settings,"Enabled","true")
    child(settings,"Hidden","false");child(settings,"ExecutionTimeLimit","PT0S")
    actions=child(task,"Actions",Context="Owner");execute=child(actions,"Exec")
    child(execute,"Command",str(interpreter));child(execute,"Arguments",'"'+str(root/"workbench_background.pyw")+'"')
    child(execute,"WorkingDirectory",str(root))
    return ET.tostring(task,encoding="utf-16",xml_declaration=True)

def samepath(a,b):
    if not a or not b: return False
    return os.path.normcase(os.path.abspath(os.path.expandvars(a))) == os.path.normcase(os.path.abspath(os.path.expandvars(str(b))))

def verify_task(raw, owner_ids, interpreter, root=ROOT):
    """Refuse to start, overwrite, stop or delete a task we do not own."""
    root=Path(root)
    try:
        try: t=ET.fromstring(raw)
        except ET.ParseError:
            # Some Windows console builds re-encode schtasks /query /xml output.
            encodings=("utf-16-le","utf-16-be") if b"\x00" in raw[:128] else ("oem","utf-8-sig")
            for encoding in encodings:
                try: t=ET.fromstring(raw.decode(encoding).lstrip("\ufeff"));break
                except (ET.ParseError,UnicodeError,LookupError):continue
            else:return False
        d=t.findtext(q("RegistrationInfo")+"/"+q("Description"))
        actions=t.find(q("Actions"));principals=t.find(q("Principals"))
        if d!=MARKER or actions is None or principals is None or len(actions)!=1 or len(principals)!=1: return False
        p=principals[0];a=actions[0]
        if a.tag!=q("Exec") or p.tag!=q("Principal"): return False
        owner=(p.findtext(q("UserId")) or "").casefold()
        args=a.findtext(q("Arguments")) or ""
        if args.startswith('"') and args.endswith('"'): args=args[1:-1]
        return (owner in {x.casefold() for x in owner_ids}
            and p.findtext(q("LogonType"))=="InteractiveToken"
            and p.findtext(q("RunLevel"))=="LeastPrivilege"
            and samepath(a.findtext(q("Command")),interpreter)
            and samepath(args,root/"workbench_background.pyw")
            and samepath(a.findtext(q("WorkingDirectory")),root))
    except (ET.ParseError,TypeError,ValueError):
        return False

def run(*args, input_text=None):
    return subprocess.run([*args],input=input_text,capture_output=True,timeout=35,
                          creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))

def call_task(*args, input_text=None):
    return run(str(Path(os.environ.get("SystemRoot",r"C:\Windows"))/"System32"/"schtasks.exe"),*args,input_text=input_text)

def user_identity():
    result=run(str(Path(os.environ.get("SystemRoot",r"C:\Windows"))/"System32"/"whoami.exe"),"/user","/fo","csv","/nh")
    if result.returncode: raise ControlError("Cannot identify the current Windows user.")
    sid=re.search(rb"S-1-(?:\d+-)+\d+",result.stdout)
    if not sid: raise ControlError("Cannot identify the current Windows SID.")
    sid=sid.group().decode("ascii")
    try:
        account=next(csv.reader(io.StringIO(result.stdout.decode("oem",errors="replace"))))[0]
    except (LookupError,StopIteration,IndexError):
        account=sid
    return sid,{sid,account}

def pythonw():
    exe=Path(sys.executable).resolve().with_name("pythonw.exe")
    if not exe.is_file():
        raise ControlError("pythonw.exe not found next to the installed Python. Install Python 3.10+ from python.org.")
    return exe

def task_xml():
    result=call_task("/query","/tn",NAME,"/xml")
    return result.stdout if not result.returncode else None

def require_owned(owner_ids, exe, raw=None):
    if raw is None: raw=task_xml()
    if not raw:
        raise ControlError("Workbench task not found (or access denied). Use install_autostart.bat first.")
    if not verify_task(raw,owner_ids,exe):
        raise ControlError("Existing task does not belong to this folder/Windows user. It was not changed.")
    return raw

def port_open():
    try:
        with socket.create_connection(("127.0.0.1",PORT),timeout=.5):return True
    except OSError:return False

def status():
    try:
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{PORT}/api/status",timeout=1.5) as response:
            data=json.loads(response.read(16384))
            return data if isinstance(data,dict) else {}
    except (OSError,ValueError):return {}

def is_ours(data):
    return (data.get("service")==NAME and data.get("installation")==path_id()
            and data.get("launchMode")=="background")

def wait_for(predicate, seconds=15):
    until=time.monotonic()+seconds
    while time.monotonic()<until:
        if predicate(): return True
        time.sleep(.4)
    return False

def start(owner_ids,exe):
    require_owned(owner_ids,exe)
    if port_open():
        data=status()
        if is_ours(data) and data.get("version")==VERSION:
            print("Workbench is already running. No duplicate was started.");return
        raise ControlError("Port 18791 is already in use. Close the old interactive Workbench console yourself, then retry. No process was stopped.")
    result=call_task("/run","/tn",NAME)
    if result.returncode: raise ControlError("Task Scheduler could not start Workbench. See Task Scheduler.")
    def ready():
        data=status();return is_ours(data) and data.get("version")==VERSION
    if not wait_for(ready):
        raise ControlError("Workbench did not report this version ready. Check logs/workbench.log and the task's last result.")
    print("Workbench is running quietly at http://127.0.0.1:18791/")
    print("FFmpeg/FFprobe:", "OK" if status().get("ffmpeg") else "NOT FOUND IN PATH")

def stop(owner_ids,exe):
    require_owned(owner_ids,exe)
    data=status()
    if is_ours(data) and data.get("busy"):
        raise ControlError("Workbench has an active render, import or TTS task. Wait for it to finish, then stop.")
    if port_open() and not is_ours(data):
        raise ControlError("Port 18791 belongs to another or interactive instance. Nothing was stopped.")
    result=call_task("/end","/tn",NAME)
    # When already stopped, Windows may return an error. Accept only if the
    # local port is free; no unrelated process is ever signalled.
    if not wait_for(lambda:not port_open(),seconds=10):
        raise ControlError("The task did not release port 18791. No other process was terminated.")
    if result.returncode:
        print("No listening Workbench instance found. Task Scheduler returned a nonzero result.")
    else:
        print("Workbench stopped. Browser data and source files were kept.")

def install(sid,owner_ids,exe):
    raw=task_xml()
    if raw:
        require_owned(owner_ids,exe,raw)
        print("Existing task belongs to this folder; autostart is already registered.")
    else:
        if port_open():
            raise ControlError("Port 18791 is busy. Close the old Workbench console first; no autostart changes made.")
        with tempfile.TemporaryDirectory(prefix="fotoshoot_task_") as folder:
            xml=Path(folder)/"task.xml";xml.write_bytes(build_task_xml(sid,exe))
            # Deliberately omit /F. A task we could not read is never overwritten.
            result=call_task("/create","/tn",NAME,"/xml",str(xml),input_text=b"N\r\n")
        if result.returncode: raise ControlError("Task registration failed. No existing task was overwritten. Check Task Scheduler permissions.")
        require_owned(owner_ids,exe)
        print("Autostart registered for the current Windows user only.")
    start(owner_ids,exe)

def remove(owner_ids,exe):
    require_owned(owner_ids,exe)
    stop(owner_ids,exe)
    result=call_task("/delete","/tn",NAME,"/f")
    if result.returncode or task_xml() is not None:
        raise ControlError("Autostart removal could not be verified. Check Task Scheduler.")
    print("Autostart removed. Workbench files and browser data were kept.")

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("action",choices=("install","start","stop","restart","remove"))
    a=parser.parse_args().action
    if os.name!="nt" or sys.version_info<(3,10):
        raise ControlError("Use Windows 10/11 and Python 3.10+.")
    for f in ("workbench_server.py","workbench_background.pyw","workbench.js","workbench.html"):
        if not (ROOT/f).is_file():raise ControlError("Extract all files to the same permanent folder.")
    sid,owner_ids=user_identity();exe=pythonw()
    if a=="install":install(sid,owner_ids,exe)
    elif a=="start":start(owner_ids,exe)
    elif a=="stop":stop(owner_ids,exe)
    elif a=="restart":stop(owner_ids,exe);start(owner_ids,exe)
    else:remove(owner_ids,exe)

if __name__=="__main__":
    try: main()
    except (ControlError,OSError,subprocess.SubprocessError) as exc:
        print("ERROR:",str(exc) if isinstance(exc,ControlError) else type(exc).__name__)
        raise SystemExit(1)
