"""One-click local package update. Only this application's verified idle listener may stop."""
from __future__ import annotations
import argparse, json, os, re, shutil, subprocess, sys, tempfile, time, webbrowser
from pathlib import Path
import xml.etree.ElementTree as ET
import workbench_control as c

FILES = ("workbench_server.py", "workbench.html", "workbench.js", "workbench_control.py",
         "workbench_background.pyw", "workbench_launch.py", "start_workbench.bat",
         "WORKBENCH_README.txt", "install_autostart.bat", "start_background.bat",
         "stop_background.bat", "restart_background.bat", "remove_autostart.bat")
URL = f"http://127.0.0.1:{c.PORT}/"
LEGACY_STATUS = {"ok", "ffmpeg", "yt_dlp", "openrouter", "elevenDirect"}
LEGACY_OPTIONAL = {"spicy", "geminiVoices"}
# No full command lines or environment data are returned. Only the exact
# Workbench-shaped listener on the local port and its owner's SID are inspected.
PS = r"""
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$ls=@(Get-NetTCPConnection -LocalPort 18791 -State Listen -ErrorAction Stop | Where-Object {$_.LocalAddress -eq '127.0.0.1'})
if($ls.Count -ne 1){throw 'Unexpected listener'}
$id=[int]$ls[0].OwningProcess
$p=Get-CimInstance Win32_Process -Filter "ProcessId=$id"
if(!$p -or $p.Name -notmatch '^python(w)?\.exe$'){throw 'Not Python'}
$owner=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
if($owner.ReturnValue -ne 0 -or $owner.Sid -ne $env:WB_OWNER){throw 'Not current user'}
$m=[regex]::Match($p.CommandLine,'^\s*(?:"[^"]+"|\S+)\s+(?:"([^"]+)"|(\S+))(?:\s+--no-browser)?\s*$')
if(!$m.Success){throw 'Unexpected process arguments'}
$arg=$m.Groups[1].Value
if(!$arg){$arg=$m.Groups[2].Value}
if([IO.Path]::GetFileName($arg) -notin @('workbench_server.py','workbench_background.pyw')){throw 'Not Workbench'}
$created=$p.CreationDate.ToUniversalTime().ToString('o')
$connections=@(Get-NetTCPConnection -OwningProcess $id -ErrorAction Stop | Where-Object {$_.State -eq 'Established'})
$children=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$id")
$active=($connections.Count -gt 0 -or $children.Count -gt 0)
if($env:WB_STOP -eq '1'){
  if($active -or [string]$id -ne $env:WB_PID -or $created -ne $env:WB_CREATED){throw 'Process changed or busy'}
  $proc=Get-Process -Id $id -ErrorAction Stop
  if($proc.StartTime.ToUniversalTime().ToString('o') -ne $created){
    # CIM and Process timestamps may differ in precision, so compare to 10ms.
    $ct=[DateTime]::Parse($created).ToUniversalTime()
    if([Math]::Abs(($proc.StartTime.ToUniversalTime()-$ct).TotalMilliseconds) -gt 10){throw 'Process changed'}
  }
  Stop-Process -InputObject $proc -ErrorAction Stop
}
[pscustomobject]@{pid=$id;created=$created;script=[IO.Path]::GetFileName($arg);active=$active} | ConvertTo-Json -Compress
"""

def fail(msg):
    raise c.ControlError(msg)

def check_package(root):
    root=Path(root)
    if any(not (root/f).is_file() for f in FILES):
        fail("Архив не полностью распакован. Используйте единый файл обновления.")
    expected=c.VERSION.encode()
    for f in ("workbench_server.py","workbench_control.py","workbench.html","workbench.js"):
        if expected not in (root/f).read_bytes(): fail("Файлы разных версий. Обновление не применено.")

def task_target(raw, owners):
    """Reuse only an existing task explicitly installed for this user's Workbench."""
    if raw is None:return None
    try:
        try: task=ET.fromstring(raw)
        except ET.ParseError:task=ET.fromstring(raw.decode("utf-16-le" if b"\x00" in raw[:128] else "oem").lstrip("\ufeff"))
        execnode=task.find(c.q("Actions")+"/"+c.q("Exec"))
        root=Path(execnode.findtext(c.q("WorkingDirectory"))).resolve()
        exe=Path(execnode.findtext(c.q("Command"))).resolve()
        if exe.name.lower()!="pythonw.exe" or not exe.is_file() or not c.verify_task(raw,owners,exe,root):raise ValueError()
        if not (root/"workbench_background.pyw").is_file():raise ValueError()
        return root,exe
    except (ValueError,TypeError,AttributeError,OSError,ET.ParseError,UnicodeError,LookupError):
        fail("Обнаружена чужая или неподтверждённая задача автозапуска. Она не изменена.")

def known_status(data):
    if data.get("service")==c.NAME:
        return (bool(re.fullmatch(r"[a-f0-9]{64}",str(data.get("installation",""))))
                and data.get("launchMode") in {"interactive","background"}
                and isinstance(data.get("busy"),bool)
                and isinstance(data.get("version"),str))
    # v32-v34 never reported service/version. Match their exact status schema;
    # Windows ownership + script name + local port are checked independently.
    keys=set(data)
    return (LEGACY_STATUS<=keys<=LEGACY_STATUS|LEGACY_OPTIONAL
            and data.get("ok") is True
            and all(isinstance(data.get(k),bool) for k in LEGACY_STATUS)
            and ("spicy" not in data or isinstance(data["spicy"],bool))
            and ("geminiVoices" not in data or isinstance(data["geminiVoices"],list)))

def inspect_listener(sid, stop=None):
    env=os.environ.copy()
    env.update(WB_OWNER=sid,WB_STOP="1" if stop else "0",
               WB_PID=str(stop["pid"]) if stop else "",WB_CREATED=stop["created"] if stop else "")
    ps=Path(os.environ.get("SystemRoot",r"C:\Windows"))/"System32"/"WindowsPowerShell"/"v1.0"/"powershell.exe"
    try:
        r=subprocess.run([str(ps),"-NoProfile","-NonInteractive","-Command",PS],
                         env=env,capture_output=True,timeout=25,
                         creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        if r.returncode:raise ValueError()
        data=json.loads(r.stdout.decode("utf-8-sig"))
        if not isinstance(data,dict) or not isinstance(data.get("pid"),int) or not isinstance(data.get("active"),bool):
            raise ValueError()
        return data
    except (OSError,ValueError,subprocess.SubprocessError):
        fail("Не удалось безопасно определить или остановить именно старый Fotoshoot. Другие процессы не тронуты.")

def stop_previous(sid, target, task=None):
    if not c.port_open():return
    state=c.status()
    if not known_status(state):fail("Порт 18791 занят неизвестной программой. Она не остановлена.")
    if state.get("busy"):fail("Идёт обработка видео. Дождитесь окончания и снова запустите обновление.")
    identity=inspect_listener(sid)
    if identity["active"]:
        fail("Старая обработка ещё занята. Дождитесь окончания и повторите обновление.")
    if state.get("launchMode")=="background" and task and state.get("installation")==c.path_id(task[0]):
        # A previously installed, verified scheduled task owns this listener.
        result=c.call_task("/end","/tn",c.NAME)
        if result.returncode and c.port_open():fail("Не удалось остановить прежнюю задачу Fotoshoot.")
    else:
        # Exact identity/creation time is checked again inside PowerShell before
        # stopping. A stale PID or any active connection/child aborts.
        fresh=c.status()
        if not known_status(fresh) or fresh!=state or fresh.get("busy"):
            fail("Состояние старого обработчика изменилось. Ничего не остановлено.")
        inspect_listener(sid,stop=identity)
    if not c.wait_for(lambda:not c.port_open(),seconds=12):fail("Старый Fotoshoot не освободил порт. Другие процессы не тронуты.")

def install_files(source,target):
    source,target=Path(source).resolve(),Path(target).resolve()
    check_package(source)
    if source==target:return
    target.mkdir(parents=True,exist_ok=True)
    # Copy only fixed application files. Never read or remove browser databases,
    # user projects, media, keys, or the log folder.
    with tempfile.TemporaryDirectory(prefix=".update_",dir=target) as stage:
        stage=Path(stage)
        for f in FILES:shutil.copyfile(source/f,stage/f)
        check_package(stage)
        for f in FILES:os.replace(stage/f,target/f)

def launch(source):
    if os.name!="nt" or sys.version_info<(3,10):
        fail("Для локального обработчика нужен Windows и Python 3.10+.")
    source=Path(source).resolve();check_package(source)
    sid,owners=c.user_identity()
    task=task_target(c.task_xml(),owners)
    target=task[0] if task else Path(os.environ["LOCALAPPDATA"])/"Fotoshoot"/"workbench_local"
    state=c.status()
    if c.port_open() and known_status(state) and state.get("version")==c.VERSION and state.get("installation")==c.path_id(target):
        webbrowser.open(URL,new=0);return
    # Stage/validate before stopping; the running release is never mixed with
    # new frontend files by our installer.
    stop_previous(sid,target,task)
    install_files(source,target)
    if task:
        r=c.call_task("/run","/tn",c.NAME)
        if r.returncode:fail("Не удалось запустить прежнюю задачу автозапуска Fotoshoot.")
    else:
        exe=c.pythonw()
        subprocess.Popen([str(exe),str(target/"workbench_background.pyw")],cwd=target,
                         stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                         creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0),close_fds=True)
    def ready():
        s=c.status()
        return s.get("service")==c.NAME and s.get("version")==c.VERSION and s.get("installation")==c.path_id(target)
    if not c.wait_for(ready,seconds=25):
        fail("Новый обработчик не подтвердил запуск. Проекты не удалялись. Проверьте журнал workbench.log.")
    webbrowser.open(URL,new=0)
    print("Fotoshoot",c.VERSION,"ready. Saved projects remain in your browser.")

if __name__=="__main__":
    if hasattr(sys.stdout,"reconfigure"):sys.stdout.reconfigure(encoding="utf-8",errors="replace")
    try:launch(Path(__file__).resolve().parent)
    except (c.ControlError,OSError,ValueError,subprocess.SubprocessError) as e:
        print("Ошибка:",str(e) if isinstance(e,c.ControlError) else type(e).__name__)
        sys.exit(1)
