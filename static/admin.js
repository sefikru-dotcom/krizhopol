/* Админка «Крыжополь» — vanilla JS */
(function () {
  'use strict';

  var TOKEN_KEY = 'krizhopol.admin.token';
  var A = { token: null, tab: 'overview', overview: null, bookings: [], orders: [], songs: [],
            reviews: [], menu: [], promos: [], stats: null, notify: null, filter: '' };

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) { return String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }
  function toast(m, bad) {
    var o = $('.toast'); if (o) o.remove();
    var el = document.createElement('div');
    el.className = 'toast' + (bad ? ' bad' : ''); el.textContent = m;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 2600);
  }

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + (A.token || '')
    }, opts.headers || {});
    return fetch('/api/admin' + path, opts).then(function (r) {
      if (r.status === 401) { logout(true); throw new Error('unauthorized'); }
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }
  function post(path, body) {
    return api(path, { method: 'POST', body: JSON.stringify(body || {}) });
  }

  // ---------- авторизация ----------
  function login(pwd) {
    return fetch('/api/admin/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pwd })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || 'Ошибка входа');
        return j;
      });
    });
  }
  function logout(silent) {
    A.token = null;
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    $('#panel').classList.add('hidden');
    $('#gate').classList.remove('hidden');
    if (!silent) toast('Вы вышли');
  }

  // ---------- отрисовка ----------
  var LABELS = {
    pending: 'ждёт', confirmed: 'подтв.', done: 'пришёл', cancelled: 'отмена', noshow: 'не пришёл',
    new: 'новый', accepted: 'принят', cooking: 'готовится', served: 'подан',
    approved: 'одобр.', rejected: 'отклонён'
  };
  function badge(st) {
    return '<span class="badge b-' + esc(st) + '">' + esc(LABELS[st] || st) + '</span>';
  }

  function renderOverview() {
    // API отдаёт сводку как {stats: {...}} — читаем вложенный объект,
    // иначе все плитки показывали прочерки при живых цифрах.
    var s = (A.overview || {}).stats || {};
    return '<div class="stat-grid">' +
      stat('Брони сегодня', s.bookings_today) +
      stat('Ждут', s.bookings_pending) +
      stat('Заказы новые', s.orders_new) +
      stat('Визитов сегодня', s.visits_today) +
      '</div>' +
      '<div class="quick">' +
        '<button class="btn btn-ghost btn-sm" data-tab-jump="bookings">Открыть брони</button>' +
        '<button class="btn btn-ghost btn-sm" data-tab-jump="orders">Открыть заказы</button>' +
        '<button class="btn btn-ghost btn-sm" data-tab-jump="stats">Статистика</button>' +
      '</div>' +
      '<h2 class="sec">Сейчас ждут действия</h2>' +
      (s.bookings_pending ? '<div class="item"><div class="item-t">' + s.bookings_pending + ' брони без ответа</div>' +
        '<div class="item-s">Подтвердите или отклоните во вкладке «Брони»</div></div>' : '') +
      (s.orders_new ? '<div class="item"><div class="item-t">' + s.orders_new + ' новых предзаказа</div>' +
        '<div class="item-s">Проверьте состав и время подачи</div></div>' : '') +
      (s.songs_pending ? '<div class="item"><div class="item-t">' + s.songs_pending + ' заявки на песни</div>' +
        '<div class="item-s">Ведущему или звукорежиссёру</div></div>' : '') +
      (s.reviews_pending ? '<div class="item"><div class="item-t">' + s.reviews_pending + ' отзыва на модерации</div>' +
        '<div class="item-s">Одобрите, чтобы показать на сайте</div></div>' : '') +
      (!s.bookings_pending && !s.orders_new && !s.songs_pending && !s.reviews_pending
        ? '<div class="empty">Всё обработано 👍</div>' : '');
  }
  function stat(k, v) {
    return '<div class="stat"><div class="stat-k">' + esc(k) + '</div>' +
      '<div class="stat-v mono">' + (v == null ? '—' : v) + '</div></div>';
  }

  function renderBookings() {
    var list = A.bookings.filter(function (b) { return !A.filter || b.status === A.filter; });
    var fl = [['', 'Все'], ['pending', 'Ждут'], ['confirmed', 'Подтверждены'],
              ['done', 'Пришли'], ['cancelled', 'Отменены'], ['noshow', 'Не пришли']];
    return '<div class="filters">' + fl.map(function (f) {
      return '<button class="f-btn' + (A.filter === f[0] ? ' on' : '') + '" data-filter="' + f[0] + '">' +
        f[1] + '</button>';
    }).join('') + '</div>' +
      (list.length ? list.map(function (b) {
        return '<div class="item"><div class="item-h"><div style="min-width:0">' +
          '<div class="item-t">' + esc(b.name) + ' · ' + b.guests + ' гостей</div>' +
          '<div class="item-s">' + esc(zoneName(b.zone)) + ' · ' + esc(b.date) + ' в ' + esc(b.time) +
          ' · ' + esc(b.created) + '</div></div>' + badge(b.status) + '</div>' +
          '<div class="item-b"><a href="tel:' + esc(b.phone) + '" style="color:var(--gold)">' + esc(b.phone) + '</a>' +
          (b.comment ? '<br>' + esc(b.comment) : '') + '</div>' +
          '<div class="item-actions">' +
            act(b.id, 'confirmed', 'Подтвердить', 'btn-ok') +
            act(b.id, 'done', 'Пришли', '') +
            act(b.id, 'noshow', 'Не пришли', 'btn-warn') +
            act(b.id, 'cancelled', 'Отмена', 'btn-err') +
            act(b.id, 'pending', 'Вернуть', 'btn-ghost') +
          '</div></div>';
      }).join('') : '<div class="empty">Нет броней</div>');
  }
  function act(id, st, label, cls) {
    return '<button class="btn btn-sm ' + (cls || 'btn-ghost') + '" data-bstatus="' + id + '" data-to="' + st + '">' +
      esc(label) + '</button>';
  }
  function zoneName(z) {
    return ({ hall: 'Основной зал', souz: 'Караоке «Союз»', banquet: 'Банкет' })[z] || z;
  }

  function renderOrders() {
    return A.orders.length ? A.orders.map(function (o) {
      var items = [];
      try { items = JSON.parse(o.items); } catch (e) {}
      return '<div class="item"><div class="item-h"><div style="min-width:0">' +
        '<div class="item-t">Заказ №' + o.id + ' · ' + money(o.total) + ' ₽</div>' +
        '<div class="item-s">' + esc(o.name) + ' · ' + esc(o.created) + '</div></div>' + badge(o.status) + '</div>' +
        '<div class="item-b"><a href="tel:' + esc(o.phone) + '" style="color:var(--gold)">' + esc(o.phone) + '</a>' +
        (items.length ? '<br>' + items.map(function (i) {
          return esc(i.qty) + '× ' + esc(i.title) + ' — ' + money(i.price * i.qty) + ' ₽';
        }).join('<br>') : '') +
        (o.note ? '<br><i style="color:var(--muted)">' + esc(o.note) + '</i>' : '') + '</div>' +
        '<div class="item-actions">' +
          '<button class="btn btn-sm btn-ok" data-ostatus="' + o.id + '" data-to="accepted">Принять</button>' +
          '<button class="btn btn-sm btn-ghost" data-ostatus="' + o.id + '" data-to="cooking">Готовится</button>' +
          '<button class="btn btn-sm btn-ghost" data-ostatus="' + o.id + '" data-to="served">Подан</button>' +
          '<button class="btn btn-sm btn-err" data-ostatus="' + o.id + '" data-to="cancelled">Отмена</button>' +
        '</div></div>';
    }).join('') : '<div class="empty">Предзаказов нет</div>';
  }

  function renderSongs() {
    return A.songs.length ? A.songs.map(function (s) {
      return '<div class="item"><div class="item-h"><div style="min-width:0">' +
        '<div class="item-t">' + esc(s.title) + '</div>' +
        '<div class="item-s">' + esc(s.name) + (s.phone ? ' · ' + esc(s.phone) : '') + ' · ' + esc(s.created) + '</div>' +
        '</div>' + badge(s.status) + '</div>' +
        '<div class="item-actions">' +
          '<button class="btn btn-sm btn-ok" data-sstatus="' + s.id + '" data-to="approved">В очередь</button>' +
          '<button class="btn btn-sm btn-ghost" data-sstatus="' + s.id + '" data-to="done">Спето</button>' +
          '<button class="btn btn-sm btn-err" data-sstatus="' + s.id + '" data-to="rejected">Отклонить</button>' +
        '</div></div>';
    }).join('') : '<div class="empty">Заявок на песни нет</div>';
  }

  function renderReviews() {
    return A.reviews.length ? A.reviews.map(function (v) {
      return '<div class="item"><div class="item-h"><div style="min-width:0">' +
        '<div class="item-t">' + esc(v.name) + ' <span style="color:var(--gold);font-size:12px">' +
        '★★★★★'.slice(0, v.rating) + '</span></div>' +
        '<div class="item-s">' + esc(v.created) + '</div></div>' + badge(v.status) + '</div>' +
        '<div class="item-b">' + esc(v.text) + '</div>' +
        '<div class="item-actions">' +
          '<button class="btn btn-sm btn-ok" data-rstatus="' + v.id + '" data-to="approved">Опубликовать</button>' +
          '<button class="btn btn-sm btn-err" data-rstatus="' + v.id + '" data-to="rejected">Отклонить</button>' +
        '</div></div>';
    }).join('') : '<div class="empty">Отзывов нет</div>';
  }

  function renderMenu() {
    var html = '<div class="add-box"><h2 class="sec" style="margin-top:0">Добавить позицию</h2>' +
      '<div class="add-grid">' +
        '<input class="inp" id="newTitle" placeholder="Название">' +
        '<input class="inp" id="newPrice" placeholder="Цена, ₽" inputmode="numeric">' +
      '</div>' +
      '<input class="inp" id="newDesc" placeholder="Описание (необязательно)" style="margin-bottom:8px">' +
      '<div class="add-grid" style="grid-template-columns:1fr 1fr 1fr">' +
        '<input class="inp" id="newWeight" placeholder="Выход, г/мл">' +
        // Первый пункт — подсказка, а не категория: иначе позиция молча
        // уезжала в «Закуски к пиву», если оператор не тронул селект.
        '<select class="inp" id="newSection"><option value="">— раздел —</option>' +
          A.menu.map(function (s) {
            return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>';
          }).join('') + '</select>' +
        '<select class="inp" id="newBar"><option value="0">Кухня</option><option value="1">Бар</option></select>' +
      '</div>' +
      '<button class="btn btn-sm" id="newAdd" style="margin-top:9px">Добавить</button></div>' +
      A.menu.map(function (sec) {
        var stops = sec.items.filter(function (it) { return it.stop; }).length;
        return '<details class="menu-sec"><summary>' + esc(sec.name) +
          '<span>' + sec.items.length + ' позиций' +
          (stops ? ' · <b style="color:var(--warn)">в стопе ' + stops + '</b>' : '') + '</span></summary>' +
          sec.items.map(function (it) {
            return '<div class="mrow"><div class="mrow-t">' + esc(it.title) +
              (it.weight ? '<small>' + esc(it.weight) + '</small>' : '') + '</div>' +
              '<input class="inp" data-price="' + it.id + '" type="number" inputmode="numeric" value="' + it.price + '">' +
              '<button class="stop-btn' + (it.stop ? ' on' : '') + '" data-stop="' + it.id + '" data-stop-v="' +
              (it.stop ? '0' : '1') + '">' + (it.stop ? 'стоп' : 'ок') + '</button></div>';
          }).join('') + '</details>';
      }).join('');
    return html;
  }

  var ART = ['', '/img/beer.webp', '/img/grill.webp', '/img/fire.webp', '/img/disco.webp',
    '/img/mussels.webp', '/img/cocktails.webp', '/img/drink.webp', '/img/bar-shelf.webp',
    '/img/hall-people.webp', '/img/hall-lamps.webp', '/img/hero-garland.webp'];

  function renderContent() {
    return '<h2 class="sec">Акции</h2>' + A.promos.map(function (p) {
      return '<div class="item"><div class="item-h"><div class="item-t">' + esc(p.title) + '</div>' +
        '<span class="badge ' + (p.active ? 'b-confirmed' : 'b-cancelled') + '">' +
        (p.active ? 'показана' : 'скрыта') + '</span></div>' +
        '<div class="item-b">' +
        '<input class="inp" data-ptitle="' + esc(p.id) + '" value="' + esc(p.title) + '" ' +
        'style="margin-bottom:6px">' +
        '<textarea class="inp" data-ptext="' + esc(p.id) + '">' + esc(p.text) + '</textarea>' +
        '<div class="add-grid" style="margin-top:6px">' +
        '<input class="inp" data-pbadge="' + esc(p.id) + '" value="' + esc(p.badge) + '" placeholder="бейдж">' +
        '<input class="inp" data-pprice="' + esc(p.id) + '" value="' + esc(p.price) + '" placeholder="цена"></div>' +
        '<div class="add-grid" style="margin-top:6px">' +
        '<select class="inp" data-pimg="' + esc(p.id) + '">' +
          ART.map(function (a) {
            return '<option value="' + esc(a) + '"' + (a === (p.img || '') ? ' selected' : '') + '>' +
              (a ? a.replace('/img/', 'фото: ') : '— без фото —') + '</option>';
          }).join('') + '</select>' +
        '<select class="inp" data-paccent="' + esc(p.id) + '">' +
          '<option value="gold"' + (p.accent !== 'red' ? ' selected' : '') + '>золотой</option>' +
          '<option value="red"' + (p.accent === 'red' ? ' selected' : '') + '>красный</option>' +
        '</select></div>' +
        '<input class="inp" data-pcta="' + esc(p.id) + '" value="' + esc(p.cta || '') +
        '" placeholder="текст кнопки" style="margin-top:6px">' +
        '<input class="inp" data-pdetails="' + esc(p.id) + '" value="' + esc(p.details) +
        '" placeholder="условия" style="margin-top:6px">' +
        '</div><div class="item-actions">' +
        '<button class="btn btn-sm btn-ok" data-psave="' + esc(p.id) + '">Сохранить</button>' +
        '<button class="btn btn-sm btn-ghost" data-ptoggle="' + esc(p.id) + '" data-active="' +
        (p.active ? 0 : 1) + '">' +
        (p.active ? 'Скрыть' : 'Показать') + '</button></div></div>';
    }).join('');
  }

  function renderStats() {
    var s = A.stats || { series: [], clicks: [], totals: {} };
    var byDay = {};
    s.series.forEach(function (r) { byDay[r.day] = (byDay[r.day] || 0) + r.count; });
    var days = Object.keys(byDay).sort();
    var max = Math.max.apply(null, days.map(function (d) { return byDay[d]; }).concat([1]));
    var total = Object.keys(s.totals).reduce(function (a, k) { return a + s.totals[k]; }, 0);
    return '<div class="stat-grid">' +
      stat('Визитов всего', total) +
      stat('NFC', s.totals.nfc || 0) +
      stat('QR', s.totals.qr || 0) +
      stat('Прямые', s.totals.direct || 0) + '</div>' +
      '<h2 class="sec">Визиты по дням</h2>' +
      (days.length ? '<div class="bars">' + days.map(function (d) {
        var h = Math.max(4, Math.round(byDay[d] / max * 100));
        return '<div class="bar" style="height:' + h + '%" title="' + esc(d) + ': ' + byDay[d] + '"></div>';
      }).join('') + '</div>' +
        '<div class="legend"><span>' + esc(days[0]) + '</span><span style="margin-left:auto">' + esc(days[days.length - 1]) + '</span></div>'
        : '<div class="empty">Пока нет визитов</div>') +
      '<h2 class="sec">Частые действия</h2>' +
      (s.clicks.length ? s.clicks.map(function (c) {
        return '<div class="kv"><span>' + esc(c.element) + '</span><b>' + c.c + '</b></div>';
      }).join('') : '<div class="empty">Нет данных</div>');
  }

  function renderSettings() {
    var n = A.notify || { enabled: false, configured: false, chat_id: '' };
    return '<h2 class="sec">Уведомления в Telegram</h2>' +
      '<div class="item"><div class="item-s" style="margin-bottom:8px">' +
      (n.configured ? 'Бот настроен' : 'Бот не настроен') + ' · ' +
      (n.enabled ? 'уведомления включены' : 'выключены') + '</div>' +
      '<input class="inp" id="tgToken" placeholder="Токен бота (не меняется, если пусто)" style="margin-bottom:7px">' +
      '<input class="inp" id="tgChat" placeholder="chat_id" value="' + esc(n.chat_id) + '" style="margin-bottom:7px">' +
      '<button class="btn btn-sm btn-ok" id="tgSave">Сохранить и включить</button> ' +
      '<button class="btn btn-sm btn-ghost" id="tgOff">Выключить</button></div>' +
      '<h2 class="sec">Пароль админки</h2>' +
      '<div class="item"><input class="inp" id="newPass" type="password" placeholder="Новый пароль (от 8 символов)" style="margin-bottom:7px">' +
      '<button class="btn btn-sm" id="passSave">Сменить пароль</button>' +
      '<div class="item-s" style="margin-top:7px">После смены все сессии выходят.</div></div>' +
      '<h2 class="sec">Служебное</h2>' +
      '<div class="item"><div class="kv"><span>Версия</span><b>1.0</b></div>' +
      '<div class="kv"><span>Демо-режим</span><b>да</b></div></div>';
  }

  var RENDER = {
    overview: renderOverview, bookings: renderBookings, orders: renderOrders, songs: renderSongs,
    reviews: renderReviews, menu: renderMenu, content: renderContent, stats: renderStats,
    settings: renderSettings
  };

  function paint() {
    var main = $('#apMain');
    main.innerHTML = (RENDER[A.tab] || renderOverview)();
    $$('#tabs .tab').forEach(function (t) {
      var on = t.getAttribute('data-tab') === A.tab;
      t.classList.toggle('on', on);
      // Активную вкладку подкручиваем в видимую область: вкладок больше,
      // чем влезает в 393px, и «Меню» иначе оставалось за правым краем.
      if (on) t.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    });
    var counts = {
      cBookings: A.overview ? A.overview.stats.bookings_pending : '',
      cOrders: A.overview ? A.overview.stats.orders_new : '',
      cSongs: A.overview ? A.overview.stats.songs_pending : '',
      cReviews: A.overview ? A.overview.stats.reviews_pending : ''
    };
    Object.keys(counts).forEach(function (id) {
      var el = $('#' + id);
      if (el) el.textContent = counts[id] > 0 ? counts[id] : '';
    });
  }

  function load(tab) {
    if (tab) A.tab = tab;
    var p;
    if (A.tab === 'overview') p = api('/overview').then(function (r) { A.overview = r; });
    else if (A.tab === 'bookings') p = api('/bookings').then(function (r) { A.bookings = r.bookings; });
    else if (A.tab === 'orders') p = api('/orders').then(function (r) { A.orders = r.orders; });
    else if (A.tab === 'songs') p = api('/songs').then(function (r) { A.songs = r.songs; });
    else if (A.tab === 'reviews') p = api('/reviews').then(function (r) { A.reviews = r.reviews; });
    else if (A.tab === 'menu') p = api('/menu').then(function (r) { A.menu = r.menu; });
    else if (A.tab === 'content') p = api('/promos').then(function (r) { A.promos = r.promos; });
    else if (A.tab === 'stats') p = api('/stats?days=30').then(function (r) { A.stats = r; });
    else if (A.tab === 'settings') p = api('/notify').then(function (r) { A.notify = r; });
    else p = Promise.resolve();
    return p.then(function () {
      // счётчики для вкладок всегда из overview
      return api('/overview').then(function (r) { A.overview = r; }).catch(function () {});
    }).then(paint).catch(function (e) {
      if (e.message !== 'unauthorized') toast(e.message, true);
    });
  }

  // ---------- события ----------
  function bind() {
    $('#loginForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var pwd = $('#pass').value;
      $('#gateErr').textContent = '';
      login(pwd).then(function (r) {
        A.token = r.token;
        try { localStorage.setItem(TOKEN_KEY, r.token); } catch (e2) {}
        start();
      }).catch(function (err) { $('#gateErr').textContent = err.message; });
    });

    $('#logout').addEventListener('click', function () {
      post('/logout').catch(function () {}).then(function () { logout(); });
    });
    $('#refresh').addEventListener('click', function () { load(); toast('Обновлено'); });

    document.addEventListener('click', function (e) {
      var t = e.target;
      var tabBtn = t.closest('[data-tab]');
      if (tabBtn) { load(tabBtn.getAttribute('data-tab')); return; }
      var jump = t.closest('[data-tab-jump]');
      if (jump) { load(jump.getAttribute('data-tab-jump')); return; }
      var f = t.closest('[data-filter]');
      if (f) { A.filter = f.getAttribute('data-filter'); paint(); return; }

      var bs = t.closest('[data-bstatus]');
      if (bs) {
        post('/booking/status', { id: +bs.getAttribute('data-bstatus'), status: bs.getAttribute('data-to') })
          .then(function () { toast('Готово'); load(); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      var os = t.closest('[data-ostatus]');
      if (os) {
        post('/order/status', { id: +os.getAttribute('data-ostatus'), status: os.getAttribute('data-to') })
          .then(function () { toast('Готово'); load(); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      var ss = t.closest('[data-sstatus]');
      if (ss) {
        post('/song/status', { id: +ss.getAttribute('data-sstatus'), status: ss.getAttribute('data-to') })
          .then(function () { toast('Готово'); load(); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      var rs = t.closest('[data-rstatus]');
      if (rs) {
        post('/review/status', { id: +rs.getAttribute('data-rstatus'), status: rs.getAttribute('data-to') })
          .then(function () { toast('Готово'); load(); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      var stop = t.closest('[data-stop]');
      if (stop) {
        post('/menu/item', { id: +stop.getAttribute('data-stop'), stop: +stop.getAttribute('data-stop-v') })
          .then(function () { load(); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      if (t.closest('#newAdd')) {
        var title = ($('#newTitle') || {}).value || '';
        var price = +((($('#newPrice') || {}).value) || 0);
        if (!title.trim() || !price) return toast('Нужны название и цена', true);
        var secSel = $('#newSection');
        if (!secSel || !secSel.value) return toast('Выберите раздел меню', true);
        var secName = secSel.selectedOptions.length ? secSel.selectedOptions[0].textContent : 'Новинки';
        post('/menu/add', {
          section: secSel ? secSel.value : 'extra',
          section_name: secName, title: title.trim(), price: price,
          descr: (($('#newDesc') || {}).value || '').trim(),
          weight: (($('#newWeight') || {}).value || '').trim(),
          bar: (($('#newBar') || {}).value || '0') === '1'
        }).then(function () { toast('Добавлено'); load('menu'); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      var ps = t.closest('[data-psave]');
      if (ps) {
        var id = ps.getAttribute('data-psave');
        post('/promo', {
          id: id,
          title: (($('[data-ptitle="' + id + '"]') || {}).value || ''),
          text: (($('[data-ptext="' + id + '"]') || {}).value || ''),
          badge: (($('[data-pbadge="' + id + '"]') || {}).value || ''),
          price: (($('[data-pprice="' + id + '"]') || {}).value || ''),
          details: (($('[data-pdetails="' + id + '"]') || {}).value || ''),
          img: (($('[data-pimg="' + id + '"]') || {}).value || ''),
          accent: (($('[data-paccent="' + id + '"]') || {}).value || 'gold'),
          cta: (($('[data-pcta="' + id + '"]') || {}).value || ''),
          active: 1
        }).then(function () { toast('Сохранено'); load('content'); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      var pt = t.closest('[data-ptoggle]');
      if (pt) {
        var pid = pt.getAttribute('data-ptoggle');
        post('/promo', {
          id: pid,
          title: (($('[data-ptitle="' + pid + '"]') || {}).value || ''),
          text: (($('[data-ptext="' + pid + '"]') || {}).value || ''),
          badge: (($('[data-pbadge="' + pid + '"]') || {}).value || ''),
          price: (($('[data-pprice="' + pid + '"]') || {}).value || ''),
          details: (($('[data-pdetails="' + pid + '"]') || {}).value || ''),
          img: (($('[data-pimg="' + pid + '"]') || {}).value || ''),
          accent: (($('[data-paccent="' + pid + '"]') || {}).value || 'gold'),
          cta: (($('[data-pcta="' + pid + '"]') || {}).value || ''),
          active: +pt.getAttribute('data-active')
        }).then(function () { load('content'); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      if (t.closest('#tgSave')) {
        post('/notify', {
          enabled: true,
          token: (($('#tgToken') || {}).value || '').trim(),
          chat_id: (($('#tgChat') || {}).value || '').trim()
        }).then(function () { toast('Сохранено'); load('settings'); }).catch(function (err) { toast(err.message, true); });
        return;
      }
      if (t.closest('#tgOff')) {
        post('/notify', { enabled: false }).then(function () { toast('Выключено'); load('settings'); })
          .catch(function (err) { toast(err.message, true); });
        return;
      }
      if (t.closest('#passSave')) {
        var np = (($('#newPass') || {}).value || '').trim();
        if (np.length < 8) return toast('Минимум 8 символов', true);
        post('/password', { password: np }).then(function () {
          toast('Пароль изменён, войдите заново');
          try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
          setTimeout(function () { location.reload(); }, 900);
        }).catch(function (err) { toast(err.message, true); });
        return;
      }
    });

    document.addEventListener('change', function (e) {
      var price = e.target.closest('[data-price]');
      if (price) {
        post('/menu/item', { id: +price.getAttribute('data-price'), price: +price.value })
          .then(function () { toast('Цена обновлена'); }).catch(function (err) { toast(err.message, true); });
      }
    });
  }

  function start() {
    $('#gate').classList.add('hidden');
    $('#panel').classList.remove('hidden');
    load('overview');
  }

  function boot() {
    bind();
    var saved = null;
    try { saved = localStorage.getItem(TOKEN_KEY); } catch (e) {}
    if (saved) {
      A.token = saved;
      api('/overview').then(function (r) {
        A.overview = r; start();
      }).catch(function () { logout(true); });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
