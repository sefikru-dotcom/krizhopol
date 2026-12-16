/* Крыжополь — фронт NFC-витрины (vanilla JS, без зависимостей) */
(function () {
  'use strict';

  var S = {
    data: null,
    screen: 'home',
    cart: [],
    src: 'direct',
    menuCat: 'all',
    query: '',
    booking: { zone: null, date: null, time: null, guests: 2 },
    avail: null,
    reviewRating: 0,
    installEvt: null,
  };

  var CACHE_KEY = 'krizhopol.site.v1';
  var CART_KEY = 'krizhopol.cart.v1';
  var SRC_KEY = 'krizhopol.src';

  // ---------- утилиты ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }
  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function toast(msg, bad) {
    var old = $('.toast');
    if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'toast' + (bad ? ' bad' : '');
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, 2100);
    setTimeout(function () { el.remove(); }, 2450);
  }

  function api(path, opts) {
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || ('HTTP ' + r.status)); e.code = r.status; throw e; }
        return j;
      });
    });
  }

  // ---------- источник (nfc/qr/direct) ----------
  function detectSrc() {
    var q = new URLSearchParams(location.search).get('src');
    if (q && ['nfc', 'qr', 'direct', 'other'].indexOf(q) >= 0) {
      try { localStorage.setItem(SRC_KEY, q); } catch (e) {}
      return q;
    }
    try {
      var saved = localStorage.getItem(SRC_KEY);
      if (saved) return saved;
    } catch (e) {}
    return 'direct';
  }

  function track(kind, element) {
    var body = kind === 'visit'
      ? { src: S.src, page: location.pathname + location.hash }
      : { src: S.src, element: element };
    fetch('/api/track/' + kind, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), keepalive: true
    }).catch(function () {});
  }

  // ---------- корзина ----------
  function loadCart() {
    try {
      var raw = localStorage.getItem(CART_KEY);
      S.cart = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(S.cart)) S.cart = [];
    } catch (e) { S.cart = []; }
  }
  function saveCart() {
    try { localStorage.setItem(CART_KEY, JSON.stringify(S.cart)); } catch (e) {}
    paintCartBadge();
  }
  function cartCount() { return S.cart.reduce(function (a, i) { return a + i.qty; }, 0); }
  function cartTotal() {
    var items = menuIndex();
    return S.cart.reduce(function (a, i) {
      var m = items[i.id];
      return a + (m ? m.price * i.qty : 0);
    }, 0);
  }
  function addToCart(id) {
    var m = menuIndex()[id];
    if (!m || m.stop) return;
    var found = S.cart.filter(function (i) { return i.id === id; })[0];
    if (found) found.qty = Math.min(50, found.qty + 1);
    else S.cart.push({ id: id, qty: 1 });
    saveCart();
    toast('«' + m.title + '» в предзаказе');
  }
  function setQty(id, delta) {
    S.cart = S.cart.map(function (i) {
      return i.id === id ? { id: i.id, qty: i.qty + delta } : i;
    }).filter(function (i) { return i.qty > 0; });
    saveCart();
    if (S.sheetOpen === 'cart') openCart();
  }
  function menuIndex() {
    var idx = {};
    if (!S.data) return idx;
    S.data.menu.forEach(function (sec) {
      sec.items.forEach(function (it) { idx[it.id] = it; });
    });
    return idx;
  }
  function paintCartBadge() {
    var n = cartCount();
    var el = $('#cartBadge');
    if (!el) return;
    if (n > 0) { el.textContent = n > 99 ? '99+' : n; el.classList.remove('hidden'); }
    else el.classList.add('hidden');
  }

  // ---------- статус открытия ----------
  function weekdayName(i) { return ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][i]; }
  function humanIn(min) {
    if (min == null) return '';
    if (min < 60) return 'через ' + min + ' мин';
    var h = Math.floor(min / 60), m = min % 60;
    return 'через ' + h + ' ч' + (m ? ' ' + m + ' мин' : '');
  }
  function statusHTML(st, key) {
    if (!st) return '';
    var open = st.open;
    var main, sub;
    if (open) {
      main = 'Сейчас открыто · до ' + closeHourLabel(key || 'bar');
      sub = 'Кухня и бар работают';
    } else {
      main = 'Закрыто';
      sub = st.next_day != null
        ? 'Откроемся ' + ['в вс', 'в пн', 'во вт', 'в ср', 'в чт', 'в пт', 'в сб'][st.next_day] +
          ' в ' + pad(st.next_hour) + ':00'
        : 'График уточняйте по телефону';
    }
    return '<div class="status"><i class="dot' + (open ? ' open' : '') + '"></i>' +
      '<div style="min-width:0"><div class="status-main">' + esc(main) + '</div>' +
      '<div class="status-sub">' + esc(sub) + '</div></div></div>';
  }
  function closeHourLabel(key) {
    var d = S.data;
    if (!d || !d.schedule) return '';
    var sch = d.schedule[key || 'bar'];
    if (!sch) return '';
    var wd = new Date().getDay();
    var days = sch.days || {};
    var pair = days[wd] || days[(wd + 6) % 7];
    if (!pair) return '';
    return pad(pair[1] % 24) + ':00';
  }

  // ---------- экраны ----------
  function renderTop() {
    return '<div class="top"><div class="top-in">' +
      '<button class="brand" data-nav="home" aria-label="На главную">' +
        '<span class="brand-mark">К</span>' +
        '<span class="brand-txt"><span class="brand-name">КРЫЖОПОЛЬ</span>' +
        '<span class="brand-sub">диско-бар</span></span>' +
      '</button><span class="top-sp"></span>' +
      '<a class="icon-btn" href="tel:+79624550355" aria-label="Позвонить">' + ico('phone') + '</a>' +
      '<button class="icon-btn" data-cart="1" aria-label="Предзаказ">' + ico('bag') +
        '<span class="cart-badge hidden" id="cartBadge">0</span></button>' +
      '</div></div>';
  }

  function renderNav() {
    var items = [
      ['home', 'Главная', 'home'],
      ['menu', 'Меню', 'menu'],
      ['book', 'Бронь', 'cal'],
      ['karaoke', 'Караоке', 'mic'],
      ['contacts', 'Контакты', 'pin']
    ];
    // «Акции» и «Афиша» — подразделы главной, поэтому подсвечивают её таб
    var active = { promos: 'home', events: 'home' }[S.screen] || S.screen;
    return '<nav class="nav"><div class="nav-in">' + items.map(function (it) {
      return '<button class="nav-btn' + (active === it[0] ? ' on' : '') + '" data-nav="' + it[0] + '">' +
        ico(it[2]) + '<span>' + it[1] + '</span></button>';
    }).join('') + '</div></nav>';
  }

  function screenHome() {
    var d = S.data;
    var b = d.brand;
    var st = d.state.bar;
    var ev = d.events[0];
    return '<div class="screen">' +
      '<section class="hero"><div class="hero-img" id="heroImg"></div><div class="hero-scrim"></div>' +
      '<div class="hero-in">' +
        '<div class="hero-kicker"><span class="tag red">18+</span>' +
          '<span class="tag">' + esc(b.kind) + '</span></div>' +
        '<h1 class="hero-title">Крыжополь<em><span class="nowrap">Ставрополь</span> · ' +
        '<span class="nowrap">50 лет ВЛКСМ, 57а</span></em></h1>' +
        '<p class="hero-lead">Кухня, танцы и караоке «Союз». Бронь стола за минуту — без звонков и ожидания.</p>' +
        '<div class="hero-actions">' +
          '<button class="btn" data-nav="book">' + ico('cal') + 'Забронировать</button>' +
          '<button class="btn btn-ghost" data-nav="menu">' + ico('menu') + 'Меню</button>' +
        '</div>' + statusHTML(st) +
      '</div></section>' +
      '<div class="wrap">' +
        '<div class="tiles">' +
          tile('menu', 'Меню и предзаказ', '198 позиций · кухня и бар', '/img/grill.webp') +
          tile('karaoke', 'Караоке «Союз»', '20–45 гостей, свой звук', '/img/fire.webp') +
          tile('book', 'Бронь стола', 'Зал, «Союз» или банкет', '/img/hall-people.webp') +
          tile('contacts', 'Как добраться', b.address_short, '/img/hall-lamps.webp') +
        '</div>' +
        (d.promos && d.promos.length ? '<section class="sec"><div class="sec-head">' +
          '<h2 class="sec-title">Акции</h2>' +
          '<button class="sec-more" data-nav="promos">все</button></div>' +
          d.promos.map(function (p) { return promoCard(p, true); }).join('') + '</section>' : '') +
        (ev ? '<section class="sec"><div class="sec-head"><h2 class="sec-title">Афиша</h2>' +
          '<button class="sec-more" data-nav="events">все</button></div>' +
          eventCard(ev, true) + '</section>' : '') +
        '<section class="sec"><div class="sec-head"><h2 class="sec-title">Гости говорят</h2>' +
          '<button class="sec-more" data-nav="reviews">все</button></div>' +
          '<div class="card" id="homeRevs"><div class="sk" style="height:52px;margin-bottom:8px"></div>' +
          '<div class="sk" style="height:52px"></div></div></section>' +
        '<section class="sec"><div class="sec-head"><h2 class="sec-title">О заведении</h2></div>' +
          '<div class="card"><p style="font-size:13.5px;color:#CFC2B2">«Крыжополь» — место для тех, кто любит ' +
          'собираться большой компанией, вкусно есть, петь любимые песни и отдыхать без лишней формальности. ' +
          'Винтажные предметы, знакомые детали советского быта и тёплая ностальгическая атмосфера соединяются ' +
          'с современным форматом бара-ресторана.</p></div></section>' +
        '<div class="demo-flag">' + esc(b.demo_note) + '</div>' +
        helpLink() +
      '</div></div>';
  }

  function tile(nav, title, sub, img) {
    return '<button class="tile" data-nav="' + nav + '">' +
      (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" decoding="async">' : '') +
      '<span class="tile-t">' + esc(title) + '</span>' +
      '<span class="tile-s">' + esc(sub) + '</span></button>';
  }

  function promoCard(p, mini) {
    var accent = p.accent === 'red' ? 'red' : 'gold';
    return '<div class="promo ' + accent + (mini ? ' mini' : '') + '">' +
      '<div class="promo-media">' +
        (p.img ? '<img src="' + esc(p.img) + '" alt="' + esc(p.img_alt || '') +
          '" loading="lazy" decoding="async">' : '') +
        '<div class="promo-scrim"></div>' +
        '<span class="promo-badge">' + esc(p.badge) + '</span>' +
      '</div>' +
      '<div class="promo-in">' +
        '<h3>' + esc(p.title) + '</h3>' +
        '<p class="promo-text">' + esc(p.text) + '</p>' +
        '<div class="promo-deal">' +
          '<div class="promo-price"><b' + (/^\d/.test(p.price) ? '' : ' class="txt"') + '>' +
            esc(p.price) + '</b></div>' +
          (p.price_note ? '<div class="promo-price-note">' + esc(p.price_note) + '</div>' : '') +
        '</div>' +
        '<div class="promo-note">' + ico('info') + '<span>' + esc(p.details) + '</span></div>' +
        '<button class="promo-cta" data-nav="book">' +
          ico(/^\d|^от/.test(p.price) ? 'cal' : 'phone') +
          esc(p.cta || 'Забронировать') + '</button>' +
      '</div></div>';
  }

  function eventCard(e, compact) {
    var accent = e.accent === 'red' ? 'red' : 'gold';
    return '<div class="event ' + accent + '">' +
      '<div class="event-media">' +
        (e.img ? '<img src="' + esc(e.img) + '" alt="' + esc(e.img_alt || '') +
          '" loading="lazy" decoding="async">' : '') +
        '<div class="event-scrim"></div>' +
        '<div class="event-when"><span class="event-date">' + esc(e.date) + '</span>' +
          '<span class="event-time">' + esc(e.time) + '</span></div>' +
      '</div>' +
      '<div class="event-body"><h3>' + esc(e.title) + '</h3><p>' +
        esc(compact ? e.text.slice(0, 150) + (e.text.length > 150 ? '…' : '') : e.text) +
      '</p></div>' +
      '<div class="event-tags">' + (e.tags || []).map(function (t) {
        return '<span class="tag">' + esc(t) + '</span>';
      }).join('') + '</div>' +
      '<div class="event-cta"><button class="btn" data-nav="book">' + esc(e.cta) + '</button></div>' +
      '</div>';
  }

  function helpLink() {
    return '<a class="help-link" href="https://nfc-metka.ru/#portfolio" target="_blank" rel="noopener">Разработка и помощь ↗</a>';
  }

  // ---------- меню ----------
  function screenMenu() {
    var d = S.data;
    // Все разделы видны в чипах сразу: бар не спрятан за отдельной кнопкой.
    var cats = d.menu;
    return '<div class="screen"><div class="wrap">' +
      '<div class="sec" style="padding:18px 0 0"><h1 style="font-size:26px">Меню</h1>' +
      '<p class="muted" style="font-size:13px;margin-top:4px">Цены актуальны на ' + esc(d.server_time) +
      '. Предзаказ — к вашему визиту.</p></div>' +
      '<div class="menu-tools">' +
        '<div class="search">' + ico('search') +
          '<input type="search" id="q" placeholder="Найти блюдо или напиток" value="' + esc(S.query) + '" ' +
          'autocomplete="off" enterkeyhint="search">' +
          '<button class="search-clear hidden" id="qClear" aria-label="Очистить">×</button></div>' +
        '<div class="cats" id="cats">' +
          '<button class="chip' + (S.menuCat === 'all' ? ' on' : '') + '" data-cat="all">Всё меню</button>' +
          cats.map(function (s) {
            return '<button class="chip' + (S.menuCat === s.id ? ' on' : '') + '" data-cat="' + esc(s.id) + '">' +
              esc(s.name) + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      '<div id="menuBody">' + menuBody() + '</div>' +
      '<div style="height:8px"></div>' + helpLink() +
      '</div></div>';
  }

  function menuBody() {
    var d = S.data;
    var q = S.query.trim().toLowerCase();
    var cats = d.menu;
    // «Всё меню» — действительно всё, включая бар: иначе терялись 60 позиций
    // барной карты, и поиск «мохито» не находил коктейли.
    if (S.menuCat !== 'all') {
      cats = d.menu.filter(function (s) { return s.id === S.menuCat; });
    }
    var html = '';
    var shown = 0;
    cats.forEach(function (sec) {
      // Совпадение по названию раздела («пиво», «кальян») показывает раздел целиком:
      // иначе поиск «пиво» не находил ни одной позиции, т.к. в названиях его нет.
      var secHit = q && (sec.name + ' ' + (sec.note || '')).toLowerCase().indexOf(q) >= 0;
      var items = sec.items.filter(function (it) {
        if (!q) return true;
        return secHit || (it.title + ' ' + it.desc).toLowerCase().indexOf(q) >= 0;
      });
      if (!items.length) return;
      shown += items.length;
      html += '<div class="cat-title" id="cat-' + esc(sec.id) + '"><h2>' + esc(sec.name) + '</h2>' +
        (sec.note ? '<span class="cat-note">' + esc(sec.note) + '</span>' : '') + '</div><div class="rows">';
      items.forEach(function (it) {
        html += '<div class="row' + (it.stop ? ' stop' : '') + '">' +
          '<div class="row-main"><div class="row-t">' + esc(it.title) +
            (it.hit ? '<span class="tag red">хит</span>' : '') +
            (it.veg ? '<span class="tag green">veg</span>' : '') +
            (it.alc ? '<span class="tag">алк</span>' : '') + '</div>' +
            (it.desc ? '<div class="row-d">' + esc(it.desc) + '</div>' : '') +
            (it.weight ? '<div class="row-w">' + esc(it.weight) + '</div>' : '') +
          '</div>' +
          '<div class="row-price mono">' + money(it.price) + ' ₽' +
            (it.price_note ? '<small>' + esc(it.price_note) + '</small>' : '') + '</div>' +
          (it.stop ? '' : '<button class="row-add" data-add="' + it.id + '">' + ico('plus') + 'В предзаказ</button>') +
        '</div>';
      });
      html += '</div>';
    });
    if (!shown) {
      html = '<div class="empty">Ничего не нашли. Попробуйте «шашлык», «мохито» или «сет».</div>';
    }
    return html;
  }

  // ---------- бронь ----------
  function screenBook() {
    var d = S.data;
    var b = S.booking;
    if (!b.date) {
      var t = new Date();
      b.date = t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
    }
    if (!b.zone) b.zone = d.zones[0].id;
    var zone = d.zones.filter(function (z) { return z.id === b.zone; })[0];
    return '<div class="screen"><div class="wrap">' +
      '<div class="sec" style="padding:18px 0 8px"><h1 style="font-size:26px">Бронь стола</h1>' +
      '<p class="muted" style="font-size:13px;margin-top:4px">Заявка уходит администратору. Подтвердим звонком или сообщением.</p></div>' +
      '<div id="bookAlert"></div>' +
      '<div class="form-row"><span class="label">Зона</span><div class="zone-list">' +
        d.zones.map(function (z) {
          return '<button class="zone' + (z.id === b.zone ? ' on' : '') + '" data-zone="' + z.id + '">' +
            '<span class="radio"></span><span><span class="zone-t">' + esc(z.name) +
            '<span class="zone-cap">' + esc(z.capacity) + '</span></span>' +
            '<span class="zone-d">' + esc(z.desc) + '</span>' +
            (z.deposit ? '<span class="zone-d" style="color:var(--gold);margin-top:4px">' +
              esc(z.deposit_note) + '</span>' : '') + '</span></button>';
        }).join('') + '</div></div>' +
      '<div class="form-row"><span class="label">Дата</span><div class="dates" id="dates">' +
        dateButtons() + '</div></div>' +
      '<div class="form-row"><span class="label">Время</span><div class="slots" id="slots">' +
        slotsHTML(zone) + '</div><div class="inp-hint" id="slotHint"></div></div>' +
      '<div class="form-row"><span class="label">Гостей</span>' +
        '<div class="stepper"><button data-step="-1" aria-label="Меньше">−</button>' +
        '<input type="number" id="guests" inputmode="numeric" value="' + b.guests + '" min="' +
        zone.min_guests + '" max="' + zone.max_guests + '">' +
        '<button data-step="1" aria-label="Больше">+</button></div>' +
        '<div class="inp-hint">Для зоны «' + esc(zone.name) + '» — от ' + zone.min_guests + ' до ' + zone.max_guests + ' гостей</div>' +
      '</div>' +
      '<div class="form-row"><span class="label">Имя</span>' +
        '<input class="inp" id="bName" placeholder="Как к вам обращаться" autocomplete="name" maxlength="60"></div>' +
      '<div class="form-row"><span class="label">Телефон</span>' +
        '<input class="inp" id="bPhone" type="tel" placeholder="+7 (___) ___-__-__" inputmode="tel" autocomplete="tel" maxlength="18"></div>' +
      '<div class="form-row"><span class="label">Пожелания <span class="muted" style="text-transform:none;letter-spacing:0">— необязательно</span></span>' +
        '<textarea class="inp" id="bComment" placeholder="Повод, торт, детское кресло, места у танцпола" maxlength="400"></textarea></div>' +
      '<button class="btn" id="bookGo">' + ico('cal') + 'Отправить заявку</button>' +
      '<p class="inp-hint" style="text-align:center;margin-top:10px">Нажимая, вы соглашаетесь на обработку ' +
        'контактных данных для подтверждения брони.</p>' +
      '<div style="height:14px"></div>' + helpLink() +
      '</div></div>';
  }

  function dateButtons() {
    var out = '';
    var t = new Date();
    for (var i = 0; i < 21; i++) {
      var dd = new Date(t.getFullYear(), t.getMonth(), t.getDate() + i);
      var iso = dd.getFullYear() + '-' + pad(dd.getMonth() + 1) + '-' + pad(dd.getDate());
      var dw = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][dd.getDay()];
      var label = i === 0 ? 'сегодня' : (i === 1 ? 'завтра' : dw);
      var cls = i < 2 ? ' dw-long' : '';
      out += '<button class="date-btn' + (S.booking.date === iso ? ' on' : '') + '" data-date="' + iso + '">' +
        '<span class="dw' + cls + '">' + label + '</span><span class="dn">' + dd.getDate() + '</span></button>';
    }
    return out;
  }

  function slotsHTML(zone) {
    var slots = (S.data.slots && S.data.slots[S.booking.zone]) || [];
    var avail = (S.avail && S.avail.slots && S.avail.slots[S.booking.zone]) || null;
    if (!slots.length) return '';
    return slots.map(function (s) {
      var left = avail ? avail[s] : null;
      var dis = left === 0 ? ' disabled' : '';
      var on = S.booking.time === s ? ' on' : '';
      // Остаток мест показываем отдельной строкой со словом: «18:00 · 2»
      // читалось как непонятно что (2 стола? 2 гостя?).
      var tail = (left != null && left > 0 && left < 3)
        ? '<small class="slot-left">' + left + (left === 1 ? ' место' : ' места') + '</small>' : '';
      return '<button class="slot' + on + '" data-slot="' + s + '"' + dis + '>' +
        '<span class="slot-t">' + s + '</span>' + tail + '</button>';
    }).join('');
  }

  function loadAvail() {
    if (!S.booking.date) return Promise.resolve();
    return api('/api/availability?date=' + encodeURIComponent(S.booking.date))
      .then(function (r) { S.avail = r; })
      .catch(function () { S.avail = null; });
  }

  function refreshBookParts() {
    var zone = S.data.zones.filter(function (z) { return z.id === S.booking.zone; })[0];
    var slots = $('#slots');
    if (slots) slots.innerHTML = slotsHTML(zone);
    var dts = $('#dates');
    if (dts) dts.innerHTML = dateButtons();
    var g = $('#guests');
    if (g) {
      g.min = zone.min_guests; g.max = zone.max_guests;
      if (+g.value < zone.min_guests) { g.value = zone.min_guests; S.booking.guests = zone.min_guests; }
      if (+g.value > zone.max_guests) { g.value = zone.max_guests; S.booking.guests = zone.max_guests; }
    }
    var hint = $('#slotHint');
    if (hint) {
      var full = S.avail && S.avail.slots && S.avail.slots[S.booking.zone];
      var any = full && Object.keys(full).some(function (k) { return full[k] > 0; });
      hint.textContent = any ? '' : 'На эту дату всё занято — выберите другой день.';
    }
  }

  function submitBooking() {
    var box = $('#bookAlert');
    var name = ($('#bName') || {}).value || '';
    var phone = ($('#bPhone') || {}).value || '';
    var comment = ($('#bComment') || {}).value || '';
    var guests = +((($('#guests') || {}).value) || 0);
    var payload = {
      zone: S.booking.zone, date: S.booking.date, time: S.booking.time,
      guests: guests, name: name.trim(), phone: phone.trim(), comment: comment.trim(), src: S.src
    };
    function fail(msg) {
      if (box) box.innerHTML = '<div class="alert err">' + esc(msg) + '</div>';
      toast(msg, true);
    }
    if (!payload.time) return fail('Выберите время');
    if (!payload.name || payload.name.length < 2) return fail('Укажите имя');
    if (!/[\d]{10}/.test(payload.phone.replace(/\D/g, ''))) return fail('Укажите телефон полностью');
    var btn = $('#bookGo');
    if (btn) { btn.disabled = true; btn.textContent = 'Отправляем…'; }
    api('/api/book', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      track('click', 'booking_sent');
      if (box) box.innerHTML = '<div class="alert ok"><b>Заявка №' + r.id + ' принята.</b><br>' +
        esc(r.zone) + ', ' + esc(r.date) + ' в ' + esc(r.time) + '. Администратор подтвердит бронь по телефону ' +
        esc(payload.phone) + '.</div>';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (btn) { btn.disabled = false; btn.innerHTML = ico('cal') + 'Отправить ещё одну'; }
      loadAvail().then(refreshBookParts);
    }).catch(function (e) {
      fail(e.message || 'Не удалось отправить');
      if (btn) { btn.disabled = false; btn.innerHTML = ico('cal') + 'Отправить заявку'; }
      if (e.code === 409) loadAvail().then(refreshBookParts);
    });
  }

  // ---------- караоке ----------
  function screenKaraoke() {
    var k = S.data.karaoke;
    return '<div class="screen"><div class="wrap">' +
      '<div class="sec" style="padding:18px 0 10px">' +
        '<div class="karaoke-hero"><img src="/img/fire.webp" alt="Караоке «Союз»">' +
        '<div class="ov"><span class="tag red" style="align-self:flex-start">первый этаж</span>' +
        '<h1 style="font-size:24px;margin-top:8px">' + esc(k.title) + '</h1></div></div>' +
        '<p style="font-size:14px;color:#D6C9B9">' + esc(k.lead) + '</p>' +
        '<div class="facts">' + k.facts.map(function (f) {
          return '<div class="fact"><div class="fact-k">' + esc(f.k) + '</div>' +
            '<div class="fact-v">' + esc(f.v) + '</div></div>';
        }).join('') + '</div>' +
        '<button class="btn" data-book-zone="souz">' + ico('cal') + 'Забронировать «Союз»</button>' +
      '</div>' +
      '<section class="sec"><div class="sec-head"><h2 class="sec-title">Как это работает</h2></div>' +
        '<ol class="howto">' + k.how.map(function (h) { return '<li>' + esc(h) + '</li>'; }).join('') + '</ol>' +
      '</section>' +
      '<section class="sec"><div class="sec-head"><h2 class="sec-title">Заявка на песню</h2></div>' +
        '<div class="card">' +
          '<p class="muted" style="font-size:12.5px;margin-bottom:12px">Оставьте заявку — ведущий объявит вас в зале. ' +
          'Или подойдите к звукорежиссёру.</p>' +
          '<div id="songAlert"></div>' +
          '<div class="form-row"><span class="label">Песня</span>' +
            '<input class="inp" id="songTitle" placeholder="Название или исполнитель" maxlength="120"></div>' +
          '<div class="form-row"><span class="label">Как вас объявить</span>' +
            '<input class="inp" id="songName" placeholder="Имя, компания или тост" maxlength="60"></div>' +
          '<div class="form-row"><span class="label">Телефон <span class="muted" style="text-transform:none;letter-spacing:0">— необязательно</span></span>' +
            '<input class="inp" id="songPhone" type="tel" inputmode="tel" placeholder="+7 (___) ___-__-__" maxlength="18"></div>' +
          '<button class="btn btn-ghost" id="songGo">' + ico('mic') + 'Отправить заявку</button>' +
        '</div>' +
      '</section>' +
      '<section class="sec"><div class="sec-head"><h2 class="sec-title">Что поют у нас</h2></div>' +
        '<div class="song-list">' + k.songs.map(function (s) {
          return '<button class="song" data-song="' + esc(s) + '">' + esc(s) + '</button>';
        }).join('') + '</div>' +
        '<p class="muted" style="font-size:12px;margin-top:10px">Нажмите на песню — подставим в заявку. ' +
        'Каталог шире, спросите у звукорежиссёра, найдём почти всё.</p>' +
      '</section>' +
      '<div style="height:8px"></div>' + helpLink() +
      '</div></div>';
  }

  function submitSong() {
    var box = $('#songAlert');
    var payload = {
      title: (($('#songTitle') || {}).value || '').trim(),
      name: (($('#songName') || {}).value || '').trim(),
      phone: (($('#songPhone') || {}).value || '').trim()
    };
    function fail(m) { if (box) box.innerHTML = '<div class="alert err">' + esc(m) + '</div>'; toast(m, true); }
    if (payload.title.length < 2) return fail('Напишите песню');
    if (!payload.name) return fail('Как вас объявить?');
    var btn = $('#songGo');
    if (btn) btn.disabled = true;
    api('/api/song', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (r) {
        if (box) box.innerHTML = '<div class="alert ok">Заявка №' + r.id + ' принята. Ведущий объявит вас за столиком.</div>';
        ['songTitle', 'songName', 'songPhone'].forEach(function (id) { var el = $('#' + id); if (el) el.value = ''; });
        if (btn) btn.disabled = false;
      })
      .catch(function (e) { fail(e.message || 'Не удалось отправить'); if (btn) btn.disabled = false; });
  }

  // ---------- афиша ----------
  function screenEvents() {
    var d = S.data;
    return '<div class="screen"><div class="wrap">' +
      '<div class="sec" style="padding:18px 0 4px"><h1 style="font-size:26px">Афиша</h1>' +
      '<p class="muted" style="font-size:13px;margin-top:4px">Ближайшие вечера и праздники</p></div>' +
      '<div class="sec" style="padding-top:12px">' +
        d.events.map(function (e) { return eventCard(e, false); }).join('') +
      '</div>' + helpLink() + '</div></div>';
  }

  function screenPromos() {
    var d = S.data;
    return '<div class="screen"><div class="wrap">' +
      '<div class="sec" style="padding:18px 0 4px"><h1 style="font-size:26px">Акции</h1>' +
      '<p class="muted" style="font-size:13px;margin-top:4px">' +
        'Выгодные условия на бар, кухню и закрытые вечера</p></div>' +
      '<div class="sec" style="padding-top:12px">' +
        d.promos.map(function (p) { return promoCard(p, false); }).join('') +
      '</div>' + helpLink() + '</div></div>';
  }

  // ---------- контакты ----------
  function screenContacts() {
    var b = S.data.brand;
    var st = S.data.state;
    return '<div class="screen"><div class="wrap">' +
      '<div class="sec" style="padding:18px 0 6px"><h1 style="font-size:26px">Контакты</h1></div>' +
      '<div class="card" style="margin-bottom:12px">' +
        '<div class="contact-row"><span class="c-ico">' + ico('pin') + '</span><span style="min-width:0">' +
          '<span class="c-t">Адрес</span><span class="c-v">' + esc(b.address) + '</span></span></div>' +
        '<div class="contact-row"><a href="tel:+79624550355" style="display:flex;gap:12px;align-items:center;width:100%;min-width:0">' +
          '<span class="c-ico">' + ico('phone') + '</span><span style="min-width:0">' +
          '<span class="c-t">Телефон</span><span class="c-v">' + esc(b.phone) + '</span></span></a></div>' +
        '<div class="contact-row"><span class="c-ico">' + ico('clock') + '</span><span style="min-width:0">' +
          '<span class="c-t">Бар</span><span class="c-v">' + esc(S.data.schedule.bar.label) + '</span></span></div>' +
        '<div class="contact-row"><span class="c-ico">' + ico('mic') + '</span><span style="min-width:0">' +
          '<span class="c-t">Караоке «Союз»</span><span class="c-v">' + esc(S.data.schedule.souz.label) + '</span></span></div>' +
        '<div class="contact-row"><a href="' + esc(b.vk) + '" target="_blank" rel="noopener" style="display:flex;gap:12px;align-items:center;width:100%">' +
          '<span class="c-ico">' + ico('vk') + '</span><span><span class="c-t">ВКонтакте</span>' +
          '<span class="c-v">Афиша и фото</span></span></a></div>' +
        '<a class="map-btn" href="' + esc(b.route) + '" target="_blank" rel="noopener">' +
          ico('route') + 'Проложить маршрут</a>' +
      '</div>' +
      '<div class="card" style="margin-bottom:12px">' + statusHTML(st.bar, 'bar') +
        '<div style="height:10px"></div>' + statusHTML(st.souz, 'souz') + '</div>' +
      '<section class="sec" style="padding-top:6px"><div class="sec-head"><h2 class="sec-title">Вопросы</h2></div>' +
        S.data.faq.map(function (f) {
          return '<details style="border-bottom:1px solid var(--line);padding:12px 0">' +
            '<summary style="font-size:14px;font-weight:600;cursor:pointer;list-style:none;display:flex;justify-content:space-between;gap:10px">' +
            esc(f.q) + '<span class="muted">+</span></summary>' +
            '<p style="font-size:13px;color:#CFC2B2;margin-top:8px">' + esc(f.a) + '</p></details>';
        }).join('') +
      '</section>' +
      '<div class="legal">' + esc(b.legal) + '<br>' + esc(b.demo_note) + '</div>' +
      helpLink() + '</div></div>';
  }

  // ---------- отзывы ----------
  function screenReviews() {
    var ext = (S.data && S.data.brand && S.data.brand.reviews_ext) || [];
    return '<div class="screen"><div class="wrap">' +
      '<div class="sec" style="padding:18px 0 4px"><h1 style="font-size:26px">Отзывы</h1>' +
      '<p class="muted" style="font-size:13px;margin-top:4px">Публикуем после проверки администратором</p></div>' +
      (ext.length ? '<div class="rev-ext">' +
        '<div class="rev-ext-h">Почитать и оценить на картах</div>' +
        ext.map(function (e) {
          return '<a class="rev-ext-a" href="' + esc(e.url) + '" target="_blank" rel="noopener">' +
            '<span class="rev-ext-n">' + esc(e.name) +
              '<small>' + esc((e.map ? e.map + ' · ' : '') + e.count) + '</small></span>' +
            '<span class="rev-ext-r"><b>' + esc(e.rating) + '</b>' + ico('star') + '</span>' +
            ico('ext') + '</a>';
        }).join('') + '</div>' : '') +
      '<div class="card" style="margin-top:12px">' +
        '<span class="label">Оценка <span class="muted" style="text-transform:none;letter-spacing:0" ' +
          'id="starHint">— поставьте от 1 до 5</span></span><div class="star-pick" id="starPick">' +
        [1, 2, 3, 4, 5].map(function (i) {
          return '<b data-star="' + i + '" class="' + (i <= S.reviewRating ? 'on' : '') + '">★</b>';
        }).join('') + '</div>' +
        '<div class="form-row" style="margin-top:14px"><input class="inp" id="revName" placeholder="Имя" maxlength="60"></div>' +
        '<div class="form-row"><textarea class="inp" id="revText" placeholder="Что понравилось? Что улучшить?" maxlength="700"></textarea></div>' +
        '<input type="text" id="revTrap" style="position:absolute;left:-9999px" tabindex="-1" autocomplete="off" aria-hidden="true">' +
        '<div id="revAlert"></div>' +
        '<button class="btn btn-ghost" id="revGo">Отправить отзыв</button>' +
      '</div>' +
      '<section class="sec"><div class="sec-head"><h2 class="sec-title">Опубликованные</h2></div>' +
        '<div class="card" id="revList"><div class="sk" style="height:48px"></div></div></section>' +
      helpLink() + '</div></div>';
  }

  function loadReviews(target) {
    api('/api/reviews').then(function (r) {
      var box = $(target || '#revList');
      if (!box) return;
      if (!r.reviews.length) {
        box.innerHTML = '<div class="empty" style="padding:18px 0">Отзывов пока нет — будьте первым.</div>';
        return;
      }
      box.innerHTML = r.reviews.map(function (v) {
        return '<div class="rev"><div class="rev-av">' + esc((v.name || 'Г')[0].toUpperCase()) + '</div>' +
          '<div style="min-width:0"><div class="rev-t">' + esc(v.name) + ' ' +
          '<span class="stars">' + '★★★★★'.slice(0, v.rating) + '</span></div>' +
          '<div class="rev-x">' + esc(v.text) + '</div></div></div>';
      }).join('');
    }).catch(function () {
      var box = $(target || '#revList');
      if (box) box.innerHTML = '<div class="empty" style="padding:16px 0">Не удалось загрузить</div>';
    });
  }

  function submitReview() {
    var box = $('#revAlert');
    var payload = {
      name: (($('#revName') || {}).value || '').trim(),
      text: (($('#revText') || {}).value || '').trim(),
      rating: S.reviewRating,
      trap: (($('#revTrap') || {}).value || '')
    };
    function fail(m) { if (box) box.innerHTML = '<div class="alert err">' + esc(m) + '</div>'; }
    // Оценка по умолчанию не выставляется: иначе гость отправлял пятёрку,
    // просто не заметив звёзд.
    if (!payload.rating) return fail('Поставьте оценку — от 1 до 5 звёзд');
    if (payload.text.length < 5) return fail('Напишите пару слов');
    api('/api/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function () {
        if (box) box.innerHTML = '<div class="alert ok">Спасибо! Отзыв уйдёт в ленту после проверки.</div>';
        var t = $('#revText'); if (t) t.value = '';
        S.reviewRating = 0;
        $$('#starPick b').forEach(function (b) { b.classList.remove('on'); });
        var hint = $('#starHint'); if (hint) hint.style.display = '';
      })
      .catch(function (e) { fail(e.message || 'Не удалось отправить'); });
  }

  // ---------- корзина ----------
  function openCart() {
    if (S.cart.length === 0) {
      toast('Предзаказ пуст — добавьте блюда из меню');
      return;
    }
    var idx = menuIndex();
    var body = S.cart.map(function (i) {
      var m = idx[i.id];
      if (!m) return '';
      return '<div class="cart-line"><div><div class="cart-t">' + esc(m.title) + '</div>' +
        '<div class="cart-sub">' + money(m.price) + ' ₽ × ' + i.qty + ' = ' + money(m.price * i.qty) + ' ₽</div></div>' +
        '<div class="qty"><button data-q="-1" data-id="' + i.id + '" aria-label="Меньше">−</button>' +
        '<b>' + i.qty + '</b><button data-q="1" data-id="' + i.id + '" aria-label="Больше">+</button></div></div>';
    }).join('');
    showSheet('Предзаказ',
      '<div style="padding-top:8px">' + body + '</div>' +
      '<div class="form-row" style="margin-top:16px"><input class="inp" id="oName" placeholder="Имя" maxlength="60"></div>' +
      '<div class="form-row"><input class="inp" id="oPhone" type="tel" inputmode="tel" placeholder="Телефон" maxlength="18"></div>' +
      '<div class="form-row"><input class="inp" id="oNote" placeholder="Когда подать, комментарий" maxlength="200"></div>' +
      '<div id="oAlert"></div>',
      '<div class="cart-total"><span>Итого по меню</span><b class="mono">' + money(cartTotal()) + ' ₽</b></div>' +
      '<button class="btn" id="orderGo">Отправить предзаказ</button>' +
      '<p class="inp-hint" style="text-align:center;margin-top:8px">Оплата в заведении. Администратор подтвердит заказ.</p>',
      'cart');
  }

  function submitOrder() {
    var box = $('#oAlert');
    var payload = {
      name: (($('#oName') || {}).value || '').trim(),
      phone: (($('#oPhone') || {}).value || '').trim(),
      note: (($('#oNote') || {}).value || '').trim(),
      items: S.cart.map(function (i) { return { id: i.id, qty: i.qty }; })
    };
    function fail(m) { if (box) box.innerHTML = '<div class="alert err">' + esc(m) + '</div>'; }
    if (payload.name.length < 2) return fail('Укажите имя');
    if (payload.phone.replace(/\D/g, '').length < 10) return fail('Укажите телефон');
    var btn = $('#orderGo');
    if (btn) { btn.disabled = true; btn.textContent = 'Отправляем…'; }
    api('/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (r) {
        track('click', 'order_sent');
        S.cart = []; saveCart();
        showSheet('Готово',
          '<div class="alert ok" style="margin-top:10px"><b>Предзаказ №' + r.id + ' принят.</b><br>' +
          'Сумма по меню: ' + money(r.total) + ' ₽. Администратор подтвердит по телефону ' + esc(payload.phone) + '.</div>' +
          '<p class="muted" style="font-size:13px">Оплата — в заведении. Меню может меняться: уточняйте у официанта.</p>',
          '<button class="btn" data-close="1">Понятно</button>', 'done');
        paintCartBadge();
      })
      .catch(function (e) {
        fail(e.message || 'Не удалось отправить');
        if (btn) { btn.disabled = false; btn.textContent = 'Отправить предзаказ'; }
      });
  }

  // ---------- лист ----------
  function showSheet(title, body, foot, kind) {
    closeSheet();
    S.sheetOpen = kind || 'sheet';
    var wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    wrap.innerHTML = '<div class="sheet-bg" data-close="1"></div>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<div class="sheet-head"><h2>' + esc(title) + '</h2>' +
      '<button class="sheet-x" data-close="1" aria-label="Закрыть">×</button></div>' +
      '<div class="sheet-body">' + body + '</div>' +
      '<div class="sheet-foot">' + foot + '</div></div>';
    document.body.appendChild(wrap);
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'contain';
  }
  function closeSheet() {
    var w = $('.sheet-wrap');
    if (w) w.remove();
    S.sheetOpen = null;
    document.body.style.overflow = '';
    document.documentElement.style.overscrollBehavior = '';
  }

  // ---------- рендер ----------
  function render() {
    var app = $('#app');
    var boot = document.getElementById('boot');
    if (boot) boot.remove();
    var map = {
      home: screenHome, menu: screenMenu, book: screenBook, karaoke: screenKaraoke,
      events: screenEvents, promos: screenPromos, contacts: screenContacts,
      reviews: screenReviews
    };
    var fn = map[S.screen] || screenHome;
    app.innerHTML = renderTop() + fn() + renderNav();
    if (S.screen === 'book') {
      loadAvail().then(refreshBookParts);
    }
    if (S.screen === 'reviews') loadReviews('#revList');
    if (S.screen === 'home') loadReviews('#homeRevs');
    paintCartBadge();
    initParallax();
  }

  function go(screen, opts) {
    if (screen === 'book' && opts && opts.zone) {
      S.booking.zone = opts.zone;
      var z = S.data.zones.filter(function (x) { return x.id === opts.zone; })[0];
      S.booking.guests = z ? z.min_guests : 2;
      S.booking.time = null;
    }
    if (screen !== 'menu') { S.query = ''; }
    S.screen = screen;
    if (location.hash !== '#' + screen) history.replaceState(null, '', '#' + screen);
    render();
    window.scrollTo(0, 0);
    track('click', 'nav_' + screen);
  }

  // ---------- параллакс ----------
  var raf = null;
  function initParallax() {
    var img = $('#heroImg');
    if (!img) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    function upd() {
      var y = window.scrollY || 0;
      if (y < 700) img.style.transform = 'scale(1.06) translateY(' + (y * 0.12) + 'px)';
      raf = null;
    }
    window.addEventListener('scroll', function () {
      if (!raf) raf = requestAnimationFrame(upd);
    }, { passive: true });
  }

  // ---------- PWA ----------
  function initInstall() {
    var KEY = 'krizhopol.install.hide', DAYS = 14;
    if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) return;
    var hideUntil = 0;
    try { hideUntil = +localStorage.getItem(KEY) || 0; } catch (e) {}
    if (Date.now() < hideUntil) return;
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      S.installEvt = e;
      showInstall('Установить на главный экран', 'Открывать меню в один тап');
    });
    // iOS: своего события нет — показываем подсказку
    var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (isIOS && !window.navigator.standalone) {
      setTimeout(function () { showInstall('Добавить на экран «Домой»', 'Поделиться → На экран «Домой»'); }, 3200);
    }
    function showInstall(t, s) {
      if ($('.inst')) return;
      var el = document.createElement('div');
      el.className = 'inst';
      el.innerHTML = '<img src="/icons/icon-96.png" alt="" width="34" height="34" style="border-radius:9px">' +
        '<div style="flex:1;min-width:0"><div class="inst-t">' + esc(t) + '</div>' +
        '<div class="inst-s">' + esc(s) + '</div></div>' +
        '<button class="btn btn-sm" id="instGo">Установить</button>' +
        '<button class="inst-x" id="instNo" aria-label="Не сейчас">×</button>';
      document.body.appendChild(el);
      $('#instNo').onclick = function () {
        try { localStorage.setItem(KEY, String(Date.now() + DAYS * 864e5)); } catch (e) {}
        el.remove();
      };
      $('#instGo').onclick = function () {
        if (S.installEvt) { S.installEvt.prompt(); S.installEvt = null; el.remove(); }
        else { toast('Меню браузера → «Добавить на главный экран»'); }
      };
    }
  }

  // ---------- события ----------
  function bind() {
    document.addEventListener('click', function (e) {
      var t = e.target;
      var nav = t.closest('[data-nav]');
      if (nav) { e.preventDefault(); go(nav.getAttribute('data-nav')); return; }
      var bz = t.closest('[data-book-zone]');
      if (bz) { go('book', { zone: bz.getAttribute('data-book-zone') }); return; }
      if (t.closest('[data-cart]')) { openCart(); return; }
      var sg = t.closest('[data-song]');
      if (sg) {
        var st = $('#songTitle');
        if (st) { st.value = sg.getAttribute('data-song'); }
        var sn = $('#songName');
        if (sn && !sn.value) sn.focus(); else if (st) st.focus();
        toast('Песня подставлена в заявку');
        return;
      }
      var add = t.closest('[data-add]');
      if (add) { addToCart(+add.getAttribute('data-add')); return; }
      var cat = t.closest('[data-cat]');
      if (cat) {
        S.menuCat = cat.getAttribute('data-cat');
        $('#menuBody').innerHTML = menuBody();
        $$('#cats .chip').forEach(function (x) {
          var on = x.getAttribute('data-cat') === S.menuCat;
          x.classList.toggle('on', on);
          // Активный чип подкручиваем в видимую область: разделов много,
          // и выбранный иначе оставался за правым краем.
          if (on) x.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        });
        return;
      }
      var zone = t.closest('[data-zone]');
      if (zone) {
        S.booking.zone = zone.getAttribute('data-zone');
        S.booking.time = null;
        var z = S.data.zones.filter(function (x) { return x.id === S.booking.zone; })[0];
        S.booking.guests = z ? Math.max(z.min_guests, Math.min(S.booking.guests, z.max_guests)) : 2;
        render(); return;
      }
      var dt = t.closest('[data-date]');
      if (dt) {
        S.booking.date = dt.getAttribute('data-date');
        S.booking.time = null;
        refreshBookParts();
        loadAvail().then(refreshBookParts);
        return;
      }
      var sl = t.closest('[data-slot]');
      if (sl && !sl.disabled) {
        S.booking.time = sl.getAttribute('data-slot');
        $$('#slots .slot').forEach(function (x) { x.classList.toggle('on', x === sl); });
        var hint = $('#slotHint'); if (hint) hint.textContent = '';
        return;
      }
      var st = t.closest('[data-step]');
      if (st) {
        var inp = $('#guests');
        var zz = S.data.zones.filter(function (x) { return x.id === S.booking.zone; })[0];
        var v = (+inp.value || zz.min_guests) + +st.getAttribute('data-step');
        v = Math.max(zz.min_guests, Math.min(zz.max_guests, v));
        inp.value = v; S.booking.guests = v;
        return;
      }
      if (t.closest('#bookGo')) { submitBooking(); return; }
      if (t.closest('#songGo')) { submitSong(); return; }
      if (t.closest('#orderGo')) { submitOrder(); return; }
      if (t.closest('#revGo')) { submitReview(); return; }
      var star = t.closest('[data-star]');
      if (star) {
        S.reviewRating = +star.getAttribute('data-star');
        var sh = $('#starHint'); if (sh) sh.style.display = 'none';
        $$('#starPick b').forEach(function (b) {
          b.classList.toggle('on', +b.getAttribute('data-star') <= S.reviewRating);
        });
        return;
      }
      var qb = t.closest('[data-q]');
      if (qb) { setQty(+qb.getAttribute('data-id'), +qb.getAttribute('data-q')); return; }
      if (t.closest('[data-close]')) { closeSheet(); return; }
      var anchor = t.closest('a[href^="#"]');
      if (anchor) {
        var id = anchor.getAttribute('href').slice(1);
        var target = document.getElementById(id);
        if (target) { e.preventDefault(); target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      }
    });

    document.addEventListener('input', function (e) {
      if (e.target.id === 'q') {
        S.query = e.target.value;
        var clr = $('#qClear');
        if (clr) clr.classList.toggle('hidden', !S.query);
        $('#menuBody').innerHTML = menuBody();
      }
      if (e.target.id === 'guests') {
        var g = +e.target.value || 0;
        S.booking.guests = g;
      }
    });

    document.addEventListener('click', function (e) {
      if (e.target.id === 'qClear') {
        S.query = '';
        var q = $('#q'); if (q) { q.value = ''; q.focus(); }
        $('#menuBody').innerHTML = menuBody();
        $('#qClear').classList.add('hidden');
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeSheet();
    });

    window.addEventListener('hashchange', function () {
      var h = location.hash.replace('#', '') || 'home';
      if (h !== S.screen) { S.screen = h; render(); window.scrollTo(0, 0); }
    });
  }

  // ---------- инициализация ----------
  function boot() {
    S.src = detectSrc();
    loadCart();
    bind();
    var cached = null;
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (raw) cached = JSON.parse(raw);
    } catch (e) {}
    if (cached && cached.menu) {
      S.data = cached;
      var h = (location.hash || '#home').replace('#', '');
      S.screen = h || 'home';
      render();
      track('visit');
    }
    api('/api/site').then(function (d) {
      S.data = d;
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch (e) {}
      var h = (location.hash || '#home').replace('#', '');
      S.screen = h || 'home';
      render();
      if (!cached) track('visit');
    }).catch(function () {
      if (!S.data) {
        $('#app').innerHTML = '<div class="wrap" style="padding:40px 16px;text-align:center">' +
          '<h1 style="font-size:22px;margin-bottom:10px">Крыжополь</h1>' +
          '<p class="muted" style="margin-bottom:16px">Не удалось загрузить меню. Проверьте связь.</p>' +
          '<a class="btn" href="tel:+79624550355">Позвонить: ' + '+7 (962) 455-03-55' + '</a></div>';
      }
    });
    initInstall();

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('/sw.js').catch(function () {});
      });
    }
  }

  // ---------- иконки ----------
  function ico(name) {
    var p = {
      home: '<path d="M3 10.5 12 3l9 7.5V21a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
      menu: '<path d="M4 6h16M4 12h16M4 18h10"/>',
      cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 11h18"/>',
      mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
      pin: '<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/>',
      phone: '<path d="M6.6 3h3l1.6 4-2 1.4a12 12 0 0 0 5.4 5.4l1.4-2 4 1.6v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.6 5.2 2 2 0 0 1 6.6 3z"/>',
      bag: '<path d="M4.5 8h15a1 1 0 0 1 1 1.1l-1.3 11.2a1.5 1.5 0 0 1-1.5 1.3H6.3a1.5 1.5 0 0 1-1.5-1.3L3.5 9.1A1 1 0 0 1 4.5 8z"/><path d="M8.5 8V6.2a3.5 3.5 0 0 1 7 0V8"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      route: '<path d="M4 19h4a4 4 0 0 0 4-4V9a4 4 0 0 1 4-4h4"/><path d="m17 2 3 3-3 3"/><circle cx="4" cy="19" r="2"/>',
      vk: '<path d="M4 8h2c.6 3 1.8 5 3 6V8h2v4c1-.4 2-1.6 2.6-4H16c-.4 2-1.4 3.4-2.4 4 1 .6 2.2 2 2.8 3.6h-2.4c-.5-1.2-1.4-2.4-2.6-2.8V16H9.6C6.4 16 4.6 13 4 8z"/>',
      star: '<path d="m12 3.5 2.6 5.6 6.1.8-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.9l6.1-.8z"/>',
      ext: '<path d="M14 4h6v6M20 4l-8.5 8.5"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
      info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>'
    }[name] || '';
    return '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
