#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Тесты API «Крыжополя»: поднимаем сервер на свободном порту с временной БД."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MSK = timezone(timedelta(hours=3))


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix='krizhopol-test-')
        cls.port = free_port()
        env = dict(os.environ)
        env['KRIZHOPOL_DATA'] = cls.tmp
        env['KRIZHOPOL_NOTIFY_DRYRUN'] = '1'
        env['KRIZHOPOL_ADMIN_PASSWORD'] = 'test-pass-12345'
        cls.proc = subprocess.Popen(
            [sys.executable, os.path.join(ROOT, 'server.py'), '--port', str(cls.port)],
            env=env, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        for _ in range(100):
            try:
                cls.get('/api/health')
                break
            except Exception:
                time.sleep(0.05)
        else:
            raise RuntimeError('server did not start')

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=5)
        except Exception:
            cls.proc.kill()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    # ---------- helpers ----------
    @classmethod
    def get(cls, path, headers=None):
        req = urllib.request.Request(cls.base() + path, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode() or '{}')

    @classmethod
    def post(cls, path, body, headers=None):
        data = json.dumps(body).encode()
        h = {'Content-Type': 'application/json'}
        h.update(headers or {})
        req = urllib.request.Request(cls.base() + path, data=data, headers=h, method='POST')
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode() or '{}')

    @classmethod
    def head(cls, path):
        """Статус GET-запроса без разбора JSON (для статики)."""
        req = urllib.request.Request(cls.base() + path, method='GET')
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.headers.get('Content-Type', '')
        except urllib.error.HTTPError as e:
            return e.code, e.headers.get('Content-Type', '')

    @classmethod
    def base(cls):
        return f'http://127.0.0.1:{cls.port}'

    # ---------- публичное ----------
    def test_site_payload(self):
        st, d = self.get('/api/site')
        self.assertEqual(st, 200)
        self.assertEqual(d['brand']['slug'], 'krizhopol')
        self.assertIn('state', d)
        self.assertGreaterEqual(len(d['menu']), 10)
        items = sum(len(s['items']) for s in d['menu'])
        self.assertGreaterEqual(items, 150, 'меню должно быть полным')
        self.assertTrue(d['zones'])
        self.assertTrue(d['faq'])

    def test_promos_and_events_have_artwork(self):
        """Акции и афиша несут фото, акцент и кнопку действия."""
        _, d = self.get('/api/site')
        self.assertTrue(d['promos'], 'акции есть')
        for p in d['promos']:
            self.assertTrue(p['img'].startswith('/img/'), p['id'])
            self.assertTrue(p['img'].endswith('.webp'), p['id'])
            self.assertIn(p['accent'], ('gold', 'red'), p['id'])
            self.assertTrue(p['cta'], p['id'])
            self.assertTrue(p['img_alt'], p['id'])
        self.assertTrue(d['events'], 'афиша есть')
        for e in d['events']:
            self.assertTrue(e['img'].startswith('/img/'), e['id'])
            self.assertIn(e['accent'], ('gold', 'red'), e['id'])
        for p in d['promos'] + d['events']:
            st, _ = self.head(p['img'])
            self.assertEqual(st, 200, 'файл на месте: ' + p['img'])

    def test_menu_has_bar_and_kitchen(self):
        _, d = self.get('/api/site')
        bars = [s for s in d['menu'] if s['bar']]
        kitchen = [s for s in d['menu'] if not s['bar']]
        self.assertTrue(bars, 'барная карта присутствует')
        self.assertTrue(kitchen)
        for sec in d['menu']:
            for it in sec['items']:
                self.assertGreater(it['price'], 0, f"цена у «{it['title']}»")
                self.assertTrue(it['title'])

    def test_availability_requires_valid_date(self):
        st, d = self.get('/api/availability?date=2020-01-01')
        self.assertEqual(st, 400)
        st, d = self.get('/api/availability?date=%D0%B3%D0%BC')
        self.assertEqual(st, 400)
        st, d = self.get('/api/availability')
        self.assertEqual(st, 400)

    def test_booking_flow_and_slot_lock(self):
        d = (datetime.now(MSK) + timedelta(days=3)).strftime('%Y-%m-%d')
        # «Союз» вмещает одну бронь на слот
        body = {'zone': 'souz', 'date': d, 'time': '20:00', 'guests': 25,
                'name': 'Тест', 'phone': '8 962 422-42-20'}
        st, r = self.post('/api/book', body)
        self.assertEqual(st, 200, r)
        self.assertTrue(r['id'])
        st, r2 = self.post('/api/book', body)
        self.assertEqual(st, 409, 'второй запрос на занятый слот должен отклоняться')
        _, av = self.get('/api/availability?date=' + d)
        self.assertEqual(av['slots']['souz']['20:00'], 0)

    def test_booking_validation(self):
        d = (datetime.now(MSK) + timedelta(days=2)).strftime('%Y-%m-%d')
        cases = [
            ({'zone': 'nope', 'date': d, 'time': '20:00', 'guests': 2, 'name': 'A', 'phone': '+79624224220'}, 400),
            ({'zone': 'hall', 'date': d, 'time': '20:00', 'guests': 2, 'name': '', 'phone': '+79624224220'}, 400),
            ({'zone': 'hall', 'date': d, 'time': '20:00', 'guests': 2, 'name': 'A', 'phone': '123'}, 400),
            ({'zone': 'hall', 'date': '2020-01-01', 'time': '20:00', 'guests': 2, 'name': 'A', 'phone': '+79624224220'}, 400),
            ({'zone': 'hall', 'date': d, 'time': '03:00', 'guests': 2, 'name': 'A', 'phone': '+79624224220'}, 400),
            ({'zone': 'souz', 'date': d, 'time': '21:00', 'guests': 5, 'name': 'A', 'phone': '+79624224220'}, 400),
        ]
        for i, (body, want) in enumerate(cases):
            # у каждого кейса свой IP: лимит частоты не мешает проверке валидации
            st, r = self.post('/api/book', body, headers={'X-Real-IP': f'10.9.0.{i + 1}'})
            self.assertEqual(st, want, f'{body} → {r}')

    def test_order_prices_from_server(self):
        _, site = self.get('/api/site')
        items = [it for s in site['menu'] for it in s['items']]
        a, b = items[0], items[1]
        st, r = self.post('/api/order', {
            'name': 'Гость', 'phone': '+7 962 422-42-20', 'note': 'к 21:00',
            'items': [{'id': a['id'], 'qty': 2}, {'id': b['id'], 'qty': 1}]})
        self.assertEqual(st, 200, r)
        self.assertEqual(r['total'], a['price'] * 2 + b['price'])
        # клиент не может подменить цену
        st, r2 = self.post('/api/order', {
            'name': 'Гость', 'phone': '+79624224220',
            'items': [{'id': a['id'], 'qty': 1, 'price': 1}]})
        self.assertEqual(r2['total'], a['price'])

    def test_order_rejects_empty_and_bad(self):
        st, _ = self.post('/api/order', {'name': 'X', 'phone': '+79624224220', 'items': []})
        self.assertEqual(st, 400)
        st, _ = self.post('/api/order', {'name': '', 'phone': '+79624224220',
                                         'items': [{'id': 1, 'qty': 1}]})
        self.assertEqual(st, 400)
        st, _ = self.post('/api/order', {'name': 'X', 'phone': 'x',
                                         'items': [{'id': 1, 'qty': 1}]})
        self.assertEqual(st, 400)

    def test_song_request(self):
        st, r = self.post('/api/song', {'title': 'Группа крови', 'name': 'Стёпа', 'phone': ''})
        self.assertEqual(st, 200, r)
        st, _ = self.post('/api/song', {'title': '', 'name': 'A'})
        self.assertEqual(st, 400)
        st, _ = self.post('/api/song', {'title': 'Песня', 'name': ''})
        self.assertEqual(st, 400)

    def test_review_moderation_and_honeypot(self):
        st, r = self.post('/api/review', {'name': 'Гость', 'rating': 5, 'text': 'Отличный вечер'})
        self.assertEqual(st, 200)
        self.assertTrue(r.get('moderated'))
        _, pub = self.get('/api/reviews')
        self.assertFalse([v for v in pub['reviews'] if v['text'] == 'Отличный вечер'],
                         'отзыв не публикуется до модерации')
        # honeypot: бот получает 200, но ничего не пишется
        st, _ = self.post('/api/review', {'name': 'Бот', 'rating': 5,
                                          'text': 'Спам спам спам', 'trap': 'x'})
        self.assertEqual(st, 200)

    def test_track(self):
        st, _ = self.post('/api/track/visit', {'src': 'nfc', 'page': '/'})
        self.assertEqual(st, 200)
        st, _ = self.post('/api/track/click', {'src': 'qr', 'element': 'booking'})
        self.assertEqual(st, 200)

    def test_static_and_spa_fallback(self):
        for path in ('/', '/app.js', '/app.css', '/manifest.webmanifest'):
            with urllib.request.urlopen(self.base() + path, timeout=5) as r:
                self.assertEqual(r.status, 200, path)
                self.assertTrue(len(r.read()) > 0)
        # неизвестный путь без расширения отдаёт SPA
        with urllib.request.urlopen(self.base() + '/book', timeout=5) as r:
            self.assertEqual(r.status, 200)
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(self.base() + '/nope.png', timeout=5)
        self.assertEqual(ctx.exception.code, 404)


class AdminTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix='krizhopol-admin-')
        cls.port = free_port()
        env = dict(os.environ)
        env['KRIZHOPOL_DATA'] = cls.tmp
        env['KRIZHOPOL_NOTIFY_DRYRUN'] = '1'
        env['KRIZHOPOL_ADMIN_PASSWORD'] = 'test-pass-12345'
        cls.proc = subprocess.Popen(
            [sys.executable, os.path.join(ROOT, 'server.py'), '--port', str(cls.port)],
            env=env, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        cls.token = None
        for _ in range(100):
            try:
                ApiTest.get.__func__(cls, '/api/health')
                break
            except Exception:
                time.sleep(0.05)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=5)
        except Exception:
            cls.proc.kill()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def base(self):
        return f'http://127.0.0.1:{self.port}'

    def get(self, path, headers=None):
        req = urllib.request.Request(self.base() + path, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode() or '{}')

    def post(self, path, body, headers=None):
        data = json.dumps(body).encode()
        h = {'Content-Type': 'application/json'}
        h.update(headers or {})
        req = urllib.request.Request(self.base() + path, data=data, headers=h, method='POST')
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode() or '{}')

    def login(self):
        st, r = self.post('/api/admin/login', {'password': 'test-pass-12345'})
        self.assertEqual(st, 200, r)
        self.assertTrue(r['token'])
        return r['token']

    def test_requires_token(self):
        for path in ('/api/admin/overview', '/api/admin/bookings', '/api/admin/orders',
                     '/api/admin/menu', '/api/admin/stats'):
            st, _ = self.get(path)
            self.assertEqual(st, 401, path)

    def test_wrong_password(self):
        st, _ = self.post('/api/admin/login', {'password': 'nope'})
        self.assertEqual(st, 401)

    def test_full_admin_cycle(self):
        tok = self.login()
        H = {'Authorization': 'Bearer ' + tok}
        d = (datetime.now(MSK) + timedelta(days=4)).strftime('%Y-%m-%d')
        # создаём бронь и заказ через публичный API
        st, bk = self.post('/api/book', {'zone': 'hall', 'date': d, 'time': '19:00', 'guests': 4,
                                         'name': 'Гость', 'phone': '+79624224220'})
        self.assertEqual(st, 200, bk)
        _, site = self.get('/api/site')
        item = site['menu'][0]['items'][0]
        st, od = self.post('/api/order', {'name': 'Гость', 'phone': '+79624224220',
                                          'items': [{'id': item['id'], 'qty': 1}]})
        self.assertEqual(st, 200)

        st, ov = self.get('/api/admin/overview', H)
        self.assertEqual(st, 200)
        self.assertEqual(ov['stats']['bookings_pending'], 1)
        self.assertEqual(ov['stats']['orders_new'], 1)

        st, _ = self.post('/api/admin/booking/status', {'id': bk['id'], 'status': 'confirmed'}, H)
        self.assertEqual(st, 200)
        st, _ = self.post('/api/admin/booking/status', {'id': bk['id'], 'status': 'wrong'}, H)
        self.assertEqual(st, 400)
        st, _ = self.post('/api/admin/order/status', {'id': od['id'], 'status': 'served'}, H)
        self.assertEqual(st, 200)

        st, bk2 = self.get('/api/admin/bookings', H)
        row = [b for b in bk2['bookings'] if b['id'] == bk['id']][0]
        self.assertEqual(row['status'], 'confirmed')

        # правка цены и стоп-лист
        st, _ = self.post('/api/admin/menu/item', {'id': item['id'], 'price': 999, 'stop': 1}, H)
        self.assertEqual(st, 200)
        _, site2 = self.get('/api/site')
        new = [i for s in site2['menu'] for i in s['items'] if i['id'] == item['id']][0]
        self.assertEqual(new['price'], 999)
        self.assertTrue(new['stop'])
        # стоп-позиция не попадает в заказ
        st, r = self.post('/api/order', {'name': 'Гость', 'phone': '+79624224220',
                                         'items': [{'id': item['id'], 'qty': 1}]})
        self.assertEqual(st, 400)

        st, stats = self.get('/api/admin/stats?days=7', H)
        self.assertEqual(st, 200)
        self.assertIn('series', stats)

        # модерация отзыва
        self.post('/api/review', {'name': 'Гость', 'rating': 4, 'text': 'Хорошо посидели'})
        st, rv = self.get('/api/admin/reviews', H)
        rid = rv['reviews'][0]['id']
        st, _ = self.post('/api/admin/review/status', {'id': rid, 'status': 'approved'}, H)
        self.assertEqual(st, 200)
        _, pub = self.get('/api/reviews')
        self.assertTrue([v for v in pub['reviews'] if v['id'] == rid])

        # смена пароля отзывает токен
        st, _ = self.post('/api/admin/password', {'password': 'new-pass-98765'}, H)
        self.assertEqual(st, 200)
        st, _ = self.get('/api/admin/overview', H)
        self.assertEqual(st, 401)
        st, r = self.post('/api/admin/login', {'password': 'new-pass-98765'})
        self.assertEqual(st, 200)


    def test_post_body_drained_before_4xx(self):
        """Ответ 4xx на POST не должен ломать keep-alive соединение.

        Тело отклонённого запроса обязано быть вычитано: иначе остаток JSON
        уезжает в следующий запрос по тому же сокету → «Bad request syntax».
        Проявляется на отказе ДО чтения тела (429 rate-limit).
        """
        import http.client
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        try:
            # Лимит брони общий на весь прогон, поэтому не считаем запросы,
            # а идём до первого 429 — тест не зависит от соседних тестов.
            status = None
            for _ in range(12):
                conn.request('POST', '/api/book',
                             json.dumps({'zone': 'hall', 'date': '2030-01-01', 'name': 'x'}),
                             {'Content-Type': 'application/json'})
                r = conn.getresponse()
                r.read()
                status = r.status
                if status == 429:
                    break
            self.assertEqual(status, 429, 'лимит должен сработать')
            conn.request('GET', '/api/health')
            r = conn.getresponse()
            body = r.read()
            self.assertEqual(r.status, 200, body[:200])
        finally:
            conn.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
