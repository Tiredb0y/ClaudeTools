"""Inspect QSettings serialization using a uniquely named disposable registry key."""
import json,pathlib,sys,uuid,winreg
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'.build/acceptance/qt'))
from PySide6.QtCore import QSettings
name='LegacyAcceptance-'+uuid.uuid4().hex
key='Software\\CloudToolsAcceptance\\'+name
fixture={'fontSize':15,'enterSend':True,'autoCompaction':False,'autoRetry':True,'saveDrafts':True,'showLog':False,'pinnedSessions':['29e67821bedc391a811d7fd8','another-key'],'drafts':json.dumps({'29e67821bedc391a811d7fd8':'سلام fixture draft'},ensure_ascii=False)}
settings=QSettings('CloudToolsAcceptance',name)
try:
    for field,value in fixture.items():settings.setValue(field,value)
    settings.sync()
    result={}
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER,key) as handle:
        for field in fixture:
            value,kind=winreg.QueryValueEx(handle,field)
            result[field]={'kind':kind,'value':value.hex() if isinstance(value,bytes) else value}
    out=ROOT/'.build/acceptance/qt-registry-fixture.json';out.write_text(json.dumps(result,indent=2,ensure_ascii=False),encoding='utf-8');print(json.dumps(result,ensure_ascii=True))
finally:
    settings.clear();settings.sync();del settings
    winreg.DeleteKey(winreg.HKEY_CURRENT_USER,key)
    try:winreg.DeleteKey(winreg.HKEY_CURRENT_USER,'Software\\CloudToolsAcceptance')
    except OSError:pass
