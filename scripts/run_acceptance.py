"""Persistent command runner: retain logs and explicit results across tool timeouts."""
import json,pathlib,subprocess,sys,time
root=pathlib.Path(__file__).resolve().parents[1]
name=sys.argv[1]; command=sys.argv[2:]
out=root/'.build/acceptance'; out.mkdir(parents=True,exist_ok=True)
start=time.time()
with (out/f'{name}.log').open('w',encoding='utf-8') as log:
    try:
        result=subprocess.run(command,cwd=root,stdout=log,stderr=subprocess.STDOUT)
        record={'command':command,'exitCode':result.returncode,'seconds':round(time.time()-start,2)}
    except Exception as error: record={'command':command,'exitCode':-1,'error':type(error).__name__}
(out/f'{name}-result.json').write_text(json.dumps(record,indent=2))
