"""Generate a single-click Windows BAT from the tested release ZIP."""
from pathlib import Path
import base64, hashlib, sys, textwrap, zipfile
import workbench_launch as launch

def build(source, destination):
    source=Path(source);payload=source.read_bytes()
    with zipfile.ZipFile(source) as z:
        if sorted(z.namelist())!=sorted(launch.FILES) or z.testzip() is not None:
            raise ValueError("Unexpected update archive")
    digest=hashlib.sha256(payload).hexdigest()
    # Read the batch itself, verify the embedded payload and strictly allow the
    # package filenames. No URL lookup, no untrusted downloaded executable.
    code=("import sys,pathlib,base64,hashlib,io,zipfile,tempfile,subprocess;"
          "lines=pathlib.Path(sys.argv[1]).read_bytes().splitlines();"
          "blob=base64.b64decode(b''.join(lines[lines.index(b':WORKBENCH_PAYLOAD')+1:]),validate=True);"
          f"assert hashlib.sha256(blob).hexdigest()=='{digest}','Update checksum mismatch';"
          "z=zipfile.ZipFile(io.BytesIO(blob));"
          f"assert sorted(z.namelist())=={sorted(launch.FILES)!r},'Invalid package';"
          "tmp=tempfile.TemporaryDirectory(prefix='FotoshootUpdate_');"
          "z.extractall(tmp.name);"
          "sys.exit(subprocess.call([sys.executable,str(pathlib.Path(tmp.name)/'workbench_launch.py')],cwd=tmp.name))")
    # Python code uses only single quotes inside the CMD double-quoted argument.
    lines=["@echo off","setlocal","chcp 65001 >nul","where py >nul 2>nul",
           "if errorlevel 1 goto python",f'py -3 -c "{code}" "%~f0"',"goto done",
           ":python",f'python -c "{code}" "%~f0"',":done",
           "if errorlevel 1 (","  echo Update could not complete. Existing projects were not removed.",
           "  pause","  exit /b 1",")","exit /b 0",":WORKBENCH_PAYLOAD"]
    lines+=textwrap.wrap(base64.b64encode(payload).decode("ascii"),120)
    Path(destination).write_bytes(("\r\n".join(lines)+"\r\n").encode("ascii"))

if __name__=="__main__":
    build(sys.argv[1] if len(sys.argv)>1 else "workbench_local.zip",
          sys.argv[2] if len(sys.argv)>2 else "workbench_update.bat")
