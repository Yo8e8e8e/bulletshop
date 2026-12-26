/* ============================================================
   BulletShop — admin panel (no server, no build step)

   Everything is stored in the GitHub repo through the Contents API:
     content/products.json
     content/categories.json
     content/settings.json
     content/images/<file>.webp

   The GitHub fine-grained token lives in this browser's localStorage
   and never leaves it except to call api.github.com directly.
   ============================================================ */
(function () {
  "use strict";

  var LS_KEY = "bulletshop.admin.v1";
  var API = "https://api.github.com";

  var state = {
    token: "",
    owner: "",
    repo: "",
    branch: "main",
    products: [],
    categories: [],
    settings: {},
    editing: null,      // index in state.products, or -1 for a new product
    editingCat: -1,     // index in state.categories being renamed
    pendingImage: null, // { base64, ext, bytes } waiting to be uploaded
    busy: false
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ---------------- tiny helpers ---------------- */
  function esc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function imgSrc(path) {
    if (!path) return "";
    if (/^(https?:|data:|blob:)/i.test(path) || path.charAt(0) === "/") return path;
    return "../" + path;
  }
  function money(n) {
    return (Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " " + (state.settings.currency || "EGP");
  }
  function toast(msg, isError) {
    var el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle("err", !!isError);
    el.classList.add("on");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove("on"); }, isError ? 5200 : 2600);
  }
  function b64encodeBytes(bytes) {
    var bin = "", chunk = 0x8000, i;
    for (i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  function b64encodeUtf8(str) { return b64encodeBytes(new TextEncoder().encode(str)); }
  function b64decodeUtf8(b64) {
    var bin = atob(String(b64 || "").replace(/\s/g, ""));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function slug(str) {
    return String(str || "").toLowerCase().trim()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "product";
  }

  /* ---------------- GitHub API ---------------- */
  function ghError(res, body) {
    var msg = (body && body.message) || "";
    var err = new Error(msg || ("HTTP " + res.status));
    err.status = res.status;
    return err;
  }

  function gh(path, options) {
    options = options || {};
    var headers = {
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (state.token) headers["Authorization"] = "Bearer " + state.token;
    if (options.body) headers["Content-Type"] = "application/json";

    return fetch(API + path, {
      method: options.method || "GET",
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: "no-store"
    }).then(function (res) {
      if (res.status === 204) return null;
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!res.ok) throw ghError(res, data);
        return data;
      });
    });
  }

  function repoPath() { return "/repos/" + state.owner + "/" + state.repo; }

  function getFile(path) {
    return gh(repoPath() + "/contents/" + path + "?ref=" + encodeURIComponent(state.branch))
      .then(function (j) {
        if (!j || Array.isArray(j)) throw new Error("مسارات غير متوقعة في المستودع: " + path);
        return { sha: j.sha, text: j.content ? b64decodeUtf8(j.content) : "" };
      })
      .catch(function (e) {
        if (e.status === 404) return { sha: null, text: "" };
        throw e;
      });
  }

  function getJson(path) {
    return getFile(path).then(function (file) {
      if (!file.text) return { sha: file.sha, data: null };
      try { return { sha: file.sha, data: JSON.parse(file.text) }; }
      catch (e) { throw new Error("الملف " + path + " مش JSON صالح — افتحه على GitHub وشوف."); }
    });
  }

  // Always read the current sha first, so a save never fails because
  // the file changed since the page was opened.
  function putJson(path, obj, message) {
    var body = JSON.stringify(obj, null, 2) + "\n";
    return getFile(path).then(function (current) {
      var payload = {
        message: message,
        content: b64encodeUtf8(body),
        branch: state.branch
      };
      if (current.sha) payload.sha = current.sha;
      return gh(repoPath() + "/contents/" + path, { method: "PUT", body: payload });
    });
  }

  function putBinary(path, base64, message) {
    return getFile(path).then(function (current) {
      var payload = { message: message, content: base64, branch: state.branch };
      if (current.sha) payload.sha = current.sha;
      return gh(repoPath() + "/contents/" + path, { method: "PUT", body: payload });
    });
  }

  function humanError(e) {
    if (!e) return "حصلت مشكلة غير متوقعة.";
    if (e.status === 401) return "التوكن غلط أو منتهي. اعمل توكن جديد وادخل بيه.";
    if (e.status === 403) return "التوكن مش عنده صلاحية كتابة. لازم Contents: Read and write على الريبو ده.";
    if (e.status === 404) return "المستودع أو الملف مش موجود، أو التوكن مش عنده صلاحية عليه.";
    if (e.status === 409) return "الملف اتغير من مكان تاني — جرّب تحفظ تاني.";
    if (e.status === 422) return "GitHub رفض الحفظ (422). اتأكد إن اسم الريبو والفرع صح.";
    if (e.message && e.message.indexOf("Failed to fetch") !== -1) return "مفيش اتصال بـ GitHub. اتأكد من النت وجرّب تاني.";
    return e.message || "حصلت مشكلة.";
  }

  /* ---------------- storage ---------------- */
  function loadCreds() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return null;
      var saved = JSON.parse(raw);
      if (!saved || !saved.token || !saved.repo) return null;
      return saved;
    } catch (e) { return null; }
  }
  function saveCreds() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({
        token: state.token, owner: state.owner, repo: state.repo, branch: state.branch
      }));
    } catch (e) {}
  }
  function clearCreds() {
    try { localStorage.removeItem(LS_KEY); } catch (e) {}
  }

  /* ---------------- data normalising ---------------- */
  function normProduct(p, i) {
    p = p || {};
    return {
      name: String(p.name || ""),
      price: Number(p.price) || 0,
      category: String(p.category || ""),
      image: String(p.image || ""),
      description: String(p.description || ""),
      featured: !!p.featured,
      order: Number(p.order) > 0 ? Number(p.order) : (i + 1) * 10
    };
  }

  function sortProducts() {
    state.products.sort(function (a, b) { return a.order - b.order; });
    state.products.forEach(function (p, i) { p.order = (i + 1) * 10; });
  }

  function sortCategories() { /* array order is the order */ }

  function categoryNames() {
    return state.categories.map(function (c) { return c.name; });
  }

  /* ---------------- boot / login ---------------- */
  function showLogin(message) {
    $("#appView").hidden = true;
    $("#authView").hidden = false;
    var saved = loadCreds();
    if (saved) {
      $("#repoInput").value = saved.owner + "/" + saved.repo;
    }
    if (message) {
      var err = $("#loginError");
      err.textContent = message;
      err.hidden = false;
    }
    setTimeout(function () { $("#repoInput").focus(); }, 60);
  }

  function parseRepo(value) {
    var v = String(value || "").trim()
      .replace(/^https?:\/\/github\.com\//i, "")
      .replace(/\.git$/i, "")
      .replace(/^\/+|\/+$/g, "");
    var parts = v.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return { owner: parts[0], repo: parts[1] };
  }

  function enterApp() {
    $("#authView").hidden = true;
    $("#appView").hidden = false;
    $("#repoChip").textContent = state.owner + "/" + state.repo;
    document.title = (state.settings.store_name || "المتجر") + " — لوحة الإدارة";
    renderAll();
  }

  function login(repoSlug, token) {
    var parsed = parseRepo(repoSlug);
    if (!parsed) {
      var err = $("#loginError");
      err.textContent = "اكتب اسم المستودع بالشكل: username/repo";
      err.hidden = false;
      return Promise.reject(new Error("bad repo"));
    }
    state.token = token;
    state.owner = parsed.owner;
    state.repo = parsed.repo;

    var btn = $("#loginBtn");
    btn.disabled = true;
    btn.textContent = "بيدخل…";
    $("#loginError").hidden = true;

    var repoInfo = null;
    return gh(repoPath())
      .then(function (info) {
        repoInfo = info;
        state.branch = info.default_branch || "main";
        saveCreds();
        return enterOrBootstrap();
      })
      .then(function (entered) {
        if (!entered) return;
        if (repoInfo && repoInfo.permissions && repoInfo.permissions.push === false) {
          toast("التوكن مقروء بس — الحفظ هيفشل. خلي Contents: Read and write", true);
        }
      })
      .catch(function (e) {
        clearCreds();
        state.token = "";
        var msg = humanError(e);
        if (e.status === 404) msg = "المستودع مش موجود، أو التوكن مش عنده صلاحية عليه. اتأكد من الاسم والصلاحيات.";
        showLogin(msg);
      })
      .then(function () {
        btn.disabled = false;
        btn.textContent = "دخول";
      });
  }

  function loadAll() {
    return Promise.all([
      getJson("content/products.json"),
      getJson("content/categories.json"),
      getJson("content/settings.json")
    ]).then(function (res) {
      var p = res[0].data, c = res[1].data, s = res[2].data;
      state.products = ((p && p.products) || []).map(normProduct);
      sortProducts();
      state.categories = ((c && c.categories) || []).map(function (x) {
        return { name: String((x && x.name) || ""), description: String((x && x.description) || "") };
      }).filter(function (x) { return x.name; });
      state.settings = (s && typeof s === "object") ? s : {};
    });
  }

  /* ---------------- rendering: shell ---------------- */
  function renderAll() {
    $("#appStoreName").textContent = state.settings.store_name || "المتجر";
    document.title = (state.settings.store_name || "المتجر") + " — لوحة الإدارة";
    $("#tabProdCount").textContent = state.products.length;
    renderProducts();
    renderCategories();
    fillSettings();
  }

  function setTab(name) {
    $$(".tab").forEach(function (t) { t.classList.toggle("is-on", t.dataset.tab === name); });
    ["products", "categories", "settings"].forEach(function (key) {
      $("#panel-" + key).hidden = key !== name;
    });
    $("#fabNew").hidden = name !== "products";
  }

  /* ---------------- rendering: products ---------------- */
  function productThumb(image) {
    if (image) return '<img src="' + esc(imgSrc(image)) + '" alt="" loading="lazy" />';
    return '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="4.5" width="18" height="15" rx="2.5" stroke="currentColor" stroke-width="1.5"/><circle cx="8.6" cy="10" r="1.6" stroke="currentColor" stroke-width="1.5"/><path d="M4 17l4.6-4.4 3.4 3.2 3-2.6L20 17" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function renderProducts() {
    var list = $("#prodList");
    var empty = $("#prodEmpty");
    var query = ($("#prodSearch").value || "").trim().toLowerCase();

    var items = state.products.filter(function (p) {
      if (!query) return true;
      return (p.name + " " + p.category + " " + p.description).toLowerCase().indexOf(query) !== -1;
    });

    $("#tabProdCount").textContent = state.products.length;

    if (!items.length) {
      list.innerHTML = "";
      empty.hidden = state.products.length > 0;
      if (state.products.length && query) {
        empty.hidden = false;
        $(".empty-title", empty).textContent = "مفيش نتائج";
        $(".empty-text", empty).textContent = "جرّب كلمة تانية.";
      }
      return;
    }
    empty.hidden = true;

    list.innerHTML = items.map(function (p) {
      var idx = state.products.indexOf(p);
      var isFirst = idx === 0, isLast = idx === state.products.length - 1;
      return '<article class="row" data-idx="' + idx + '">' +
        '<div class="row-thumb">' + productThumb(p.image) + "</div>" +
        '<div class="row-main">' +
          '<p class="row-name" dir="auto">' + esc(p.name || "(بدون اسم)") + "</p>" +
          '<div class="row-meta">' +
            '<span class="row-price">' + esc(money(p.price)) + "</span>" +
            '<span class="dot"></span>' +
            '<span dir="auto">' + esc(p.category || "بدون قسم") + "</span>" +
            (p.featured ? '<span class="pill featured">Featured</span>' : "") +
            (p.image ? "" : '<span class="pill hidden-img">بدون صورة</span>') +
          "</div>" +
        "</div>" +
        '<div class="row-actions">' +
          '<button class="icon-btn" data-act="up" data-idx="' + idx + '" aria-label="لأعلى"' + (isFirst ? " disabled" : "") + ">" +
            '<svg viewBox="0 0 20 20" fill="none"><path d="M5 12l5-5 5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
          '<button class="icon-btn" data-act="down" data-idx="' + idx + '" aria-label="لأسفل"' + (isLast ? " disabled" : "") + ">" +
            '<svg viewBox="0 0 20 20" fill="none"><path d="M5 8l5 5 5-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
          '<button class="row-btn" data-act="edit" data-idx="' + idx + '">تعديل</button>' +
        "</div>" +
      "</article>";
    }).join("");
  }

  /* ---------------- rendering: categories ---------------- */
  function renderCategories() {
    var list = $("#catList");
    if (!list) return;

    if (!state.categories.length) {
      list.innerHTML = '<div class="empty-state"><p class="empty-title">مفيش أقسام</p><p class="empty-text">ضيف قسم من الفورم فوق.</p></div>';
      return;
    }

    list.innerHTML = state.categories.map(function (c, i) {
      var count = state.products.filter(function (p) { return p.category === c.name; }).length;
      if (state.editingCat === i) {
        return '<article class="row" data-idx="' + i + '" style="grid-template-columns:1fr">' +
          '<div class="row-main">' +
            '<div class="field"><label>اسم القسم</label><input type="text" id="catEditName" value="' + esc(c.name) + '" /></div>' +
            '<div class="field"><label>الوصف</label><input type="text" id="catEditDesc" value="' + esc(c.description) + '" /></div>' +
            '<div class="row-actions">' +
              '<button class="btn btn-maroon sm" data-act="cat-save" data-idx="' + i + '">حفظ</button>' +
              '<button class="btn btn-quiet sm" data-act="cat-cancel" data-idx="' + i + '">إلغاء</button>' +
            "</div>" +
          "</div>" +
        "</article>";
      }
      var isFirst = i === 0, isLast = i === state.categories.length - 1;
      return '<article class="row" data-idx="' + i + '" style="grid-template-columns:1fr auto">' +
        '<div class="row-main">' +
          '<p class="row-name" dir="auto">' + esc(c.name) + "</p>" +
          '<div class="row-meta">' +
            "<span>" + count + " منتج</span>" +
            (c.description ? '<span class="dot"></span><span dir="auto">' + esc(c.description) + "</span>" : "") +
          "</div>" +
        "</div>" +
        '<div class="row-actions">' +
          '<button class="icon-btn" data-act="cat-up" data-idx="' + i + '" aria-label="لأعلى"' + (isFirst ? " disabled" : "") + ">" +
            '<svg viewBox="0 0 20 20" fill="none"><path d="M5 12l5-5 5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
          '<button class="icon-btn" data-act="cat-down" data-idx="' + i + '" aria-label="لأسفل"' + (isLast ? " disabled" : "") + ">" +
            '<svg viewBox="0 0 20 20" fill="none"><path d="M5 8l5 5 5-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
          '<button class="row-btn" data-act="cat-edit" data-idx="' + i + '">تعديل</button>' +
          '<button class="icon-btn danger" data-act="cat-del" data-idx="' + i + '" aria-label="مسح">' +
            '<svg viewBox="0 0 20 20" fill="none"><path d="M4 6h12M8 6V4.6h4V6M6.5 6l.7 9.4h5.6L13.5 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
        "</div>" +
      "</article>";
    }).join("");
  }

  /* ---------------- rendering: settings ---------------- */
  var SETTING_FIELDS = [
    ["sStoreName", "store_name"], ["sTagline", "tagline"], ["sWhatsapp", "whatsapp"],
    ["sCurrency", "currency"], ["sAnnouncement", "announcement"],
    ["sBannerKicker", "banner_kicker"], ["sBannerTitle", "banner_title"],
    ["sBannerText", "banner_text"], ["sInstagram", "instagram"]
  ];

  function fillSettings() {
    SETTING_FIELDS.forEach(function (pair) {
      var el = $("#" + pair[0]);
      if (el) el.value = state.settings[pair[1]] == null ? "" : String(state.settings[pair[1]]);
    });
  }

  function readSettings() {
    var out = Object.assign({}, state.settings);
    SETTING_FIELDS.forEach(function (pair) {
      var el = $("#" + pair[0]);
      if (el) out[pair[1]] = el.value.trim();
    });
    return out;
  }

  /* ---------------- product sheet ---------------- */
  function fillCategorySelect(selected) {
    var sel = $("#pCategory");
    var names = categoryNames();
    if (selected && names.indexOf(selected) === -1) names = names.concat([selected]);
    sel.innerHTML = names.map(function (n) {
      return '<option value="' + esc(n) + '"' + (n === selected ? " selected" : "") + ">" + esc(n) + "</option>";
    }).join("");
    if (!names.length) sel.innerHTML = '<option value="">— ضيف قسم من تبويب الأقسام —</option>';
  }

  function setPreview(image, hasPending) {
    var box = $("#imgPreview");
    if (image) {
      box.classList.add("has-img");
      box.innerHTML = '<img src="' + esc(imgSrc(image)) + '" alt="" />';
    } else {
      box.classList.remove("has-img");
      box.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="4.5" width="18" height="15" rx="2.5" stroke="currentColor" stroke-width="1.5"/><circle cx="8.6" cy="10" r="1.6" stroke="currentColor" stroke-width="1.5"/><path d="M4 17l4.6-4.4 3.4 3.2 3-2.6L20 17" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>مفيش صورة</span>';
    }
    $("#imgClear").hidden = !(hasPending || image);
  }

  function openProduct(index) {
    state.editing = typeof index === "number" ? index : -1;
    state.pendingImage = null;

    var p = state.editing >= 0 ? state.products[state.editing] : null;
    $("#sheetTitle").textContent = p ? "تعديل المنتج" : "منتج جديد";
    $("#pName").value = p ? p.name : "";
    $("#pPrice").value = p ? p.price : "";
    $("#pDesc").value = p ? p.description : "";
    $("#pFeatured").checked = p ? p.featured : false;
    $("#pOrder").value = p ? p.order : (state.products.length ? Math.max.apply(null, state.products.map(function (x) { return x.order; })) + 10 : 10);
    fillCategorySelect(p ? p.category : (categoryNames()[0] || ""));
    setPreview(p ? p.image : "", false);
    $("#prodDelete").hidden = !p;
    $("#prodError").hidden = true;
    $("#prodSave").textContent = "حفظ المنتج";

    $("#scrim").hidden = false;
    $("#sheet").hidden = false;
    document.body.style.overflow = "hidden";
    setTimeout(function () { $("#pName").focus(); }, 80);
  }

  function closeSheet() {
    $("#scrim").hidden = true;
    $("#sheet").hidden = true;
    document.body.style.overflow = "";
    state.editing = null;
    state.pendingImage = null;
    $("#imgFile").value = "";
    $("#imgCam").value = "";
  }

  /* ---------------- image processing ---------------- */
  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("الصورة مش مقروءة")); };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      if (canvas.toBlob) canvas.toBlob(resolve, type, quality);
      else resolve(null);
    });
  }

  function processImage(file) {
    var MAX = 1400;
    return loadImage(file).then(function (img) {
      var w0 = img.naturalWidth || img.width;
      var h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) throw new Error("الصورة مش مقروءة");
      var scale = Math.min(1, MAX / Math.max(w0, h0));
      var w = Math.max(1, Math.round(w0 * scale));
      var h = Math.max(1, Math.round(h0 * scale));

      var canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, w, h);

      return canvasToBlob(canvas, "image/webp", 0.82).then(function (blob) {
        if (blob && blob.type === "image/webp") return { blob: blob, ext: "webp" };
        return canvasToBlob(canvas, "image/jpeg", 0.86).then(function (jpeg) {
          if (!jpeg) throw new Error("المتصفح مش قادر يحول الصورة");
          return { blob: jpeg, ext: "jpg" };
        });
      }).then(function (out) {
        return out.blob.arrayBuffer().then(function (buf) {
          return { base64: b64encodeBytes(new Uint8Array(buf)), ext: out.ext, bytes: out.blob.size, blob: out.blob };
        });
      });
    });
  }

  function handleImageFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast("اختار صورة (jpg أو png)", true); return; }
    $("#imgHint").textContent = "بنجهّز الصورة…";
    processImage(file).then(function (out) {
      state.pendingImage = out;
      setPreview(URL.createObjectURL(out.blob), true);
      $("#imgHint").textContent = "جاهزة: " + Math.round(out.bytes / 1024) + " كيلوبايت · " + out.ext.toUpperCase();
    }).catch(function (e) {
      $("#imgHint").textContent = "الصورة بتتصغّر وبتتحول webp أوتوماتيك قبل الرفع.";
      toast(e.message || "مشكلة في الصورة", true);
    });
  }

  /* ---------------- saving ---------------- */
  function productPayload() {
    return {
      products: state.products.map(function (p) {
        return {
          name: p.name,
          price: p.price,
          category: p.category,
          image: p.image,
          description: p.description,
          featured: p.featured,
          order: p.order
        };
      })
    };
  }

  function saveProducts(message) {
    sortProducts();
    return putJson("content/products.json", productPayload(), message);
  }

  function saveProductFromForm() {
    if (state.busy) return;
    var err = $("#prodError");
    err.hidden = true;

    var name = $("#pName").value.trim();
    var price = Number($("#pPrice").value);
    var category = $("#pCategory").value;
    var description = $("#pDesc").value.trim();
    var featured = $("#pFeatured").checked;
    var order = Number($("#pOrder").value) || 0;

    if (!name) { err.textContent = "اكتب اسم المنتج."; err.hidden = false; return; }
    if (!(price >= 0) || $("#pPrice").value === "") { err.textContent = "اكتب سعر صحيح."; err.hidden = false; return; }
    if (!category) { err.textContent = "اختار قسم — ضيف قسم من تبويب الأقسام الأول."; err.hidden = false; return; }

    var existing = state.editing >= 0 ? state.products[state.editing] : null;
    var btn = $("#prodSave");
    state.busy = true;
    btn.disabled = true;
    btn.textContent = "بيحفظ…";

    var imagePath = existing ? existing.image : "";

    var upload = Promise.resolve();
    if (state.pendingImage) {
      var fname = slug(name) + "-" + Date.now().toString(36) + "." + state.pendingImage.ext;
      imagePath = "content/images/" + fname;
      btn.textContent = "بيرفع الصورة…";
      upload = putBinary(imagePath, state.pendingImage.base64, "admin: upload image " + fname);
    }

    upload.then(function () {
      var next = {
        name: name, price: price, category: category, image: imagePath,
        description: description, featured: featured,
        order: order || (state.products.length ? Math.max.apply(null, state.products.map(function (x) { return x.order; })) + 10 : 10)
      };
      if (existing) {
        state.products[state.editing] = next;
      } else {
        state.products.push(next);
      }
      btn.textContent = "بيحفظ…";
      return saveProducts(existing ? 'admin: update product "' + name + '"' : 'admin: add product "' + name + '"');
    }).then(function () {
      renderProducts();
      renderCategories();
      closeSheet();
      toast(existing ? "تم الحفظ ✓" : "تمت إضافة المنتج ✓");
    }).catch(function (e) {
      err.textContent = humanError(e);
      err.hidden = false;
    }).then(function () {
      state.busy = false;
      btn.disabled = false;
      btn.textContent = "حفظ المنتج";
    });
  }

  function deleteProduct(index) {
    var p = state.products[index];
    if (!p) return;
    if (!confirm('تمسح "' + p.name + '" نهائيًا من الموقع؟')) return;
    var backup = state.products.slice();
    state.products.splice(index, 1);
    toast("بيمسح…");
    saveProducts('admin: delete product "' + p.name + '"').then(function () {
      renderProducts();
      renderCategories();
      closeSheet();
      toast("تم المسح");
    }).catch(function (e) {
      state.products = backup;
      renderProducts();
      toast(humanError(e), true);
    });
  }

  function moveProduct(index, dir) {
    var target = index + dir;
    if (target < 0 || target >= state.products.length) return;
    var arr = state.products;
    var tmp = arr[index]; arr[index] = arr[target]; arr[target] = tmp;
    arr.forEach(function (p, i) { p.order = (i + 1) * 10; });
    renderProducts();
    saveProducts("admin: reorder products").then(function () {
      toast("تم ترتيب المنتجات");
    }).catch(function (e) { toast(humanError(e), true); });
  }

  /* ---------------- categories ---------------- */
  function saveCategories(message) {
    return putJson("content/categories.json", {
      categories: state.categories.map(function (c) { return { name: c.name, description: c.description }; })
    }, message);
  }

  function addCategory(name, description) {
    name = String(name || "").trim();
    if (!name) return;
    if (categoryNames().indexOf(name) !== -1) { toast("القسم موجود بالفعل", true); return; }
    state.categories.push({ name: name, description: String(description || "").trim() });
    renderCategories();
    saveCategories('admin: add category "' + name + '"').then(function () {
      toast("تمت إضافة القسم ✓");
    }).catch(function (e) { toast(humanError(e), true); });
  }

  function renameCategory(index, name, description) {
    var cat = state.categories[index];
    if (!cat) return;
    var oldName = cat.name;
    name = String(name || "").trim();
    if (!name) { toast("اسم القسم فاضي", true); return; }
    cat.name = name;
    cat.description = String(description || "").trim();
    if (oldName !== name) {
      state.products.forEach(function (p) { if (p.category === oldName) p.category = name; });
    }
    state.editingCat = -1;
    renderCategories();
    renderProducts();
    Promise.all([
      saveCategories('admin: update category "' + name + '"'),
      oldName !== name ? saveProducts("admin: move products to category " + name) : Promise.resolve()
    ]).then(function () {
      toast("تم حفظ القسم ✓");
    }).catch(function (e) { toast(humanError(e), true); });
  }

  function deleteCategory(index) {
    var cat = state.categories[index];
    if (!cat) return;
    var used = state.products.filter(function (p) { return p.category === cat.name; }).length;
    if (used) { toast("مش هينفع تمسح قسم فيه " + used + " منتج. غيّر قسم المنتجات الأول.", true); return; }
    if (!confirm('تمسح قسم "' + cat.name + '"؟')) return;
    state.categories.splice(index, 1);
    renderCategories();
    saveCategories('admin: delete category "' + cat.name + '"').then(function () {
      toast("تم المسح");
    }).catch(function (e) { toast(humanError(e), true); });
  }

  function moveCategory(index, dir) {
    var target = index + dir;
    if (target < 0 || target >= state.categories.length) return;
    var arr = state.categories;
    var tmp = arr[index]; arr[index] = arr[target]; arr[target] = tmp;
    renderCategories();
    saveCategories("admin: reorder categories").then(function () { toast("تم الترتيب"); })
      .catch(function (e) { toast(humanError(e), true); });
  }

  /* ---------------- events ---------------- */
  /* ---------------- first run: upload the site into an empty repo ----------------
     The repo starts empty because GitHub's web uploader can't take folders from
     a phone. So this panel reads its own site (the copy you are looking at,
     fetched with relative URLs) and commits every file at once through the
     Git Data API: blobs -> one tree -> one commit -> move the branch. */
  var SITE_FILES = [
    "README.md",
    "admin/admin.css",
    "admin/admin.js",
    "admin/manifest.json",
    "admin/index.html",
    "assets/css/style.css",
    "assets/fonts/cairo-arabic.woff2",
    "assets/fonts/instrument-serif-italic.woff2",
    "assets/fonts/instrument-serif.woff2",
    "assets/fonts/inter-latin.woff2",
    "assets/img/favicon.svg",
    "assets/img/p-candle.svg",
    "assets/img/p-cap.svg",
    "assets/img/p-gift.svg",
    "assets/img/p-hoodie.svg",
    "assets/img/p-mug.svg",
    "assets/img/p-tee.svg",
    "assets/img/p-tote.svg",
    "assets/img/p-watch.svg",
    "assets/img/placeholder.svg",
    "assets/img/uploads/.gitkeep",
    "assets/js/app.js",
    "assets/js/seed.js",
    "content/categories.json",
    "content/products.json",
    "content/settings.json",
    "index.html",
    "netlify.toml"
  ];

  function bootEls() {
    return {
      view: $("#bootView"), card: $("#bootCard"), done: $("#bootDone"),
      btn: $("#bootBtn"), skip: $("#bootSkip"), enter: $("#bootEnter"),
      prog: $("#bootProg"), bar: $("#bootBar"), status: $("#bootStatus"),
      error: $("#bootError"), repo: $("#bootRepo"), count: $("#bootCount"),
      zip: $("#bootZipFact"), see: $("#bootSeeRepo"), doneText: $("#bootDoneText")
    };
  }

  // Only when the repo has no index.html yet (an empty repo, or one where only
  // a zip got uploaded).
  function checkNeedsBootstrap() {
    return gh(repoPath() + "/contents/index.html?ref=" + encodeURIComponent(state.branch))
      .then(function () { return false; })
      .catch(function (e) {
        if (e.status === 404) return true;
        throw e;
      });
  }

  function showBootstrap() {
    var ui = bootEls();
    if (!ui.view) return;
    $("#authView").hidden = true;
    $("#appView").hidden = true;
    ui.view.hidden = false;
    ui.card.hidden = false;
    ui.done.hidden = true;
    ui.repo.textContent = state.owner + "/" + state.repo;
    ui.count.textContent = String(SITE_FILES.length);
    ui.zip.hidden = true;
    ui.prog.hidden = true;
    ui.bar.style.width = "0%";
    ui.error.hidden = true;
    ui.btn.disabled = false;
    ui.btn.textContent = "ارفع الموقع على GitHub";
    window.scrollTo(0, 0);
  }

  function siteFileList() {
    return fetch("../admin/manifest.json", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var list = (j && j.files) || [];
        return list.length ? list : SITE_FILES;
      })
      .catch(function () { return SITE_FILES; });
  }

  function fetchSiteBytes(path) {
    return fetch("../" + path, { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) {
          var err = new Error(path + " — HTTP " + res.status);
          err.sitePath = path;
          err.status = res.status;
          throw err;
        }
        return res.arrayBuffer();
      })
      .then(function (buf) { return new Uint8Array(buf); });
  }

  function getHead() {
    return gh(repoPath() + "/git/ref/heads/" + state.branch)
      .then(function (ref) {
        return gh(repoPath() + "/git/commits/" + ref.object.sha).then(function (c) {
          return { commit: c.sha, tree: c.tree.sha };
        });
      })
      .catch(function (e) {
        if (e.status === 404 || e.status === 409 || e.status === 422) return null;
        throw e;
      });
  }

  // one commit: blobs -> tree -> commit -> branch
  async function bootstrapOneCommit(files, onStep) {
    var head = await getHead();
    var stale = [];
    if (head) {
      try {
        var t = await gh(repoPath() + "/git/trees/" + head.tree);
        stale = (t.tree || [])
          .filter(function (e) { return e.type === "blob" && /\.zip$/i.test(e.path); })
          .map(function (e) { return e.path; });
      } catch (e) {}
    }

    var entries = [];
    for (var i = 0; i < files.length; i++) {
      var bytes = await fetchSiteBytes(files[i]);
      var blob = await gh(repoPath() + "/git/blobs", {
        method: "POST",
        body: { content: b64encodeBytes(bytes), encoding: "base64" }
      });
      entries.push({ path: files[i], mode: "100644", type: "blob", sha: blob.sha });
      onStep(i + 1, files.length, files[i]);
    }
    // drop any zip someone uploaded by hand
    stale.forEach(function (p) {
      entries.push({ path: p, mode: "100644", type: "blob", sha: null });
    });

    var treeBody = { tree: entries };
    if (head) treeBody.base_tree = head.tree;
    var tree = await gh(repoPath() + "/git/trees", { method: "POST", body: treeBody });

    var msg = "site: upload BulletShop (" + files.length + " files)";
    if (stale.length) msg += " · remove " + stale.join(", ");
    var commit = await gh(repoPath() + "/git/commits", {
      method: "POST",
      body: { message: msg, tree: tree.sha, parents: head ? [head.commit] : [] }
    });

    if (head) {
      await gh(repoPath() + "/git/refs/heads/" + state.branch, {
        method: "PATCH", body: { sha: commit.sha, force: false }
      });
    } else {
      await gh(repoPath() + "/git/refs", {
        method: "POST", body: { ref: "refs/heads/" + state.branch, sha: commit.sha }
      });
    }
    return { files: files.length, deleted: stale };
  }

  // plain Contents API, one file per commit — used if the tree API is refused
  async function bootstrapPerFile(files, onStep) {
    for (var i = 0; i < files.length; i++) {
      var bytes = await fetchSiteBytes(files[i]);
      await putBinary(files[i], b64encodeBytes(bytes), "site: upload " + files[i]);
      onStep(i + 1, files.length, files[i]);
    }
    return { files: files.length, deleted: [] };
  }

  async function runBootstrap() {
    var ui = bootEls();
    ui.btn.disabled = true;
    ui.skip.disabled = true;
    ui.btn.textContent = "بيرفع…";
    ui.error.hidden = true;
    ui.prog.hidden = false;
    ui.bar.style.width = "0%";
    ui.status.textContent = "بيفتح الملفات…";

    var onStep = function (done, total, path) {
      ui.bar.style.width = Math.round((done / total) * 100) + "%";
      ui.status.textContent = done + "/" + total + " · " + path;
    };

    try {
      var files = await siteFileList();
      ui.count.textContent = String(files.length);
      var res;
      try {
        res = await bootstrapOneCommit(files, onStep);
      } catch (e) {
        if (e.status === 401 || e.sitePath) throw e;
        res = await bootstrapPerFile(files, onStep);
      }
      ui.card.hidden = true;
      ui.done.hidden = false;
      ui.doneText.textContent = "اترفع " + res.files + " ملف على " + state.owner + "/" + state.repo +
        " في commit واحد" + (res.deleted.length ? "، واتمسح " + res.deleted.join(", ") : "") + ".";
      ui.see.href = "https://github.com/" + state.owner + "/" + state.repo;
      toast("تم رفع الموقع");
      loadAll().catch(function () {});
    } catch (e) {
      ui.prog.hidden = true;
      var msg;
      if (e.sitePath) {
        msg = "مش لاقي ملف على النسخة المستضافة (" + e.sitePath + "). معناها النسخة اللي فاتحها ناقصة — ارفع الـ zip الأخير على الاستضافة وافتح /admin تاني.";
      } else {
        msg = humanError(e);
      }
      ui.error.textContent = msg;
      ui.error.hidden = false;
    } finally {
      ui.btn.disabled = false;
      ui.skip.disabled = false;
      ui.btn.textContent = "جرّب تاني";
    }
  }

  function enterOrBootstrap() {
    return checkNeedsBootstrap().then(function (need) {
      if (need) { showBootstrap(); return false; }
      return loadAll().then(function () { enterApp(); return true; });
    });
  }

  function bind() {
    $("#loginForm").addEventListener("submit", function (e) {
      e.preventDefault();
      login($("#repoInput").value, $("#tokenInput").value.trim());
    });

    $("#passToggle").addEventListener("click", function () {
      var input = $("#tokenInput");
      var show = input.type === "password";
      input.type = show ? "text" : "password";
      this.textContent = show ? "إخفاء" : "إظهار";
    });

    var ui = bootEls();
    if (ui.btn) {
      ui.btn.addEventListener("click", function () { runBootstrap(); });
      ui.skip.addEventListener("click", function () {
        ui.view.hidden = true;
        state.products = []; state.categories = []; state.settings = {};
        enterApp();
      });
      ui.enter.addEventListener("click", function () {
        ui.view.hidden = true;
        loadAll().then(function () { enterApp(); }).catch(function () { enterApp(); });
      });
    }
    $("#logoutBtn").addEventListener("click", function () {
      if (!confirm("تخرج من اللوحة؟ التوكن هيتشال من المتصفح.")) return;
      clearCreds();
      state.token = ""; state.owner = ""; state.repo = "";
      showLogin("");
    });

    $$(".tab").forEach(function (tab) {
      tab.addEventListener("click", function () { setTab(tab.dataset.tab); });
    });

    $("#newProductBtn").addEventListener("click", function () { openProduct(-1); });
    $("#fabNew").addEventListener("click", function () { openProduct(-1); });
    $("#prodSearch").addEventListener("input", renderProducts);

    $("#prodList").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-act]");
      if (!btn) return;
      var idx = Number(btn.dataset.idx);
      var act = btn.dataset.act;
      if (act === "edit") openProduct(idx);
      else if (act === "up") moveProduct(idx, -1);
      else if (act === "down") moveProduct(idx, 1);
    });

    $("#sheetClose").addEventListener("click", closeSheet);
    $("#scrim").addEventListener("click", closeSheet);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !$("#sheet").hidden) closeSheet();
    });

    $("#productForm").addEventListener("submit", function (e) {
      e.preventDefault();
      saveProductFromForm();
    });

    $("#prodDelete").addEventListener("click", function () {
      if (state.editing >= 0) deleteProduct(state.editing);
    });

    $("#imgFile").addEventListener("change", function () { handleImageFile(this.files[0]); });
    $("#imgCam").addEventListener("change", function () { handleImageFile(this.files[0]); });
    $("#imgClear").addEventListener("click", function () {
      state.pendingImage = null;
      var p = state.editing >= 0 ? state.products[state.editing] : null;
      setPreview("", false);
      $("#imgFile").value = "";
      $("#imgCam").value = "";
      if (p) p.image = "";
      $("#imgHint").textContent = "الصورة بتتصغّر وبتتحول webp أوتوماتيك قبل الرفع.";
    });

    $("#catAddForm").addEventListener("submit", function (e) {
      e.preventDefault();
      addCategory($("#newCatName").value, $("#newCatDesc").value);
      $("#newCatName").value = "";
      $("#newCatDesc").value = "";
    });

    $("#catList").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-act]");
      if (!btn) return;
      var idx = Number(btn.dataset.idx);
      var act = btn.dataset.act;
      if (act === "cat-edit") { state.editingCat = idx; renderCategories(); }
      else if (act === "cat-cancel") { state.editingCat = -1; renderCategories(); }
      else if (act === "cat-save") {
        renameCategory(idx, $("#catEditName").value, $("#catEditDesc").value);
      }
      else if (act === "cat-del") deleteCategory(idx);
      else if (act === "cat-up") moveCategory(idx, -1);
      else if (act === "cat-down") moveCategory(idx, 1);
    });

    $("#settingsForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var btn = $("#settingsSave");
      var note = $("#settingsNote");
      var next = readSettings();
      btn.disabled = true;
      note.textContent = "بيحفظ…";
      putJson("content/settings.json", next, "admin: update store settings").then(function () {
        state.settings = next;
        renderAll();
        note.textContent = "تم الحفظ ✓ الموقع هيتحدّث خلال دقيقة.";
        setTimeout(function () { note.textContent = ""; }, 6000);
      }).catch(function (err) {
        note.textContent = "";
        toast(humanError(err), true);
      }).then(function () {
        btn.disabled = false;
      });
    });
  }

  /* ---------------- start ---------------- */
  function start() {
    bind();
    var saved = loadCreds();
    if (!saved) { showLogin(""); return; }
    state.token = saved.token;
    state.owner = saved.owner;
    state.repo = saved.repo;
    state.branch = saved.branch || "main";
    $("#repoInput").value = saved.owner + "/" + saved.repo;
    $("#loginBtn").disabled = true;
    $("#loginBtn").textContent = "بيدخل…";
    gh(repoPath()).then(function (info) {
      state.branch = info.default_branch || state.branch;
      saveCreds();
      return enterOrBootstrap();
    }).then(function () {
    }).catch(function (e) {
      clearCreds();
      state.token = "";
      showLogin(humanError(e));
    }).then(function () {
      $("#loginBtn").disabled = false;
      $("#loginBtn").textContent = "دخول";
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
