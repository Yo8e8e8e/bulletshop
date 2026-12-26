/* ============================================================
   YOUSSEF — storefront logic
   Catalogue data lives in /content/*.json (edited in /admin).
   ============================================================ */
(function () {
  "use strict";

  var DEFAULTS = {
    store_name: "BulletShop",
    tagline: "Curated everyday goods",
    whatsapp: "201012406413",
    currency: "EGP",
    announcement: "",
    banner_kicker: "New in",
    banner_title: "The new collection is here",
    banner_text: "",
    instagram: ""
  };
  var CART_KEY = "youssef.bag.v1";
  var WISH_KEY = "youssef.wish.v1";

  var state = {
    settings: Object.assign({}, DEFAULTS),
    products: [],
    categories: [],
    cart: [],
    wished: [],
    query: "",
    category: "All",
    sort: "featured",
    min: null,
    max: null,
    onlyWished: false
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ---------------- helpers ---------------- */
  function esc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function slug(str) {
    return String(str || "").toLowerCase().trim().replace(/[^a-z0-9\u0600-\u06FF]+/g, "-").replace(/^-|-$/g, "") || "item";
  }
  function digits(str) { return String(str || "").replace(/\D/g, ""); }
  function money(value) {
    var n = Number(value) || 0;
    var str = n.toLocaleString("en-US", { maximumFractionDigits: 2 });
    return str + " " + (state.settings.currency || "EGP");
  }
  function waLink(text) {
    var num = digits(state.settings.whatsapp) || digits(DEFAULTS.whatsapp);
    var base = "https://wa.me/" + num;
    return text ? base + "?text=" + encodeURIComponent(text) : base;
  }
  function prettyPhone(num) {
    var d = digits(num);
    if (d.indexOf("20") === 0 && d.length === 12) return "+20 " + d.slice(2, 5) + " " + d.slice(5, 8) + " " + d.slice(8);
    if (d.charAt(0) === "0" && d.length === 11) return "+2" + d.slice(0, 2) + " " + d.slice(2, 5) + " " + d.slice(5, 8) + " " + d.slice(8);
    return d;
  }

  /* ---------------- data ---------------- */
  function getJSON(path) {
    return fetch(path, { cache: "no-store" }).then(function (res) {
      if (!res.ok) throw new Error(path + " -> " + res.status);
      return res.json();
    });
  }

  function normalise(seed) {
    var s = seed || {};
    var settings = Object.assign({}, DEFAULTS, s.settings || {});
    var catList = (s.categories && s.categories.categories) || [];
    var prodList = (s.products && s.products.products) || [];

    var products = prodList
      .filter(function (p) { return p && p.name; })
      .map(function (p, i) {
        return {
          key: slug(p.name) + "-" + i,
          name: String(p.name),
          price: Number(p.price) || 0,
          category: p.category ? String(p.category) : "Uncategorised",
          image: p.image || "assets/img/placeholder.svg",
          description: p.description ? String(p.description) : "",
          featured: !!p.featured
        };
      });

    var names = catList.map(function (c) { return String(c.name); });
    products.forEach(function (p) {
      if (names.indexOf(p.category) === -1) names.push(p.category);
    });
    var categories = names.map(function (name) {
      var found = null;
      for (var i = 0; i < catList.length; i++) { if (String(catList[i].name) === name) found = catList[i]; }
      return { name: name, description: (found && found.description) || "" };
    });

    return { settings: settings, categories: categories, products: products };
  }

  function loadData() {
    return Promise.all([
      getJSON("content/settings.json").catch(function () { return null; }),
      getJSON("content/products.json").catch(function () { return null; }),
      getJSON("content/categories.json").catch(function () { return null; })
    ]).then(function (res) {
      var seed = window.SEED || {};
      var data = normalise({
        settings: res[0] || seed.settings,
        products: res[1] || seed.products,
        categories: res[2] || seed.categories
      });
      state.settings = data.settings;
      state.products = data.products;
      state.categories = data.categories;
    });
  }

  /* ---------------- storage ---------------- */
  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      var parsed = raw ? JSON.parse(raw) : fallback;
      return parsed == null ? fallback : parsed;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function saveCart() { writeJSON(CART_KEY, state.cart); }
  function saveWish() { writeJSON(WISH_KEY, state.wished); }

  function syncCart() {
    state.cart = state.cart.map(function (line) {
      var match = null;
      for (var i = 0; i < state.products.length; i++) {
        if (state.products[i].key === line.key) { match = state.products[i]; break; }
      }
      if (match) {
        return {
          key: match.key, name: match.name, price: match.price, image: match.image,
          category: match.category, qty: Math.max(1, parseInt(line.qty, 10) || 1)
        };
      }
      return line;
    });
    saveCart();
  }

  function cartCount() {
    return state.cart.reduce(function (sum, l) { return sum + (parseInt(l.qty, 10) || 0); }, 0);
  }
  function cartTotal() {
    return state.cart.reduce(function (sum, l) { return sum + (Number(l.price) || 0) * (parseInt(l.qty, 10) || 0); }, 0);
  }

  function addToCart(key) {
    var product = null;
    for (var i = 0; i < state.products.length; i++) { if (state.products[i].key === key) { product = state.products[i]; break; } }
    if (!product) return;
    var line = null;
    for (var j = 0; j < state.cart.length; j++) { if (state.cart[j].key === key) { line = state.cart[j]; break; } }
    if (line) { line.qty = (parseInt(line.qty, 10) || 0) + 1; }
    else {
      state.cart.push({
        key: product.key, name: product.name, price: product.price,
        image: product.image, category: product.category, qty: 1
      });
    }
    saveCart();
    renderBag();
    updateBagChrome(true);
    toast(product.name + " added to your bag");
  }
  function setQty(key, delta) {
    state.cart = state.cart.map(function (l) {
      if (l.key !== key) return l;
      l.qty = Math.max(0, (parseInt(l.qty, 10) || 0) + delta);
      return l;
    }).filter(function (l) { return l.qty > 0; });
    saveCart();
    renderBag();
    updateBagChrome(false);
  }
  function removeLine(key) {
    state.cart = state.cart.filter(function (l) { return l.key !== key; });
    saveCart();
    renderBag();
    updateBagChrome(false);
  }

  /* ---------------- chrome ---------------- */
  function renderSettings() {
    $$("[data-store-name]").forEach(function (el) { el.textContent = state.settings.store_name || DEFAULTS.store_name; });
    $$("[data-store-tagline]").forEach(function (el) { el.textContent = state.settings.tagline || ""; });
    document.title = (state.settings.store_name || "Store") + " — " + (state.settings.tagline || "Online store");

    var kicker = $("#bannerKicker");
    if (kicker && state.settings.banner_kicker) kicker.textContent = state.settings.banner_kicker;
    var title = $("#bannerTitle");
    if (title && state.settings.banner_title) title.textContent = state.settings.banner_title;
    var text = $("#bannerText");
    if (text && state.settings.banner_text) text.textContent = state.settings.banner_text;

    renderMarquee();

    var wa = waLink("");
    ["#heroWa", "#ctaWa", "#waFab"].forEach(function (sel) { var el = $(sel); if (el) el.href = wa; });
    var phoneText = prettyPhone(state.settings.whatsapp);
    var headPhone = $("#headPhone");
    if (headPhone) headPhone.href = "tel:+" + (digits(state.settings.whatsapp) || digits(DEFAULTS.whatsapp));
    var headPhoneText = $("#headPhoneText");
    if (headPhoneText) headPhoneText.textContent = phoneText;
    var ctaPhone = $("#ctaPhone");
    if (ctaPhone) ctaPhone.textContent = phoneText;

    if (state.settings.instagram && !$("#igLink")) {
      var nav = $(".footer-nav");
      if (nav) {
        var a = document.createElement("a");
        a.id = "igLink"; a.href = state.settings.instagram; a.target = "_blank"; a.rel = "noopener";
        a.textContent = "Instagram";
        nav.appendChild(a);
      }
    }
  }

  function renderMarquee() {
    var track = $("#marqueeTrack");
    if (!track) return;
    var raw = (state.settings.announcement || "").trim();
    var phrases = raw
      ? raw.split(/[·|•]/).map(function (s) { return s.trim(); }).filter(Boolean)
      : ["Free delivery on orders over 1,500 EGP", "Cash on delivery across Egypt", "Order in two taps on WhatsApp"];
    var seq = phrases.map(function (p) { return "<span>" + esc(p) + "</span><b>◆</b>"; }).join("");
    track.innerHTML = seq + seq;
  }

  function countFor(name) {
    if (name === "All") return state.products.length;
    return state.products.filter(function (p) { return p.category === name; }).length;
  }

  function renderCategories() {
    var chips = $("#categories");
    var list = $("#filterCats");
    var all = ["All"].concat(state.categories.map(function (c) { return c.name; }));

    if (chips) {
      chips.innerHTML = all.map(function (name) {
        var active = state.category === name ? " active" : "";
        return '<button type="button" class="chip' + active + '" data-cat="' + esc(name) + '">' +
          esc(name === "All" ? "All products" : name) +
          '<span class="n">' + countFor(name) + "</span></button>";
      }).join("");
    }
    if (list) {
      list.innerHTML = all.map(function (name) {
        var active = state.category === name ? ' class="active"' : "";
        return '<li><button type="button" data-cat="' + esc(name) + '"' + active + '>' +
          esc(name === "All" ? "All products" : name) +
          "<span>" + countFor(name) + "</span></button></li>";
      }).join("");
    }
  }

  function filtered() {
    var q = state.query.trim().toLowerCase();
    var items = state.products.filter(function (p) {
      if (state.onlyWished && state.wished.indexOf(p.key) === -1) return false;
      if (state.category !== "All" && p.category !== state.category) return false;
      if (state.min != null && p.price < state.min) return false;
      if (state.max != null && p.price > state.max) return false;
      if (!q) return true;
      return (p.name + " " + p.description + " " + p.category).toLowerCase().indexOf(q) !== -1;
    });

    items.sort(function (a, b) {
      if (state.sort === "price-asc") return a.price - b.price;
      if (state.sort === "price-desc") return b.price - a.price;
      if (state.sort === "name") return a.name.localeCompare(b.name);
      if (a.featured !== b.featured) return a.featured ? -1 : 1;
      return 0;
    });
    return items;
  }

  function updateShopChrome() {
    var none = state.products.length === 0;
    var chips = $("#categories");
    var layout = $(".shop-layout");
    var block = $("#shopEmpty");
    if (chips) chips.hidden = none;
    if (layout) layout.hidden = none;
    if (block) block.hidden = !none;
    var fab = $("#waFab");
    if (fab) fab.hidden = false;
  }

  function renderGrid() {
    var grid = $("#grid");
    var empty = $("#empty");
    var count = $("#resultCount");
    if (!grid) return;

    updateShopChrome();
    var items = filtered();
    if (count) {
      count.textContent = state.onlyWished
        ? items.length + (items.length === 1 ? " saved item" : " saved items")
        : "Showing " + items.length + " of " + state.products.length + " products";
    }

    if (!items.length) {
      grid.innerHTML = "";
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;

    grid.innerHTML = items.map(function (p, i) {
      var wished = state.wished.indexOf(p.key) !== -1;
      return '<article class="card" style="--d:' + Math.min(i, 9) * 45 + 'ms">' +
        '<div class="card-media">' +
          '<div class="badges">' + (p.featured ? '<span class="badge">Featured</span>' : "") + "</div>" +
          '<button type="button" class="wish' + (wished ? " on" : "") + '" data-wish="' + esc(p.key) + '" aria-label="Save ' + esc(p.name) + '" aria-pressed="' + (wished ? "true" : "false") + '">' +
            '<svg viewBox="0 0 24 24" fill="none"><path d="M12 20s-7.5-4.6-7.5-9.4A4.1 4.1 0 0 1 12 7.6a4.1 4.1 0 0 1 7.5 3C19.5 15.4 12 20 12 20Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>' +
          "</button>" +
          '<img src="' + esc(p.image) + '" alt="' + esc(p.name) + '" loading="lazy" />' +
          '<button type="button" class="quick" data-add="' + esc(p.key) + '">Add to bag</button>' +
        "</div>" +
        '<div class="card-body">' +
          '<span class="card-cat">' + esc(p.category) + "</span>" +
          '<h3 class="card-name">' + esc(p.name) + "</h3>" +
          (p.description ? '<p class="card-desc">' + esc(p.description) + "</p>" : "") +
          '<div class="card-foot"><span class="price">' + esc(money(p.price)) + "</span></div>" +
        "</div>" +
      "</article>";
    }).join("");
    initReveal();
  }

  function updateBagChrome(pop) {
    var badge = $("#bagCount");
    var total = $("#bagTotalTop");
    var n = cartCount();
    if (badge) {
      badge.textContent = n;
      if (n > 0) { badge.hidden = false; badge.classList.add("show"); }
      else { badge.classList.remove("show"); badge.hidden = true; }
      if (pop && n > 0) {
        badge.classList.remove("pop");
        void badge.offsetWidth;
        badge.classList.add("pop");
      }
    }
    if (total) total.textContent = money(cartTotal());
  }

  function updateWishChrome() {
    var el = $("#wishCount");
    if (el) el.textContent = state.wished.length;
    var btn = $("#wishBtn");
    if (btn) {
      btn.classList.toggle("on", state.onlyWished);
      btn.setAttribute("aria-pressed", state.onlyWished ? "true" : "false");
    }
  }

  function toggleWish(key) {
    var i = state.wished.indexOf(key);
    if (i === -1) state.wished.push(key);
    else state.wished.splice(i, 1);
    saveWish();
    updateWishChrome();
    renderGrid();
  }

  function renderBag() {
    var body = $("#bagBody");
    var foot = $("#bagFoot");
    var done = $("#bagDone");
    if (!body) return;

    if (!state.cart.length) {
      body.innerHTML = '<div class="bag-empty">' +
        '<svg viewBox="0 0 24 24" fill="none"><path d="M5.4 8h13.2l-1 11.2a1.6 1.6 0 0 1-1.6 1.4H8a1.6 1.6 0 0 1-1.6-1.4L5.4 8Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M9 8.4V6.6a3 3 0 0 1 6 0v1.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>' +
        "<p>Your bag is empty.</p>" +
        '<button type="button" class="btn btn-outline" id="bagShop">Browse products</button>' +
        "</div>";
      if (foot) foot.hidden = true;
      if (done) done.hidden = true;
      var shopBtn = $("#bagShop");
      if (shopBtn) shopBtn.addEventListener("click", function () {
        closeBag();
        var shop = document.getElementById("shop");
        if (shop) shop.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }

    if (done) done.hidden = true;
    if (foot) foot.hidden = false;

    body.innerHTML = state.cart.map(function (l) {
      return '<div class="bag-item">' +
        '<div class="bag-thumb"><img src="' + esc(l.image) + '" alt="' + esc(l.name) + '" /></div>' +
        '<div class="bag-item-main">' +
          '<span class="bag-item-cat">' + esc(l.category || "") + "</span>" +
          '<span class="bag-item-name">' + esc(l.name) + "</span>" +
          '<div class="bag-item-row">' +
            '<span class="qty">' +
              '<button type="button" data-qty="-1" data-key="' + esc(l.key) + '" aria-label="Decrease quantity">&minus;</button>' +
              "<span>" + l.qty + "</span>" +
              '<button type="button" data-qty="1" data-key="' + esc(l.key) + '" aria-label="Increase quantity">+</button>' +
            "</span>" +
            '<span class="bag-item-price">' + esc(money((Number(l.price) || 0) * l.qty)) + "</span>" +
          "</div>" +
          '<button type="button" class="bag-remove" data-remove="' + esc(l.key) + '">Remove</button>' +
        "</div>" +
      "</div>";
    }).join("");

    var total = $("#bagTotal");
    if (total) total.textContent = money(cartTotal());
  }

  /* ---------------- bag open / close ---------------- */
  var bagEl, scrimEl;
  function openBag() {
    bagEl = bagEl || $("#bag");
    scrimEl = scrimEl || $("#scrim");
    if (!bagEl) return;
    scrimEl.hidden = false;
    bagEl.classList.add("open");
    bagEl.setAttribute("aria-hidden", "false");
    document.body.classList.add("bag-open", "locked");
    requestAnimationFrame(function () { scrimEl.classList.add("show"); });
    var close = $("#bagClose");
    if (close) close.focus({ preventScroll: true });
  }
  function closeBag() {
    bagEl = bagEl || $("#bag");
    scrimEl = scrimEl || $("#scrim");
    if (!bagEl) return;
    bagEl.classList.remove("open");
    bagEl.setAttribute("aria-hidden", "true");
    scrimEl.classList.remove("show");
    document.body.classList.remove("bag-open", "locked");
    setTimeout(function () { if (!bagEl.classList.contains("open")) scrimEl.hidden = true; }, 420);
  }

  /* ---------------- toast ---------------- */
  var toastTimer;
  function toast(msg) {
    var el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
  }

  /* ---------------- checkout ---------------- */
  var currentRef = "";
  function orderRef() {
    if (!currentRef) currentRef = "YS-" + Date.now().toString(36).toUpperCase().slice(-6);
    return currentRef;
  }
  function orderMessage(form) {
    var lines = ["New order — " + (state.settings.store_name || "Store"), ""];
    lines.push("Ref: " + orderRef());
    lines.push("Name: " + form.name.trim());
    lines.push("Phone: " + form.phone.trim());
    lines.push("Address: " + form.address.trim().replace(/\s+/g, " "));
    if (form.notes.trim()) lines.push("Notes: " + form.notes.trim().replace(/\s+/g, " "));
    lines.push("", "Items");
    state.cart.forEach(function (l, i) {
      lines.push((i + 1) + ". " + l.name + " x" + l.qty + " — " + money((Number(l.price) || 0) * l.qty));
    });
    lines.push("", "Subtotal: " + money(cartTotal()));
    lines.push("Delivery: to be confirmed on WhatsApp");
    lines.push("Payment: cash on delivery");
    lines.push("", "Sent from the website");
    return lines.join("\n");
  }

  function validate(form) {
    var ok = true;
    var nameEl = $("#cName"), phoneEl = $("#cPhone"), addrEl = $("#cAddress"), err = $("#formError");
    [nameEl, phoneEl, addrEl].forEach(function (el) { if (el) el.classList.remove("invalid"); });

    if (!form.name || form.name.trim().length < 2) { ok = false; if (nameEl) nameEl.classList.add("invalid"); }
    var d = digits(form.phone);
    var phoneOk = (d.length === 11 && d.indexOf("01") === 0) || (d.length === 12 && d.indexOf("201") === 0);
    if (!phoneOk) { ok = false; if (phoneEl) phoneEl.classList.add("invalid"); }
    if (!form.address || form.address.trim().length < 6) { ok = false; if (addrEl) addrEl.classList.add("invalid"); }

    if (err) {
      if (!ok) {
        err.hidden = false;
        err.textContent = (!form.name || form.name.trim().length < 2)
          ? "Please write your name."
          : !phoneOk
            ? "Please write a valid Egyptian mobile number (01xxxxxxxxx)."
            : "Please write your full address so we can deliver.";
      } else {
        err.hidden = true;
      }
    }
    return ok;
  }

  function submitOrder(e) {
    e.preventDefault();
    if (!state.cart.length) return;
    var form = {
      name: ($("#cName") || {}).value || "",
      phone: ($("#cPhone") || {}).value || "",
      address: ($("#cAddress") || {}).value || "",
      notes: ($("#cNotes") || {}).value || ""
    };
    if (!validate(form)) return;

    currentRef = "";
    var url = waLink(orderMessage(form));
    var resend = $("#resendWa");
    if (resend) resend.href = url;

    var win = window.open(url, "_blank", "noopener");
    if (!win) { try { window.location.href = url; } catch (err) {} }

    state.cart = [];
    saveCart();
    updateBagChrome(false);
    renderBag();
    var foot = $("#bagFoot"), done = $("#bagDone"), body = $("#bagBody");
    if (foot) foot.hidden = true;
    if (body) body.hidden = true;
    if (done) { done.hidden = false; }
  }

  /* ---------------- scroll reveal + pointer motion ---------------- */
  var revealIO = null;
  function revealTargets() {
    return $$("[data-reveal]:not(.in), .card:not(.in)");
  }
  function initReveal() {
    if (!("IntersectionObserver" in window)) {
      revealTargets().forEach(function (el) { el.classList.add("in"); });
      return;
    }
    if (!revealIO) {
      revealIO = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("in");
            revealIO.unobserve(entry.target);
          }
        });
      }, { rootMargin: "0px 0px -6% 0px", threshold: 0.06 });
    }
    var groups = new Map();
    revealTargets().forEach(function (el) {
      if (!el.style.getPropertyValue("--d")) {
        var parent = el.parentElement || document.body;
        var n = groups.get(parent) || 0;
        groups.set(parent, n + 1);
        el.style.setProperty("--d", Math.min(n, 6) * 85 + "ms");
      }
      revealIO.observe(el);
    });
  }

  function initPointerMotion() {
    if (!window.matchMedia || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    var frame = null;
    var current = null;
    var offset = { x: 0, y: 0 };

    function paint() {
      frame = null;
      if (!current) return;
      current.style.setProperty("--tx", offset.x.toFixed(2) + "px");
      current.style.setProperty("--ty", offset.y.toFixed(2) + "px");
    }
    document.addEventListener("pointermove", function (e) {
      var media = e.target && e.target.closest ? e.target.closest(".card-media") : null;
      if (media !== current) {
        if (current) { current.style.setProperty("--tx", "0px"); current.style.setProperty("--ty", "0px"); }
        current = media;
      }
      if (!media) return;
      var r = media.getBoundingClientRect();
      offset.x = ((e.clientX - r.left) / r.width - 0.5) * -12;
      offset.y = ((e.clientY - r.top) / r.height - 0.5) * -12;
      if (!frame) frame = requestAnimationFrame(paint);
    }, { passive: true });
    document.addEventListener("pointerleave", function () {
      if (current) { current.style.setProperty("--tx", "0px"); current.style.setProperty("--ty", "0px"); }
      current = null;
    }, true);
  }


  /* ---------------- motion layer: progress, hero split, parallax ---------------- */
  var REDUCED = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  function initProgress() {
    var bar = $("#progressBar");
    if (!bar) return;
    var ticking = false;
    function paint() {
      ticking = false;
      var doc = document.documentElement;
      var max = doc.scrollHeight - window.innerHeight;
      var p = max > 40 ? window.scrollY / max : 0;
      p = Math.max(0, Math.min(1, p));
      bar.style.transform = "scaleX(" + p.toFixed(4) + ")";
    }
    function request() {
      if (!ticking) { ticking = true; requestAnimationFrame(paint); }
    }
    window.addEventListener("scroll", request, { passive: true });
    window.addEventListener("resize", request, { passive: true });
    paint();
  }

  var HEART_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.2S3.9 16.2 3.9 10.7A4.7 4.7 0 0 1 12 7.2a4.7 4.7 0 0 1 8.1 3.5c0 5.5-8.1 10.5-8.1 10.5Z" fill="currentColor"/></svg>';

  function splitHero() {
    var h1 = $("#bannerTitle");
    if (!h1 || REDUCED) return;
    var raw = (h1.innerText || h1.textContent || "");
    var lines = raw.split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(Boolean);
    var words = lines.join(" ").split(/\s+/).filter(Boolean);
    if (words.length < 2) return;
    var i = 0;
    h1.innerHTML = lines.map(function (line) {
      return line.split(/\s+/).filter(Boolean).map(function (w) {
        var inner = /[\u2764\u2665]/.test(w) ? HEART_SVG : esc(w);
        return '<span class="w"><span class="wi' + (inner === HEART_SVG ? " heart" : "") +
          '" style="--i:' + (i++) + '">' + inner + "</span></span>";
      }).join(" ");
    }).join('<br class="hl" />');
    h1.classList.add("split");
  }

  function initParallax() {
    var art = $(".banner-art");
    var hero = $(".banner");
    if (!art || !hero) return;
    var tiles = $$(".btile", art).map(function (el, i) {
      return { el: el, depth: Number(el.getAttribute("data-depth")) || (0.55 + i * 0.35) };
    });
    if (!tiles.length) return;

    var pointer = { x: 0, y: 0 };
    var frame = null;
    var visible = true;

    function paint() {
      frame = null;
      if (!visible) return;
      var rect = hero.getBoundingClientRect();
      var scrolled = Math.min(520, Math.max(0, -rect.top));
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i];
        var px = pointer.x * 12 * t.depth;
        var py = pointer.y * 10 * t.depth + scrolled * 0.055 * t.depth;
        t.el.style.setProperty("--px", px.toFixed(2) + "px");
        t.el.style.setProperty("--py", py.toFixed(2) + "px");
      }
    }
    function request() {
      if (!frame) frame = requestAnimationFrame(paint);
    }

    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) request();
      }, { rootMargin: "140px 0px" }).observe(hero);
    }

    window.addEventListener("scroll", request, { passive: true });
    window.addEventListener("resize", request, { passive: true });

    if (!REDUCED && window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      art.addEventListener("pointermove", function (e) {
        var r = art.getBoundingClientRect();
        pointer.x = (e.clientX - r.left) / r.width - 0.5;
        pointer.y = (e.clientY - r.top) / r.height - 0.5;
        request();
      }, { passive: true });
      art.addEventListener("pointerleave", function () {
        pointer.x = 0; pointer.y = 0; request();
      }, { passive: true });
    }
    request();
  }

  /* ---------------- events ---------------- */
  function bind() {
    var header = $("#header");
    function syncHeadH() {
      if (!header) return;
      var h = header.getBoundingClientRect().height;
      if (h > 0) document.documentElement.style.setProperty("--head-h", Math.round(h) + "px");
    }
    syncHeadH();
    window.addEventListener("resize", syncHeadH);
    window.addEventListener("orientationchange", syncHeadH);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncHeadH);
    window.addEventListener("scroll", function () {
      if (header) header.classList.toggle("scrolled", window.scrollY > 8);
    }, { passive: true });

    var bagBtn = $("#bagBtn");
    if (bagBtn) bagBtn.addEventListener("click", openBag);
    var bagClose = $("#bagClose");
    if (bagClose) bagClose.addEventListener("click", closeBag);
    var scrim = $("#scrim");
    if (scrim) scrim.addEventListener("click", closeBag);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeBag(); });

    document.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;

      var add = t.closest("[data-add]");
      if (add) { addToCart(add.getAttribute("data-add")); return; }

      var wish = t.closest("[data-wish]");
      if (wish) { toggleWish(wish.getAttribute("data-wish")); return; }

      var qtyBtn = t.closest("[data-qty]");
      if (qtyBtn) { setQty(qtyBtn.getAttribute("data-key"), parseInt(qtyBtn.getAttribute("data-qty"), 10)); return; }

      var rm = t.closest("[data-remove]");
      if (rm) { removeLine(rm.getAttribute("data-remove")); return; }

      var catBtn = t.closest("[data-cat]");
      if (catBtn) {
        state.category = catBtn.getAttribute("data-cat");
        renderCategories();
        renderGrid();
        var shop = document.getElementById("shop");
        if (shop) shop.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
    });

    var search = $("#search");
    var searchTimer;
    if (search) {
      search.addEventListener("input", function () {
        clearTimeout(searchTimer);
        var v = search.value;
        searchTimer = setTimeout(function () { state.query = v; renderGrid(); }, 120);
      });
    }
    var searchGo = $("#searchGo");
    if (searchGo) searchGo.addEventListener("click", function () {
      state.query = search ? search.value : "";
      renderGrid();
      var shop = document.getElementById("shop");
      if (shop) shop.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    var sort = $("#sort");
    if (sort) sort.addEventListener("change", function () { state.sort = sort.value; renderGrid(); });

    var applyPrice = $("#applyPrice");
    if (applyPrice) applyPrice.addEventListener("click", function () {
      var minEl = $("#minPrice"), maxEl = $("#maxPrice");
      var min = minEl && minEl.value !== "" ? Number(minEl.value) : null;
      var max = maxEl && maxEl.value !== "" ? Number(maxEl.value) : null;
      state.min = isNaN(min) ? null : min;
      state.max = isNaN(max) ? null : max;
      renderGrid();
    });

    var wishBtn = $("#wishBtn");
    if (wishBtn) wishBtn.addEventListener("click", function () {
      state.onlyWished = !state.onlyWished;
      if (state.onlyWished) state.category = "All";
      updateWishChrome();
      renderCategories();
      renderGrid();
      if (state.onlyWished) {
        var shop = document.getElementById("shop");
        if (shop) shop.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });

    function resetAll() {
      state.query = ""; state.category = "All"; state.min = null; state.max = null;
      state.onlyWished = false;
      if (search) search.value = "";
      var minEl = $("#minPrice"), maxEl = $("#maxPrice");
      if (minEl) minEl.value = "";
      if (maxEl) maxEl.value = "";
      updateWishChrome();
      renderCategories();
      renderGrid();
    }
    var reset = $("#resetFilters");
    if (reset) reset.addEventListener("click", resetAll);
    var emptyReset = $("#emptyReset");
    if (emptyReset) emptyReset.addEventListener("click", resetAll);

    var checkout = $("#checkoutForm");
    if (checkout) checkout.addEventListener("submit", submitOrder);

    var newOrder = $("#newOrder");
    if (newOrder) newOrder.addEventListener("click", function () {
      var body = $("#bagBody"), done = $("#bagDone");
      if (body) body.hidden = false;
      if (done) done.hidden = true;
      renderBag();
      closeBag();
    });
  }

  /* ---------------- boot ---------------- */
  function boot() {
    loadData().then(function () {
      state.cart = readJSON(CART_KEY, []);
      state.wished = readJSON(WISH_KEY, []);
      if (!Array.isArray(state.cart)) state.cart = [];
      if (!Array.isArray(state.wished)) state.wished = [];
      syncCart();
      renderSettings();
      renderCategories();
      renderGrid();
      renderBag();
      updateBagChrome(false);
      updateWishChrome();
      bind();
      initReveal();
      initPointerMotion();
      initProgress();
      splitHero();
      initParallax();
    }).catch(function (err) {
      if (window.console) console.error(err);
      var grid = $("#grid");
      if (grid) grid.innerHTML = '<p style="padding:24px;color:#6f6a64">Could not load the products. Refresh the page, or check /content/products.json.</p>';
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
