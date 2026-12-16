import sys, time, subprocess
sys.path.insert(0, 'tools')
from qa_front import CDP

URL = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8898/'
p = subprocess.Popen(['/opt/chrome-headless-shell/chrome-headless-shell', '--headless=new',
                      '--remote-debugging-port=9379', '--no-sandbox', '--disable-gpu',
                      '--user-data-dir=/tmp/qa-star', '--window-size=393,851', 'about:blank'],
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    c = CDP(9379); c.cmd('Page.enable'); c.cmd('Runtime.enable')
    c.cmd('Emulation.setDeviceMetricsOverride', width=393, height=851, deviceScaleFactor=3, mobile=True)
    c.goto(URL); time.sleep(1.6)
    c.js('location.hash = "#reviews"'); time.sleep(1.4)
    print('размеры звёзд-тап-таргетов:', c.js('''JSON.stringify([...document.querySelectorAll("#starPick b")].map(b=>{
      const r=b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)];}))'''))
    print('переполнение ряда:', c.js('''(()=>{const p=document.querySelector("#starPick");
      return p.scrollWidth > p.clientWidth+1;})()'''))
    print('ширина ряда vs контейнер:', c.js('''(()=>{const p=document.querySelector("#starPick");
      return [Math.round(p.scrollWidth), Math.round(p.clientWidth)];})()'''))
    c.shot('/tmp/stars-off.png')
    c.js('document.querySelector(\'[data-star="3"]\').click()'); time.sleep(0.5)
    c.shot('/tmp/stars-on.png')
    print('после клика on:', c.js('document.querySelectorAll("#starPick b.on").length'))
finally:
    p.terminate()
