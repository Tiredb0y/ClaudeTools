"""Unauthenticated public-endpoint reachability only; no provider credentials/body logged."""
import json,os,pathlib,socket,ssl,subprocess,time,urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
HOST='api.xingchiapi.com'
def main():
    report={'host':HOST,'authenticated':False,'proxyVariableNames':[k for k in os.environ if k.lower() in ['http_proxy','https_proxy','all_proxy','no_proxy']]}
    start=time.monotonic()
    try:
        records=socket.getaddrinfo(HOST,443,type=socket.SOCK_STREAM)
        report['dns']={'success':True,'addressCount':len(records)}
        with socket.create_connection((HOST,443),timeout=12) as connection:
            report['tcp443']=True
            with ssl.create_default_context().wrap_socket(connection,server_hostname=HOST) as tls:report['tlsVersion']=tls.version()
    except Exception as error:report['connectionFailureType']=type(error).__name__
    report['connectionSeconds']=round(time.monotonic()-start,2)
    try:
        with urllib.request.urlopen('https://'+HOST,timeout=12) as response:report['unauthenticatedHttpStatus']=response.status
    except Exception as error:report['httpFailureType']=type(error).__name__
    code="fetch('https://api.xingchiapi.com',{signal:AbortSignal.timeout(12000)}).then(r=>{console.log(JSON.stringify({httpStatus:r.status}));r.body?.cancel()}).catch(e=>console.log(JSON.stringify({failureName:e.name,causeCode:e.cause?.code})))"
    try:
        child=subprocess.run(['node','-e',code],capture_output=True,text=True,timeout=18)
        report['node']=json.loads(child.stdout)
    except Exception as error:report['node']={'probeFailureType':type(error).__name__}
    target=ROOT/'.build/acceptance/closure/provider-network-probe.json'
    if target.exists():raise SystemExit('Refusing to overwrite earlier network evidence')
    target.write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2))
if __name__=='__main__':main()
