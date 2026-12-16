#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Krizhopol NFC-витрина — API и статика (stdlib).

Один процесс: отдаёт статику из ./static и JSON-API под /api/*.
Запуск: python3 server.py --port 8803
"""
import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sqlite3
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

sys.path.insert(0, str(Path(__file__).resolve().parent))
import content as C  # noqa: E402

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / 'static'
DATA = Path(os.environ.get('KRIZHOPOL_DATA', str(ROOT / 'data')))
DB_PATH = DATA / 'site.db'
MSK = timezone(timedelta(hours=3))
START_TS = time.time()

_rate_lock = threading.Lock()
_rate = {}
# Диагностика: писать причину каждого отказа и строки доступа в stdout.
_DEBUG = bool(os.environ.get('KRIZHOPOL_DEBUG'))


# --------------------------------------------------------------------------
# БД
# --------------------------------------------------------------------------
def db():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA foreign_keys=ON')
    return conn


SCHEMA = """
CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section TEXT NOT NULL, section_name TEXT NOT NULL, section_note TEXT DEFAULT '',
  title TEXT NOT NULL, descr TEXT DEFAULT '', weight TEXT DEFAULT '',
  price INTEGER NOT NULL DEFAULT 0, price_note TEXT DEFAULT '',
  hit INTEGER DEFAULT 0, veg INTEGER DEFAULT 0, alc INTEGER DEFAULT 0,
  is_bar INTEGER DEFAULT 0, stop INTEGER DEFAULT 0, sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone TEXT, date TEXT, time TEXT, guests INTEGER,
  name TEXT, phone TEXT, comment TEXT DEFAULT '',
  status TEXT DEFAULT 'pending', src TEXT DEFAULT 'direct',
  created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, phone TEXT, note TEXT DEFAULT '',
  items TEXT, total INTEGER DEFAULT 0,
  status TEXT DEFAULT 'new', src TEXT DEFAULT 'direct',
  created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS songs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT, name TEXT, phone TEXT,
  status TEXT DEFAULT 'pending', created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, rating INTEGER, text TEXT,
  status TEXT DEFAULT 'pending', created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT, src TEXT, page TEXT, ts TEXT
);
CREATE TABLE IF NOT EXISTS clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, element TEXT, src TEXT, ts TEXT
);
CREATE TABLE IF NOT EXISTS visits_daily (
  src TEXT, day TEXT, count INTEGER DEFAULT 0, UNIQUE(src, day)
);
CREATE TABLE IF NOT EXISTS promos (
  id TEXT PRIMARY KEY, badge TEXT, title TEXT, text TEXT,
  price TEXT, price_note TEXT, details TEXT, sort INTEGER DEFAULT 0, active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, date TEXT, time TEXT, title TEXT, text TEXT,
  tags TEXT, cta TEXT, status TEXT DEFAULT 'open', sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS token (id INTEGER PRIMARY KEY, hash TEXT, created TEXT);
"""


def now_iso():
    return datetime.now(MSK).strftime('%Y-%m-%d %H:%M:%S')


def migrate(conn):
    """Досыпает новые колонки в существующую БД (идемпотентно)."""
    want = {
        'promos': [('img', "TEXT DEFAULT ''"), ('img_alt', "TEXT DEFAULT ''"),
                   ('accent', "TEXT DEFAULT 'gold'"), ('cta', "TEXT DEFAULT ''")],
        'events': [('img', "TEXT DEFAULT ''"), ('img_alt', "TEXT DEFAULT ''"),
                   ('accent', "TEXT DEFAULT 'gold'")],
    }
    for table, cols in want.items():
        have = {r['name'] for r in conn.execute('PRAGMA table_info(%s)' % table)}
        for name, decl in cols:
            if name not in have:
                conn.execute('ALTER TABLE %s ADD COLUMN %s %s' % (table, name, decl))
    conn.commit()


def init_db():
    DATA.mkdir(parents=True, exist_ok=True)
    conn = db()
    conn.executescript(SCHEMA)
    migrate(conn)
    # Меню: если пусто — сид из content.py
    n = conn.execute('SELECT COUNT(*) c FROM menu_items').fetchone()['c']
    if not n:
        sort = 0
        for sec in C.MENU:
            for it in sec['items']:
                sort += 1
                conn.execute(
                    'INSERT INTO menu_items (section,section_name,section_note,title,descr,weight,price,'
                    'price_note,hit,veg,alc,is_bar,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (sec['id'], sec['name'], sec.get('note', ''), it['t'], it.get('d', ''),
                     it.get('w', ''), it.get('p', 0), it.get('p_note', ''),
                     1 if it.get('hit') else 0, 1 if it.get('veg') else 0,
                     1 if it.get('alc') else 0, 1 if sec.get('bar') else 0, sort))
        conn.commit()
    n = conn.execute('SELECT COUNT(*) c FROM promos').fetchone()['c']
    if not n:
        for i, p in enumerate(C.PROMOS):
            conn.execute('INSERT INTO promos (id,badge,title,text,price,price_note,details,'
                         'img,img_alt,accent,cta,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                         (p['id'], p['badge'], p['title'], p['text'], p['price'],
                          p['price_note'], p['details'], p.get('img', ''),
                          p.get('img_alt', ''), p.get('accent', 'gold'),
                          p.get('cta', 'Забронировать'), i))
        conn.commit()
    n = conn.execute('SELECT COUNT(*) c FROM events').fetchone()['c']
    if not n:
        for i, e in enumerate(C.EVENTS):
            conn.execute('INSERT INTO events (id,date,time,title,text,tags,cta,status,'
                         'img,img_alt,accent,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                         (e['id'], e['date'], e['time'], e['title'], e['text'],
                          json.dumps(e['tags'], ensure_ascii=False), e['cta'], e['status'],
                          e.get('img', ''), e.get('img_alt', ''), e.get('accent', 'gold'), i))
        conn.commit()
    # Бэкфилл оформления для записей, созданных до появления колонок
    for p in C.PROMOS:
        conn.execute("UPDATE promos SET img=?, img_alt=?, accent=?, cta=? "
                     "WHERE id=? AND (img IS NULL OR img='')",
                     (p.get('img', ''), p.get('img_alt', ''), p.get('accent', 'gold'),
                      p.get('cta', 'Забронировать'), p['id']))
    for e in C.EVENTS:
        conn.execute("UPDATE events SET img=?, img_alt=?, accent=? "
                     "WHERE id=? AND (img IS NULL OR img='')",
                     (e.get('img', ''), e.get('img_alt', ''), e.get('accent', 'gold'), e['id']))
    # Одноразово: дата события без года читалась двусмысленно рядом с «2027»
    done = conn.execute("SELECT value FROM settings WHERE key='events_year_v1'").fetchone()
    if not done:
        months = ('январ', 'феврал', 'март', 'апрел', 'май', 'мая', 'июн', 'июл',
                  'август', 'сентябр', 'октябр', 'ноябр', 'декабр')
        for e in C.EVENTS:
            cur = conn.execute('SELECT date FROM events WHERE id=?', (e['id'],)).fetchone()
            d = (cur['date'] if cur else '') or ''
            low = d.lower()
            # год только к настоящим датам («18–30 декабря»), не к расписанию
            if low and any(m in low for m in months) and not low.rstrip()[-4:].isdigit():
                conn.execute('UPDATE events SET date=? WHERE id=?', (d + ' 2026', e['id']))
        conn.execute("INSERT INTO settings (key,value) VALUES ('events_year_v1','1')")
    conn.commit()
    conn.close()


def setting(key, default=None):
    conn = db()
    row = conn.execute('SELECT value FROM settings WHERE key=?', (key,)).fetchone()
    conn.close()
    return row['value'] if row else default


def set_setting(key, value):
    conn = db()
    conn.execute('INSERT INTO settings (key,value) VALUES (?,?) '
                 'ON CONFLICT(key) DO UPDATE SET value=excluded.value', (key, str(value)))
    conn.commit()
    conn.close()


# --------------------------------------------------------------------------
# График и слоты
# --------------------------------------------------------------------------
def schedule_state():
    """Возвращает статус открытия по МСК и ближайшее открытие."""
    now = datetime.now(MSK)
    wd = now.weekday()  # 0=пн
    minutes = now.hour * 60 + now.minute
    out = {}
    for key, sch in C.SCHEDULE.items():
        open_now = False
        closes_at = None
        # проверяем сегодня и вчера (закрытие после полуночи)
        for shift, day in ((0, wd), (-1, (wd - 1) % 7)):
            if day not in sch['days']:
                continue
            o, c = sch['days'][day]
            start = o * 60 + shift * 1440
            end = c * 60 + shift * 1440
            if start <= minutes < end:
                open_now = True
                closes_at = end
                break
        nxt = None
        for add in range(0, 8):
            day = (wd + add) % 7
            if day in sch['days']:
                o, _ = sch['days'][day]
                cand = (add * 1440 + o * 60) - minutes
                if cand > 0:
                    nxt = (day, o, cand)
                    break
        out[key] = {
            'name': sch['name'], 'label': sch['label'], 'open': open_now,
            'closes_in': (closes_at - minutes) if open_now and closes_at else None,
            'next_day': nxt[0] if nxt else None,
            'next_hour': nxt[1] if nxt else None,
            'next_in_min': nxt[2] if nxt else None,
        }
    return out


def zone_by_id(zid):
    for z in C.ZONES:
        if z['id'] == zid:
            return z
    return None


def availability(date_str):
    """Занятость слотов: считаем подтверждённые и ожидающие брони."""
    conn = db()
    rows = conn.execute(
        "SELECT zone,time,COUNT(*) c FROM bookings WHERE date=? "
        "AND status IN ('pending','confirmed') GROUP BY zone,time", (date_str,)).fetchall()
    conn.close()
    used = {(r['zone'], r['time']): r['c'] for r in rows}
    # лимит одновременных броней на слот: зал — 12 столов, Союз — 1, банкет — 2
    limits = {'hall': 12, 'souz': 1, 'banquet': 2}
    res = {}
    for zid, slots in C.BOOK_SLOTS.items():
        res[zid] = {s: max(0, limits.get(zid, 1) - used.get((zid, s), 0)) for s in slots}
    return res


# --------------------------------------------------------------------------
# Помощники ответов
# --------------------------------------------------------------------------
def norm_phone(p):
    d = re.sub(r'\D', '', p or '')
    if len(d) == 11 and d[0] in '78':
        return '+7' + d[1:]
    if len(d) == 10:
        return '+7' + d
    return None


def clean(s, limit=500):
    return re.sub(r'\s+', ' ', (s or '')).strip()[:limit]


def human_now():
    """Дата и время для людей: «16 декабря, 04:19» — без ISO в интерфейсе."""
    months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля',
              'августа', 'сентября', 'октября', 'ноября', 'декабря']
    n = datetime.now(MSK)
    return f'{n.day} {months[n.month - 1]}, {n:%H:%M}'


def valid_date(s):
    try:
        d = datetime.strptime(s, '%Y-%m-%d').date()
    except Exception:
        return False
    today = datetime.now(MSK).date()
    return today <= d <= today + timedelta(days=60)


def menu_payload():
    conn = db()
    rows = conn.execute('SELECT * FROM menu_items ORDER BY sort, id').fetchall()
    conn.close()
    sections, by_id = [], {}
    for r in rows:
        sid = r['section']
        if sid not in by_id:
            sec = {'id': sid, 'name': r['section_name'], 'note': r['section_note'],
                   'bar': bool(r['is_bar']), 'items': []}
            by_id[sid] = sec
            sections.append(sec)
        by_id[sid]['items'].append({
            'id': r['id'], 'title': r['title'], 'desc': r['descr'], 'weight': r['weight'],
            'price': r['price'], 'price_note': r['price_note'],
            'hit': bool(r['hit']), 'veg': bool(r['veg']), 'alc': bool(r['alc']),
            'bar': bool(r['is_bar']), 'stop': bool(r['stop']),
        })
    return sections


def site_payload():
    conn = db()
    promos = [dict(r) for r in conn.execute('SELECT * FROM promos WHERE active=1 ORDER BY sort')]
    events = []
    for r in conn.execute('SELECT * FROM events ORDER BY sort'):
        d = dict(r)
        try:
            d['tags'] = json.loads(d.get('tags') or '[]')
        except Exception:
            d['tags'] = []
        events.append(d)
    conn.close()
    return {
        'brand': C.BRAND,
        'schedule': C.SCHEDULE,
        'state': schedule_state(),
        'zones': C.ZONES,
        'slots': C.BOOK_SLOTS,
        'promos': promos,
        'events': events,
        'karaoke': C.KARAOKE,
        'faq': [{'q': q, 'a': a} for q, a in C.FAQ],
        'menu': menu_payload(),
        'server_time': human_now(),
        'demo': True,
    }


# --------------------------------------------------------------------------
# Уведомления (Telegram, необязательные)
# --------------------------------------------------------------------------
def notify_owner(text):
    cfg_path = DATA / 'notify.json'
    if os.environ.get('KRIZHOPOL_NOTIFY_DRYRUN'):
        return False
    if not cfg_path.exists():
        return False
    try:
        cfg = json.loads(cfg_path.read_text())
    except Exception:
        return False
    tg = cfg.get('telegram') or {}
    token, chat = tg.get('token'), tg.get('chat_id')
    if not (tg.get('enabled') and token and chat):
        return False
    try:
        import urllib.request
        data = json.dumps({'chat_id': chat, 'text': text, 'parse_mode': 'HTML'}).encode()
        req = urllib.request.Request(
            f'https://api.telegram.org/bot{token}/sendMessage', data=data,
            headers={'Content-Type': 'application/json'})
        urllib.request.urlopen(req, timeout=8).read()
        return True
    except Exception as e:
        print('notify error:', e, file=sys.stderr)
        return False


# --------------------------------------------------------------------------
# Обработчик
# --------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = 'Krizhopol/1.0'
    protocol_version = 'HTTP/1.1'

    # ---------- утилиты ----------
    def _send(self, code, body, ctype='application/json; charset=utf-8', extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False)
        if isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'strict-origin-when-cross-origin')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def _json(self, code, obj):
        self._send(code, obj)

    def _err(self, code, msg):
        # Ответ на POST без вычитанного тела рвёт keep-alive: остаток уезжает
        # в следующее соединение как «Bad request syntax». Одно место — все отказы.
        if self.command == 'POST' and not getattr(self, '_body_done', False):
            self._drain()
        # Причина отказа видна в журнале: без этого 400 неотличим от 400.
        if code >= 400 and _DEBUG:
            print(f'  ! {code} {self.path} → {msg}', flush=True)
        self._json(code, {'error': msg})

    def _body(self):
        self._body_done = True
        try:
            n = int(self.headers.get('Content-Length') or 0)
            if n <= 0 or n > 200_000:
                # Тело всё равно надо вычитать, иначе остаток уедет в следующее
                # keep-alive соединение и оно упадёт с «Bad request syntax».
                if 0 < n <= 200_000:
                    self.rfile.read(n)
                return {}
            return json.loads(self.rfile.read(n).decode('utf-8'))
        except Exception:
            return {}

    def _drain(self):
        """Вычитать тело POST перед ответом 4xx: без этого рвётся keep-alive."""
        try:
            n = int(self.headers.get('Content-Length') or 0)
            if 0 < n <= 200_000:
                self.rfile.read(n)
        except Exception:
            pass

    def _ip(self):
        return (self.headers.get('X-Real-IP') or
                self.headers.get('X-Forwarded-For', '').split(',')[0].strip() or
                self.client_address[0])

    def _rate_ok(self, key, limit, window):
        now = time.time()
        with _rate_lock:
            arr = [t for t in _rate.get(key, []) if now - t < window]
            if len(arr) >= limit:
                _rate[key] = arr
                return False
            arr.append(now)
            _rate[key] = arr
            return True

    def log_message(self, format, *args):  # тише в journald
        if os.environ.get('KRIZHOPOL_DEBUG'):
            super().log_message(format, *args)

    # ---------- маршрутизация ----------
    def do_GET(self):
        p = urlparse(self.path)
        path, qs = p.path, parse_qs(p.query)
        try:
            if path == '/api/site':
                return self._json(200, site_payload())
            if path == '/api/availability':
                d = (qs.get('date') or [''])[0]
                if not valid_date(d):
                    return self._err(400, 'date')
                return self._json(200, {'date': d, 'slots': availability(d)})
            if path == '/api/reviews':
                conn = db()
                rows = [dict(r) for r in conn.execute(
                    "SELECT id,name,rating,text,created FROM reviews WHERE status='approved' "
                    "ORDER BY id DESC LIMIT 30")]
                conn.close()
                return self._json(200, {'reviews': rows})
            if path == '/api/health':
                return self._json(200, {'ok': True, 'uptime': int(time.time() - START_TS)})
            if path.startswith('/api/admin/'):
                return self._admin_get(path[len('/api/admin'):], qs)
            # статика
            return self._static(path)
        except BrokenPipeError:
            pass
        except Exception as e:
            print('GET error', path, e, file=sys.stderr)
            try:
                self._err(500, 'server')
            except Exception:
                pass

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        # Флаг «тело прочитано» живёт в объекте соединения, а не запроса:
        # без сброса второй POST на том же сокете считался бы уже вычитанным.
        self._body_done = False
        try:
            if path == '/api/book':
                return self._book()
            if path == '/api/order':
                return self._order()
            if path == '/api/song':
                return self._song()
            if path == '/api/review':
                return self._review()
            if path == '/api/track/visit':
                return self._track('visit')
            if path == '/api/track/click':
                return self._track('click')
            if path == '/api/admin/login':
                return self._admin_login()
            if path.startswith('/api/admin/'):
                return self._admin_post(path[len('/api/admin'):])
            return self._err(404, 'not found')
        except BrokenPipeError:
            pass
        except Exception as e:
            print('POST error', path, e, file=sys.stderr)
            try:
                self._err(500, 'server')
            except Exception:
                pass

    # ---------- статика ----------
    def _static(self, path):
        if path in ('/', ''):
            path = '/index.html'
        if path.startswith('/admin') and not path.startswith('/admin.'):
            path = '/admin.html'
        rel = path.lstrip('/')
        if '..' in rel or rel.startswith('/'):
            return self._err(403, 'forbidden')
        f = STATIC / rel
        if f.is_dir():
            f = f / 'index.html'
        if not f.exists() or not f.is_file():
            # SPA-фолбэк только для не-файлов без расширения
            if '.' not in Path(rel).name:
                f = STATIC / 'index.html'
            else:
                return self._send(404, 'Not found', 'text/plain; charset=utf-8')
        ctype = {
            '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
            '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png',
            '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
            '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
            '.xml': 'application/xml; charset=utf-8',
        }.get(f.suffix.lower(), 'application/octet-stream')
        cache = 'no-cache'
        if f.suffix.lower() in ('.webp', '.jpg', '.png', '.svg', '.woff2'):
            cache = 'public, max-age=604800'
        elif f.name in ('sw.js', 'index.html'):
            cache = 'no-cache'
        data = f.read_bytes()
        self._send(200, data, ctype, {'Cache-Control': cache})

    # ---------- публичные POST ----------
    def _book(self):
        if not self._rate_ok('book:' + self._ip(), 6, 600):
            return self._err(429, 'Слишком много заявок. Позвоните: 65-03-55.')
        b = self._body()
        zone = clean(b.get('zone'), 20)
        date, tm = clean(b.get('date'), 10), clean(b.get('time'), 5)
        name, phone = clean(b.get('name'), 80), norm_phone(b.get('phone'))
        comment = clean(b.get('comment'), 400)
        try:
            guests = int(b.get('guests') or 0)
        except Exception:
            guests = 0
        z = zone_by_id(zone)
        if not z:
            return self._err(400, 'Выберите зону')
        if not name or len(name) < 2:
            return self._err(400, 'Укажите имя')
        if not phone:
            return self._err(400, 'Укажите телефон в формате +7…')
        if not valid_date(date):
            return self._err(400, 'Выберите дату в пределах двух месяцев')
        if tm not in C.BOOK_SLOTS.get(zone, []):
            return self._err(400, 'Выберите время')
        if not (z['min_guests'] <= guests <= z['max_guests']):
            return self._err(400, f"Для этой зоны — от {z['min_guests']} до {z['max_guests']} гостей")
        slots = availability(date).get(zone, {})
        if slots.get(tm, 0) <= 0:
            return self._err(409, 'Это время уже занято — выберите другое')
        src = clean(b.get('src') or 'direct', 10)
        if src not in ('nfc', 'qr', 'direct', 'other'):
            src = 'direct'
        conn = db()
        cur = conn.execute(
            'INSERT INTO bookings (zone,date,time,guests,name,phone,comment,src) '
            'VALUES (?,?,?,?,?,?,?,?)', (zone, date, tm, guests, name, phone, comment, src))
        conn.commit()
        bid = cur.lastrowid
        conn.close()
        notify_owner(f"<b>Бронь №{bid}</b> · {z['name']}\n{date} {tm} · {guests} гостей\n{name}, {phone}\n{comment}")
        return self._json(200, {'ok': True, 'id': bid, 'zone': z['name'], 'date': date, 'time': tm})

    def _order(self):
        if not self._rate_ok('order:' + self._ip(), 6, 600):
            return self._err(429, 'Слишком много заказов. Позвоните: 65-03-55.')
        b = self._body()
        name, phone = clean(b.get('name'), 80), norm_phone(b.get('phone'))
        note = clean(b.get('note'), 400)
        raw = b.get('items') or []
        if not name or len(name) < 2:
            return self._err(400, 'Укажите имя')
        if not phone:
            return self._err(400, 'Укажите телефон')
        if not isinstance(raw, list) or not raw:
            return self._err(400, 'Корзина пуста')
        conn = db()
        items, total = [], 0
        for it in raw[:60]:
            try:
                iid, qty = int(it.get('id')), int(it.get('qty') or 1)
            except Exception:
                continue
            if qty < 1 or qty > 50:
                continue
            row = conn.execute('SELECT id,title,price,stop FROM menu_items WHERE id=?', (iid,)).fetchone()
            if not row or row['stop']:
                continue
            items.append({'id': row['id'], 'title': row['title'], 'price': row['price'], 'qty': qty})
            total += row['price'] * qty
        if not items:
            conn.close()
            return self._err(400, 'Позиции недоступны')
        cur = conn.execute(
            'INSERT INTO orders (name,phone,note,items,total,src) VALUES (?,?,?,?,?,?)',
            (name, phone, note, json.dumps(items, ensure_ascii=False), total, 'nfc'))
        conn.commit()
        oid = cur.lastrowid
        conn.close()
        lines = '\n'.join(f"{i['qty']}× {i['title']} — {i['price'] * i['qty']} ₽" for i in items)
        notify_owner(f'<b>Предзаказ №{oid}</b> · {total} ₽\n{name}, {phone}\n{lines}\n{note}')
        return self._json(200, {'ok': True, 'id': oid, 'total': total, 'items': items})

    def _song(self):
        if not self._rate_ok('song:' + self._ip(), 8, 600):
            return self._err(429, 'Слишком много заявок')
        b = self._body()
        title = clean(b.get('title'), 120)
        name = clean(b.get('name'), 80)
        phone = norm_phone(b.get('phone'))
        if not title or len(title) < 2:
            return self._err(400, 'Напишите песню или исполнителя')
        if not name:
            return self._err(400, 'Как вас объявить?')
        conn = db()
        cur = conn.execute('INSERT INTO songs (title,name,phone) VALUES (?,?,?)',
                           (title, name, phone or ''))
        conn.commit()
        sid = cur.lastrowid
        conn.close()
        notify_owner(f'<b>Заявка на песню №{sid}</b>\n{title}\n{name}, {phone or "—"}')
        return self._json(200, {'ok': True, 'id': sid})

    def _review(self):
        b = self._body()
        if (b.get('trap') or '').strip():
            return self._json(200, {'ok': True})
        if not self._rate_ok('review:' + self._ip(), 3, 86400):
            return self._err(429, 'Отзыв уже отправлен сегодня')
        name = clean(b.get('name'), 60)
        text = clean(b.get('text'), 700)
        try:
            rating = max(1, min(5, int(b.get('rating') or 5)))
        except Exception:
            rating = 5
        if len(text) < 5:
            return self._err(400, 'Напишите пару слов')
        conn = db()
        conn.execute('INSERT INTO reviews (name,rating,text) VALUES (?,?,?)',
                     (name or 'Гость', rating, text))
        conn.commit()
        conn.close()
        return self._json(200, {'ok': True, 'moderated': True})

    def _track(self, kind):
        b = self._body()
        src = clean(b.get('src') or 'direct', 10)
        if src not in ('nfc', 'qr', 'direct', 'other'):
            src = 'direct'
        conn = db()
        if kind == 'visit':
            conn.execute('INSERT INTO visits (src,page,ts) VALUES (?,?,?)',
                         (src, clean(b.get('page') or '/', 80), now_iso()))
            day = datetime.now(MSK).strftime('%Y-%m-%d')
            conn.execute('INSERT INTO visits_daily (src,day,count) VALUES (?,?,1) '
                         'ON CONFLICT(src,day) DO UPDATE SET count=count+1', (src, day))
        else:
            conn.execute('INSERT INTO clicks (element,src,ts) VALUES (?,?,?)',
                         (clean(b.get('element'), 60), src, now_iso()))
        conn.commit()
        conn.close()
        return self._json(200, {'ok': True})

    # ---------- админ: авторизация ----------
    def _admin_hash(self):
        f = DATA / 'admin.json'
        if f.exists():
            try:
                return json.loads(f.read_text()).get('password_hash')
            except Exception:
                return None
        pwd = os.environ.get('KRIZHOPOL_ADMIN_PASSWORD') or 'Krizhopol2026!'
        h = hashlib.pbkdf2_hmac('sha256', pwd.encode(), b'krizhopol', 120_000).hex()
        DATA.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps({'password_hash': h}))
        os.chmod(f, 0o600)
        return h

    def _token_ok(self):
        auth = self.headers.get('Authorization') or ''
        if not auth.startswith('Bearer '):
            return False
        tok = auth[7:].strip()
        if not tok:
            return False
        conn = db()
        row = conn.execute('SELECT hash FROM token WHERE id=1').fetchone()
        conn.close()
        if not row:
            return False
        return hmac.compare_digest(row['hash'], hashlib.sha256(tok.encode()).hexdigest())

    def _admin_login(self):
        if not self._rate_ok('login:' + self._ip(), 8, 900):
            return self._err(429, 'Слишком много попыток')
        b = self._body()
        pwd = (b.get('password') or '').strip()
        want = self._admin_hash()
        got = hashlib.pbkdf2_hmac('sha256', pwd.encode(), b'krizhopol', 120_000).hex()
        if not want or not hmac.compare_digest(want, got):
            return self._err(401, 'Неверный пароль')
        tok = secrets.token_urlsafe(32)
        conn = db()
        conn.execute('DELETE FROM token')
        conn.execute('INSERT INTO token (id,hash,created) VALUES (1,?,?)',
                     (hashlib.sha256(tok.encode()).hexdigest(), now_iso()))
        conn.commit()
        conn.close()
        return self._json(200, {'ok': True, 'token': tok})

    def _admin_guard(self):
        if not self._token_ok():
            self._err(401, 'unauthorized')
            return False
        return True

    # ---------- админ GET ----------
    def _admin_get(self, rest, qs):
        if not self._admin_guard():
            return
        rest = rest.rstrip('/')
        conn = db()
        try:
            if rest == '/overview':
                day = datetime.now(MSK).strftime('%Y-%m-%d')
                stats = {}
                stats['bookings_today'] = conn.execute(
                    "SELECT COUNT(*) c FROM bookings WHERE date=?", (day,)).fetchone()['c']
                stats['bookings_pending'] = conn.execute(
                    "SELECT COUNT(*) c FROM bookings WHERE status='pending'").fetchone()['c']
                stats['orders_new'] = conn.execute(
                    "SELECT COUNT(*) c FROM orders WHERE status='new'").fetchone()['c']
                stats['orders_today'] = conn.execute(
                    "SELECT COUNT(*) c FROM orders WHERE substr(created,1,10)=?", (day,)).fetchone()['c']
                stats['songs_pending'] = conn.execute(
                    "SELECT COUNT(*) c FROM songs WHERE status='pending'").fetchone()['c']
                stats['reviews_pending'] = conn.execute(
                    "SELECT COUNT(*) c FROM reviews WHERE status='pending'").fetchone()['c']
                stats['visits_today'] = conn.execute(
                    'SELECT COALESCE(SUM(count),0) s FROM visits_daily WHERE day=?',
                    (day,)).fetchone()['s']
                return self._json(200, {'stats': stats})
            if rest == '/bookings':
                st = (qs.get('status') or [''])[0]
                sql = 'SELECT * FROM bookings'
                args = ()
                if st:
                    sql += ' WHERE status=?'
                    args = (st,)
                sql += ' ORDER BY date DESC, time DESC, id DESC LIMIT 300'
                return self._json(200, {'bookings': [dict(r) for r in conn.execute(sql, args)]})
            if rest == '/orders':
                return self._json(200, {'orders': [dict(r) for r in conn.execute(
                    'SELECT * FROM orders ORDER BY id DESC LIMIT 200')]})
            if rest == '/songs':
                return self._json(200, {'songs': [dict(r) for r in conn.execute(
                    'SELECT * FROM songs ORDER BY id DESC LIMIT 200')]})
            if rest == '/reviews':
                return self._json(200, {'reviews': [dict(r) for r in conn.execute(
                    'SELECT * FROM reviews ORDER BY id DESC LIMIT 200')]})
            if rest == '/menu':
                return self._json(200, {'menu': menu_payload()})
            if rest == '/promos':
                return self._json(200, {'promos': [dict(r) for r in conn.execute(
                    'SELECT * FROM promos ORDER BY sort')]})
            if rest == '/events':
                out = []
                for r in conn.execute('SELECT * FROM events ORDER BY sort'):
                    d = dict(r)
                    try:
                        d['tags'] = json.loads(d.get('tags') or '[]')
                    except Exception:
                        d['tags'] = []
                    out.append(d)
                return self._json(200, {'events': out})
            if rest == '/stats':
                days = max(1, min(90, int((qs.get('days') or ['30'])[0] or 30)))
                since = (datetime.now(MSK) - timedelta(days=days)).strftime('%Y-%m-%d')
                series = [dict(r) for r in conn.execute(
                    'SELECT day,src,count FROM visits_daily WHERE day>=? ORDER BY day', (since,))]
                clicks = [dict(r) for r in conn.execute(
                    'SELECT element,COUNT(*) c FROM clicks WHERE substr(ts,1,10)>=? '
                    'GROUP BY element ORDER BY c DESC LIMIT 20', (since,))]
                totals = {}
                for r in series:
                    totals[r['src']] = totals.get(r['src'], 0) + r['count']
                return self._json(200, {'series': series, 'clicks': clicks, 'totals': totals})
            if rest == '/notify':
                f = DATA / 'notify.json'
                cfg = {}
                if f.exists():
                    try:
                        cfg = json.loads(f.read_text())
                    except Exception:
                        cfg = {}
                tg = cfg.get('telegram') or {}
                return self._json(200, {'enabled': bool(tg.get('enabled')),
                                        'configured': bool(tg.get('token') and tg.get('chat_id')),
                                        'chat_id': tg.get('chat_id') or ''})
            return self._err(404, 'not found')
        finally:
            conn.close()

    # ---------- админ POST ----------
    def _admin_post(self, rest):
        if not self._admin_guard():
            return
        rest = rest.rstrip('/')
        b = self._body()
        conn = db()
        try:
            if rest == '/booking/status':
                bid, st = int(b.get('id') or 0), clean(b.get('status'), 12)
                if st not in ('pending', 'confirmed', 'done', 'cancelled', 'noshow'):
                    return self._err(400, 'status')
                conn.execute('UPDATE bookings SET status=? WHERE id=?', (st, bid))
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/order/status':
                oid, st = int(b.get('id') or 0), clean(b.get('status'), 12)
                if st not in ('new', 'accepted', 'cooking', 'served', 'cancelled'):
                    return self._err(400, 'status')
                conn.execute('UPDATE orders SET status=? WHERE id=?', (st, oid))
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/song/status':
                sid, st = int(b.get('id') or 0), clean(b.get('status'), 12)
                if st not in ('pending', 'approved', 'rejected', 'done'):
                    return self._err(400, 'status')
                conn.execute('UPDATE songs SET status=? WHERE id=?', (st, sid))
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/review/status':
                rid, st = int(b.get('id') or 0), clean(b.get('status'), 12)
                if st not in ('pending', 'approved', 'rejected'):
                    return self._err(400, 'status')
                conn.execute('UPDATE reviews SET status=? WHERE id=?', (st, rid))
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/menu/item':
                iid = int(b.get('id') or 0)
                fields, args = [], []
                for k, col in (('price', 'price'), ('stop', 'stop'), ('hit', 'hit'),
                               ('title', 'title'), ('descr', 'descr'), ('weight', 'weight')):
                    if k in b:
                        fields.append(f'{col}=?')
                        v = b[k]
                        if k in ('stop', 'hit'):
                            v = 1 if v else 0
                        if k == 'price':
                            v = int(v)
                        args.append(v)
                if not fields:
                    return self._err(400, 'no fields')
                args.append(iid)
                conn.execute(f"UPDATE menu_items SET {','.join(fields)} WHERE id=?", args)
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/menu/add':
                conn.execute(
                    'INSERT INTO menu_items (section,section_name,section_note,title,descr,weight,price,'
                    'hit,veg,alc,is_bar,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,'
                    '(SELECT COALESCE(MAX(sort),0)+1 FROM menu_items))',
                    (clean(b.get('section'), 40) or 'extra', clean(b.get('section_name'), 60) or 'Новинки',
                     '', clean(b.get('title'), 120), clean(b.get('descr'), 300),
                     clean(b.get('weight'), 30), int(b.get('price') or 0),
                     1 if b.get('hit') else 0, 1 if b.get('veg') else 0,
                     1 if b.get('alc') else 0, 1 if b.get('bar') else 0))
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/promo':
                pid = clean(b.get('id'), 40)
                if not pid:
                    return self._err(400, 'id')
                img = clean(b.get('img'), 200)
                if img and not img.startswith('/img/'):
                    return self._err(400, 'Фото должно быть из /img/')
                conn.execute('UPDATE promos SET badge=?,title=?,text=?,price=?,price_note=?,'
                             'details=?,img=?,img_alt=?,accent=?,cta=?,active=? WHERE id=?',
                             (clean(b.get('badge'), 40), clean(b.get('title'), 120),
                              clean(b.get('text'), 600), clean(b.get('price'), 40),
                              clean(b.get('price_note'), 80), clean(b.get('details'), 300),
                              img, clean(b.get('img_alt'), 160),
                              'red' if b.get('accent') == 'red' else 'gold',
                              clean(b.get('cta'), 40) or 'Забронировать',
                              1 if b.get('active', 1) else 0, pid))
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/event':
                eid = clean(b.get('id'), 40)
                if not eid:
                    return self._err(400, 'id')
                img = clean(b.get('img'), 200)
                if img and not img.startswith('/img/'):
                    return self._err(400, 'Фото должно быть из /img/')
                conn.execute('UPDATE events SET date=?,time=?,title=?,text=?,tags=?,cta=?,status=?,'
                             'img=?,img_alt=?,accent=? WHERE id=?',
                             (clean(b.get('date'), 60), clean(b.get('time'), 60),
                              clean(b.get('title'), 160), clean(b.get('text'), 800),
                              json.dumps(b.get('tags') or [], ensure_ascii=False),
                              clean(b.get('cta'), 60), clean(b.get('status'), 20) or 'open',
                              img, clean(b.get('img_alt'), 160),
                              'red' if b.get('accent') == 'red' else 'gold', eid))
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/notify':
                f = DATA / 'notify.json'
                cfg = {}
                if f.exists():
                    try:
                        cfg = json.loads(f.read_text())
                    except Exception:
                        cfg = {}
                tg = cfg.setdefault('telegram', {})
                tg['enabled'] = bool(b.get('enabled'))
                if b.get('token'):
                    tg['token'] = b['token'].strip()
                if 'chat_id' in b:
                    tg['chat_id'] = str(b['chat_id']).strip()
                f.write_text(json.dumps(cfg, ensure_ascii=False, indent=1))
                os.chmod(f, 0o600)
                return self._json(200, {'ok': True})
            if rest == '/password':
                pwd = (b.get('password') or '').strip()
                if len(pwd) < 8:
                    return self._err(400, 'Минимум 8 символов')
                h = hashlib.pbkdf2_hmac('sha256', pwd.encode(), b'krizhopol', 120_000).hex()
                f = DATA / 'admin.json'
                f.write_text(json.dumps({'password_hash': h}))
                os.chmod(f, 0o600)
                conn.execute('DELETE FROM token')
                conn.commit()
                return self._json(200, {'ok': True})
            if rest == '/logout':
                conn.execute('DELETE FROM token')
                conn.commit()
                return self._json(200, {'ok': True})
            return self._err(404, 'not found')
        finally:
            conn.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=int(os.environ.get('PORT', 8803)))
    ap.add_argument('--host', default='127.0.0.1')
    a = ap.parse_args()
    init_db()
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    print(f'krizhopol on {a.host}:{a.port}, data={DATA}', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
