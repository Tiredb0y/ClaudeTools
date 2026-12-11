"""Small CDP client for actual Edge/WebView2 DOM assertions; task-local websocket dependency."""
from pathlib import Path
import sys,json,time,urllib.request
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'.build/pi-chats-ui-redesign/python-deps'))
import websocket
class Browser:
 def __init__(self,port):
  self.serial=0
  deadline=time.monotonic()+40
  while True:
   try:
    pages=json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json',timeout=2))
    page=next(p for p in pages if p['type']=='page')
    self.ws=websocket.create_connection(page['webSocketDebuggerUrl'],timeout=35,suppress_origin=True);break
   except (OSError,StopIteration):
    if time.monotonic()>deadline:raise
    time.sleep(.3)
 def call(self,method,params=None):
  self.serial+=1;ident=self.serial;self.ws.send(json.dumps({'id':ident,'method':method,'params':params or {}}))
  while True:
   value=json.loads(self.ws.recv())
   if value.get('id')==ident:
    if 'error' in value:raise RuntimeError(value['error'])
    return value.get('result',{})
 def js(self,expression):
  result=self.call('Runtime.evaluate',{'expression':expression,'returnByValue':True,'awaitPromise':True,'userGesture':True})
  if 'exceptionDetails' in result:raise RuntimeError(result['exceptionDetails'])
  return result.get('result',{}).get('value')
 def wait(self,expression,seconds=30):
  end=time.monotonic()+seconds
  while time.monotonic()<end:
   value=self.js(expression)
   if value:return value
   time.sleep(.15)
  raise TimeoutError(expression)
 def click(self,selector):
  selector=json.dumps(selector)
  rect=self.js(f'(()=>{{let e=document.querySelector({selector}); if(!e) throw Error("Missing control"); e.scrollIntoView({{block:"nearest"}}); let r=e.getBoundingClientRect(); return {{x:r.x+r.width/2,y:r.y+r.height/2}};}})()')
  for kind in ['mousePressed','mouseReleased']:self.call('Input.dispatchMouseEvent',{'type':kind,**rect,'button':'left','clickCount':1})
 def key(self,key,modifiers=0):
  codes={'Enter':13,'Escape':27,'Tab':9,'ArrowDown':40,'Home':36}
  for kind in ['keyDown','keyUp']:self.call('Input.dispatchKeyEvent',{'type':kind,'key':key,'code':key,'windowsVirtualKeyCode':codes.get(key,0),'modifiers':modifiers})
 def text(self,selector,value):
  self.click(selector);self.js(f'(()=>{{let e=document.querySelector({json.dumps(selector)}); let p=e.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p,"value").set.call(e,{json.dumps(value)});e.dispatchEvent(new Event("input",{{bubbles:true}}));}})()')
 def screenshot(self,path):
  import base64
  result=self.call('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False});Path(path).write_bytes(base64.b64decode(result['data']))
 def close(self):self.ws.close()
