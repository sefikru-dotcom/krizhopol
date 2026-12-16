#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Приёмка фронта в headless Chrome через CDP.

Проверяет: ошибки консоли, переполнение по X, реальные размеры, сквозной
сценарий брони и предзаказа, установку PWA (installability errors).

Usage: python3 tools/qa_front.py http://127.0.0.1:8899 [--shots DIR]
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

CDP_PORT = int(os.environ.get('QA_CDP_PORT', 9333))
CHROME = '/opt/chrome-headless-shell/chrome-headless-shell'


class CDP:
    def __init__(self, port):
        from websockets.sync.client import connect
        self.ws_url = None
        for _ in range(60):
            try:
                data = json.loads(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list', timeout=2).read())
                pages = [t for t in data if t.get('type') == 'page']
                if pages:
                    self.ws_url = pages[0]['webSocketDebuggerUrl']
                    break
            except Exception:
                time.sleep(0.2)
        if not self.ws_url:
            raise RuntimeError('CDP не поднялся')
        self.ws = connect(self.ws_url, max_size=64 * 1024 * 1024)
        self.id = 0
        self.logs = []
        self.errors = []

    def cmd(self, method, **params):
        self.id += 1
        mid = self.id
        self.ws.send(json.dumps({'id': mid, 'method': method, 'params': params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get('id') == mid:
                if 'error' in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get('result', {})
            self._event(msg)

    def _event(self, msg):
        m = msg.get('method')
        if m == 'Runtime.consoleAPICalled':
            args = msg['params'].get('args') or []
            txt = ' '.join(str(a.get('value', a.get('description', ''))) for a in args)
            self.logs.append((msg['params'].get('type'), txt))
        elif m == 'Runtime.exceptionThrown':
            d = msg['params'].get('exceptionDetails', {})
            self.errors.append(d.get('text', '') + ' ' + str((d.get('exception') or {}).get('description', '')))
        elif m == 'Log.entryAdded':
            e = msg['params']['entry']
            if e.get('level') == 'error':
                self.errors.append(e.get('text', ''))

    def js(self, expr, awaitp=False):
        r = self.cmd('Runtime.evaluate', expression=expr, returnByValue=True, awaitPromise=awaitp)
        if r.get('exceptionDetails'):
            raise RuntimeError(str(r['exceptionDetails'])[:400])
        return r.get('result', {}).get('value')

    def goto(self, url):
        self.cmd('Page.navigate', url=url)
        time.sleep(1.6)

    def shot(self, path, full=False):
        params = {'format': 'png', 'captureBeyondViewport': full}
        r = self.cmd('Page.captureScreenshot', **params)
        import base64
        Path(path).write_bytes(base64.b64decode(r['data']))

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


def main():
    url = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
    shots = None
    if '--shots' in sys.argv:
        shots = Path(sys.argv[sys.argv.index('--shots') + 1])
        shots.mkdir(parents=True, exist_ok=True)

    userdir = '/tmp/qa-krizhopol-profile'
    subprocess.run(['rm', '-rf', userdir], check=False)
    proc = subprocess.Popen([
        CHROME, '--headless=new', f'--remote-debugging-port={CDP_PORT}',
        '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
        f'--user-data-dir={userdir}', '--window-size=393,851',
        '--force-device-scale-factor=2', 'about:blank'
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        c = CDP(CDP_PORT)
        c.cmd('Page.enable')
        c.cmd('Runtime.enable')
        c.cmd('Log.enable')
        c.cmd('Emulation.setDeviceMetricsOverride', width=393, height=851, deviceScaleFactor=2, mobile=True)
        c.cmd('Emulation.setTouchEmulationEnabled', enabled=True, maxTouchPoints=5)

        c.goto(url + '/?src=nfc')
        time.sleep(1.2)

        checks = []
        def ok(name, cond, extra=''):
            checks.append((name, bool(cond), extra))

        # --- главная ---
        t = c.js('document.querySelector(".hero-title")?.innerText || ""')
        ok('герой отрисован', 'КРЫЖОПОЛЬ' in (t or '').upper(), t[:60])
        ok('нет горизонтального скролла', c.js('document.documentElement.scrollWidth <= window.innerWidth + 1'),
           f"{c.js('document.documentElement.scrollWidth')} vs {c.js('window.innerWidth')}")
        ok('шапка есть', c.js('!!document.querySelector(".top")'))
        ok('нижняя навигация', c.js('document.querySelectorAll(".nav-btn").length') == 5)
        ok('статус открытия', c.js('!!document.querySelector(".status")'))
        if shots: c.shot(shots / '01-home.png', full=True)

        # --- меню ---
        c.js('document.querySelector(\'[data-nav="menu"]\').click()')
        time.sleep(0.9)
        n_rows = c.js('document.querySelectorAll(".row").length')
        ok('меню: строки', n_rows > 50, f'{n_rows}')
        c.js('(()=>{const q=document.getElementById("q"); q.value="шашлык"; q.dispatchEvent(new Event("input",{bubbles:true}))})()')
        time.sleep(0.4)
        n_found = c.js('document.querySelectorAll(".row").length')
        ok('меню: поиск нашёл шашлык', 0 < n_found < n_rows, f'{n_found}')
        if shots: c.shot(shots / '02-menu-search.png', full=True)
        c.js('(()=>{const q=document.getElementById("q"); q.value=""; q.dispatchEvent(new Event("input",{bubbles:true}))})()')
        time.sleep(0.3)
        # барные разделы теперь в общем списке чипов — открываем «Коктейли»
        c.js('document.querySelector(\'[data-cat="cocktails"]\').click()')
        time.sleep(0.4)
        bar_rows = c.js('document.querySelectorAll(".row").length')
        ok('меню: барный раздел', bar_rows > 5, f'{bar_rows}')
        if shots: c.shot(shots / '03-menu-bar.png', full=True)

        # добавление в корзину
        c.js('document.querySelector(".row-add").click()')
        time.sleep(0.4)
        ok('корзина: бейдж', c.js('!document.getElementById("cartBadge").classList.contains("hidden")'))
        ok('корзина: счётчик', c.js('+document.getElementById("cartBadge").textContent') >= 1)

        # --- корзина ---
        c.js('document.querySelector("[data-cart]").click()')
        time.sleep(0.6)
        ok('корзина: лист открылся', c.js('!!document.querySelector(".sheet-wrap")'))
        if shots: c.shot(shots / '04-cart.png')
        c.js('document.querySelector("#oName").value="Проверка";'
             'document.querySelector("#oPhone").value="+7 962 422-42-20";'
             'document.querySelector("#orderGo").click()')
        time.sleep(1.6)
        order_alert = c.js('document.querySelector(".sheet-body")?.innerText || ""')
        ok('заказ: принят', 'принят' in order_alert.lower(), order_alert[:90])
        ok('заказ: корзина очищена', c.js('document.getElementById("cartBadge").classList.contains("hidden")'))
        if shots: c.shot(shots / '05-order-ok.png')
        c.js('document.querySelector("[data-close]")?.click()')
        time.sleep(0.3)

        # --- бронь ---
        c.js('document.querySelector(\'[data-nav="book"]\').click()')
        time.sleep(1.0)
        ok('бронь: зоны', c.js('document.querySelectorAll(".zone").length') == 3)
        ok('бронь: даты', c.js('document.querySelectorAll(".date-btn").length') >= 14)
        ok('бронь: слоты', c.js('document.querySelectorAll(".slot").length') > 3)
        if shots: c.shot(shots / '06-book.png', full=True)
        # Клик по слоту и отправку разводим: в одном синхронном вызове JS
        # состояние формы не успевает примениться, и бронь уходит без времени.
        c.js('document.querySelector(\'.slot:not([disabled])\').click()')
        time.sleep(0.4)
        c.js('document.querySelector("#bName").value="Проверка";'
             'document.querySelector("#bPhone").value="+79624224220"')
        time.sleep(0.2)
        c.js('document.querySelector("#bookGo").click()')
        time.sleep(1.5)
        book_alert = c.js('document.querySelector("#bookAlert")?.innerText || ""')
        ok('бронь: принята', 'принята' in book_alert.lower(), book_alert[:90])
        if shots: c.shot(shots / '07-book-ok.png', full=True)

        # --- караоке ---
        c.js('document.querySelector(\'[data-nav="karaoke"]\').click()')
        time.sleep(0.7)
        ok('караоке: заголовок', 'СОЮЗ' in (c.js('document.body.innerText') or '').upper())
        ok('караоке: нет переполнения', c.js('document.documentElement.scrollWidth <= window.innerWidth + 1'),
           f"{c.js('document.documentElement.scrollWidth')}")
        if shots: c.shot(shots / '08-karaoke.png', full=True)

        # --- контакты ---
        c.js('document.querySelector(\'[data-nav="contacts"]\').click()')
        time.sleep(0.7)
        ok('контакты: телефон ссылкой', c.js('!!document.querySelector(\'a[href^="tel:"]\')'))
        ok('контакты: маршрут', c.js('!!document.querySelector(".map-btn")'))
        if shots: c.shot(shots / '09-contacts.png', full=True)

        # --- отзывы ---
        c.js('location.hash="#reviews"')
        time.sleep(1.0)
        ok('отзывы: форма', c.js('!!document.querySelector("#revGo")'))

        # --- PWA ---
        c.goto(url + '/')
        time.sleep(1.4)
        r = c.cmd('Page.getInstallabilityErrors')
        errs = r.get('installabilityErrors') or []
        ok('PWA: устанавливаемость', len(errs) == 0, json.dumps(errs)[:300])
        man = c.cmd('Page.getAppManifest')
        parsed = man.get('parsed') or {}
        raw = man.get('data') or ''
        ok('PWA: манифест', 'Крыжополь' in (parsed.get('name') or '') or 'Крыжополь' in raw,
           (parsed.get('name') or raw[:60]))

        # --- админка ---
        c.goto(url + '/admin.html')
        time.sleep(1.0)
        ok('админка: вход показан', c.js('!!document.querySelector("#loginForm")'))
        admin_pass = os.environ.get('KRIZHOPOL_ADMIN_PASSWORD', 'Demo_krizhopol_2026')
        c.js('document.querySelector("#pass").value=' + json.dumps(admin_pass) + ';'
             'document.querySelector("#loginForm").dispatchEvent(new Event("submit",{cancelable:true}))')
        time.sleep(1.6)
        ok('админка: панель открылась', c.js('!document.getElementById("panel").classList.contains("hidden")'))
        if shots: c.shot(shots / '10-admin.png', full=True)
        c.js('document.querySelector(\'[data-tab="bookings"]\').click()')
        time.sleep(1.0)
        ok('админка: брони видны', c.js('document.querySelectorAll(".item").length') > 0)
        c.js('document.querySelector(\'[data-tab="menu"]\').click()')
        time.sleep(1.0)
        ok('админка: меню', c.js('document.querySelectorAll(".menu-sec").length') > 5)
        if shots: c.shot(shots / '11-admin-menu.png', full=True)

        # ошибки
        real_errors = [e for e in c.errors if e and 'favicon' not in e.lower()]
        ok('консоль: без ошибок', len(real_errors) == 0, json.dumps(real_errors, ensure_ascii=False)[:400])

        c.close()

        print('=' * 62)
        fails = 0
        for name, good, extra in checks:
            print(('✅ ' if good else '❌ ') + name + (('  → ' + extra) if extra and not good else ''))
            if not good:
                fails += 1
        print('=' * 62)
        print(f'ИТОГО: {len(checks) - fails}/{len(checks)} пройдено')
        if c.logs:
            warn = [l for l in c.logs if l[0] in ('error', 'warning')]
            if warn:
                print('консоль:', json.dumps(warn[:6], ensure_ascii=False)[:600])
        sys.exit(1 if fails else 0)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


if __name__ == '__main__':
    main()
