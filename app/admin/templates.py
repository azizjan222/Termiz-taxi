"""HTML templates for admin panel (plain Python strings with .format())."""

BOOTSTRAP_CSS = "https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css"
BOOTSTRAP_JS = "https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/js/bootstrap.bundle.min.js"

BASE_HTML = """<!DOCTYPE html>
<html lang="uz">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{title} - Sarix Go Admin</title>
<link rel="stylesheet" href="{bootstrap_css}">
<style>
body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f8f9fa; }}
.sidebar {{ min-height: 100vh; background: #1e2125; box-shadow: 2px 0 8px rgba(0,0,0,0.08); }}
.sidebar a {{ color: #adb5bd; text-decoration: none; padding: 11px 18px; display: flex; align-items: center; justify-content: space-between; font-size: 0.94rem; border-left: 3px solid transparent; transition: all .15s; }}
.sidebar a:hover, .sidebar a.active {{ color: #fff; background: #2c3036; border-left-color: #0d6efd; font-weight: 500; }}
.main-content {{ padding: 20px; background: #f8f9fa; min-height: 100vh; }}
.stat-card {{ border-radius: 12px; padding: 18px; color: #fff; box-shadow: 0 2px 6px rgba(0,0,0,0.08); }}
.logout-button {{ color: #adb5bd; background: transparent; border: 0; padding: 11px 18px; width: 100%; text-align: left; font-size: 0.94rem; }}
.logout-button:hover {{ color: #fff; background: #2c3036; }}
.action-btns {{ display: flex; flex-wrap: wrap; gap: 4px; align-items: center; min-width: 210px; }}
.action-btns .btn {{ padding: 3px 8px; font-size: 0.78rem; white-space: nowrap; }}
.pending-queue-card {{ border: 2px solid #ffc107; border-radius: 12px; background: #fffdf5; box-shadow: 0 3px 10px rgba(255,193,7,0.18); }}
.pending-driver-item {{ background: #fff; border: 1px solid #ffe69c; border-radius: 10px; padding: 12px 14px; }}
.filter-pills {{ display: flex; flex-wrap: wrap; gap: 6px; }}
.filter-pills .btn {{ border-radius: 20px; font-size: 0.84rem; padding: 5px 12px; }}
.live-dot {{ display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #198754; margin-right: 5px; box-shadow: 0 0 0 0 rgba(25,135,84,0.65); animation: livePulse 1.8s infinite; vertical-align: middle; }}
@keyframes livePulse {{ 0% {{ box-shadow: 0 0 0 0 rgba(25,135,84,0.65); }} 70% {{ box-shadow: 0 0 0 7px rgba(25,135,84,0); }} 100% {{ box-shadow: 0 0 0 0 rgba(25,135,84,0); }} }}
.live-presence-bar {{ background: #ffffff; border: 1px solid #d1e7dd; border-left: 4px solid #198754; border-radius: 12px; padding: 12px 16px; box-shadow: 0 2px 8px rgba(16,24,40,0.05); }}
@media (max-width: 767.98px) {{
  .sidebar {{ min-height: auto; }}
  .main-content {{ padding: 12px; }}
  .stat-card {{ padding: 14px; }}
}}
</style>
</head>
<body>
<div class="d-md-none bg-dark text-white d-flex align-items-center justify-content-between px-3 py-2 sticky-top shadow-sm">
  <span class="fw-bold">🚖 Sarix Go Admin</span>
  <button class="btn btn-sm btn-outline-light" type="button" data-bs-toggle="collapse" data-bs-target="#admin-sidebar-nav" aria-expanded="false">☰ Menyu</button>
</div>
<div class="container-fluid">
<div class="row">
<nav class="col-md-2 sidebar p-0 collapse d-md-block" id="admin-sidebar-nav">
<div class="p-3 text-white fw-bold d-none d-md-block border-bottom border-secondary">🚖 Sarix Go Admin</div>
{nav}
<hr class="text-secondary my-2">
<form method="POST" action="/admin/logout" id="logout-form">
<input type="hidden" name="csrf_token" value="{csrf_token}">
<button type="submit" class="logout-button">🚪 Chiqish</button>
</form>
</nav>
<main class="col-md-10 main-content">
{content}
</main>
</div>
</div>
<script src="{bootstrap_js}"></script>
<script>
function adminCookie(name){{
  const prefix=name+'=';
  const part=document.cookie.split(';').map(v=>v.trim()).find(v=>v.startsWith(prefix));
  return part?decodeURIComponent(part.slice(prefix.length)):'';
}}
const originalFetch=window.fetch.bind(window);
window.fetch=function(input,init){{
  const opts=Object.assign({{}},init||{{}});
  const method=String(opts.method||(input instanceof Request?input.method:'GET')).toUpperCase();
  const url=new URL(input instanceof Request?input.url:String(input),window.location.href);
  const sameOrigin=url.origin===window.location.origin;
  if(!['GET','HEAD','OPTIONS'].includes(method)&&sameOrigin){{
    const headers=new Headers(opts.headers||(input instanceof Request?input.headers:undefined));
    headers.set('X-CSRF-Token',adminCookie('admin_csrf'));
    opts.headers=headers;
  }}
  return originalFetch(input,opts).then(function(res){{
    if(res.status===401&&sameOrigin&&url.pathname.indexOf('/admin/')===0){{
      window.location.href='/admin/login';
    }}
    return res;
  }});
}};
document.addEventListener('DOMContentLoaded',()=>{{
  const field=document.querySelector('#logout-form input[name="csrf_token"]');
  const cookie=adminCookie('admin_csrf');
  if(field&&cookie)field.value=cookie;
  // Highlight pending drivers and payments in sidebar navigation
  fetch('/admin/api/stats').then(r=>r.json()).then(st=>{{
    if(!st||st.error)return;
    const drvLink=document.querySelector('.sidebar a[href="/admin/drivers"]');
    if(drvLink&&st.pending_drivers_count>0){{
      let b=drvLink.querySelector('.nav-badge');
      if(!b){{b=document.createElement('span');b.className='badge bg-warning text-dark nav-badge ms-1';drvLink.appendChild(b);}}
      b.textContent=st.pending_drivers_count+' yangi';
    }}
    const payLink=document.querySelector('.sidebar a[href="/admin/payments"]');
    if(payLink&&st.pending_payments_count>0){{
      let b=payLink.querySelector('.nav-badge');
      if(!b){{b=document.createElement('span');b.className='badge bg-danger nav-badge ms-1';payLink.appendChild(b);}}
      b.textContent=st.pending_payments_count;
    }}
  }}).catch(()=>{{}});
}});
function esc(s){{if(s===null||s===undefined)return '';return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/`/g,'&#96;');}}
function fmtDt(v){{
  if(!v)return '';
  const d=new Date(v);
  if(isNaN(d.getTime()))return String(v).replace('T',' ').split('.')[0];
  const p=new Intl.DateTimeFormat('ru-RU',{{timeZone:'Asia/Tashkent',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}}).formatToParts(d);
  const g=t=>(p.find(x=>x.type===t)||{{}}).value||'';
  return `${{g('year')}}-${{g('month')}}-${{g('day')}} ${{g('hour')}}:${{g('minute')}}`;
}}
function fmtNum(n){{return (Number(n)||0).toLocaleString('ru-RU').replace(/\\u00a0/g,' ');}}
function fmtRating(rating,count){{return (count>0&&rating!=null)?Number(rating).toFixed(1):'—';}}
function renderPager(elId,d,onGo){{
  const el=document.getElementById(elId);
  if(!el)return;
  const total=Number(d.total)||0, per=Number(d.per_page)||50, page=Number(d.page)||1;
  const pages=Math.max(1,Math.ceil(total/per));
  if(total===0){{el.innerHTML='';return;}}
  const from=(page-1)*per+1, to=Math.min(page*per,total);
  el.innerHTML=`<div class="d-flex align-items-center gap-2 flex-wrap">
    <button class="btn btn-sm btn-outline-secondary" ${{page<=1?'disabled':''}} data-go="${{page-1}}">‹ Oldingi</button>
    <span class="text-muted small">${{from}}–${{to}} / ${{total}} (${{page}}/${{pages}}-sahifa)</span>
    <button class="btn btn-sm btn-outline-secondary" ${{page>=pages?'disabled':''}} data-go="${{page+1}}">Keyingi ›</button>
  </div>`;
  el.querySelectorAll('button[data-go]').forEach(b=>{{
    b.onclick=()=>onGo(Number(b.getAttribute('data-go')));
  }});
}}
function debounce(fn,ms){{let t;return function(){{clearTimeout(t);t=setTimeout(fn,ms||350);}};}}
function adminError(msg){{
  const main=document.querySelector('.main-content');
  if(!main)return;
  let box=document.getElementById('admin-error-box');
  if(!box){{
    box=document.createElement('div');
    box.id='admin-error-box';
    box.className='alert alert-danger';
    main.prepend(box);
  }}
  box.textContent=msg||'Ma\\'lumotni yuklashda xatolik. Sahifani yangilang.';
}}
</script>
{extra_js}
</body>
</html>"""

LOGIN_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Login - Sarix Go Admin</title>
<link rel="stylesheet" href="{bootstrap_css}">
</head>
<body class="bg-light">
<div class="container">
<div class="row justify-content-center mt-5">
<div class="col-md-4">
<div class="card shadow">
<div class="card-body p-4">
<h4 class="text-center mb-4">Sarix Go Admin</h4>
{error}
<form method="POST" action="/admin/login">
<input type="hidden" name="csrf_token" value="{csrf_token}">
<div class="mb-3">
<label class="form-label">Login</label>
<input type="text" name="username" class="form-control" required autofocus>
</div>
<div class="mb-3">
<label class="form-label">Parol</label>
<input type="password" name="password" class="form-control" required>
</div>
<button type="submit" class="btn btn-primary w-100">Kirish</button>
</form>
</div>
</div>
</div>
</div>
</div>
</body>
</html>"""

DASHBOARD_HTML = """<div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
<h2 class="mb-0">Dashboard</h2>
<div class="d-flex align-items-center gap-2 flex-wrap">
  <span class="badge bg-light text-dark border px-2 py-2"><span class="live-dot"></span>Jonli · <span id="dash-live-clock">--:--:--</span></span>
  <a href="/admin/payments" class="btn btn-outline-success btn-sm">💳 To'lovlar arxivi →</a>
  <a href="/admin/drivers" class="btn btn-outline-primary btn-sm">👨‍✈️ Haydovchilar →</a>
</div>
</div>
<div id="dash-pending-banner"></div>

<!-- Live Driver Online / Offline Presence Panel -->
<div class="live-presence-bar mb-3">
  <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
    <div class="fw-bold text-dark"><span class="live-dot"></span>Haydovchilar jonli holati (har 5 soniyada yangilanadi)</div>
    <div class="small text-muted">Tasdiqlangan faol haydovchilar: <b id="p-ver-total">...</b> ta · Jami bazada: <b id="p-all-total">...</b> ta</div>
  </div>
  <div class="row g-2">
    <div class="col-6 col-md-3">
      <a href="/admin/drivers?filter=online" class="text-decoration-none d-block p-2 rounded bg-success bg-opacity-10 border border-success border-opacity-25">
        <div class="small text-success fw-semibold">🟢 Onlayn yoqilgan</div>
        <div class="fs-4 fw-bold text-success" id="p-online">...</div>
        <div class="small text-muted">Tasdiqlanganlardan</div>
      </a>
    </div>
    <div class="col-6 col-md-3">
      <a href="/admin/drivers?filter=offline" class="text-decoration-none d-block p-2 rounded bg-secondary bg-opacity-10 border border-secondary border-opacity-25">
        <div class="small text-secondary fw-semibold">⚪ Onlayn yoqilmagan</div>
        <div class="fs-4 fw-bold text-dark" id="p-offline">...</div>
        <div class="small text-muted">Tasdiqlangan · Jami: <span id="p-all-offline">...</span></div>
      </a>
    </div>
    <div class="col-6 col-md-3">
      <div class="p-2 rounded bg-info bg-opacity-10 border border-info border-opacity-25">
        <div class="small text-primary fw-semibold">⚡ Ilova ochiq (WS jonli)</div>
        <div class="fs-4 fw-bold text-primary" id="p-ws-live">...</div>
        <div class="small text-muted">Hozir aloqada</div>
      </div>
    </div>
    <div class="col-6 col-md-3">
      <div class="p-2 rounded bg-warning bg-opacity-10 border border-warning border-opacity-25">
        <div class="small text-dark fw-semibold">🔔 Push tayyor (onlayn)</div>
        <div class="fs-4 fw-bold text-dark" id="p-push-ready">...</div>
        <div class="small text-muted">Fonda ham zakas oladi</div>
      </div>
    </div>
  </div>
</div>

<div class="row g-3 mb-3" id="stats-row">
<div class="col-6 col-md-3"><div class="stat-card bg-primary"><h6>Jami haydovchilar</h6><h3 id="s-drivers">...</h3><small id="s-verified-note"></small></div></div>
<div class="col-6 col-md-3"><div class="stat-card bg-warning text-dark"><h6>⏳ Tasdiq kutilmoqda</h6><h3 id="s-pending-drivers">...</h3><small><a href="/admin/drivers?filter=pending" class="text-dark fw-bold text-decoration-underline">Tekshirish →</a></small></div></div>
<div class="col-6 col-md-3"><div class="stat-card bg-success"><h6>Yo'lovchilar</h6><h3 id="s-passengers">...</h3></div></div>
<div class="col-6 col-md-3"><div class="stat-card bg-info"><h6>Jami buyurtmalar</h6><h3 id="s-orders">...</h3></div></div>
</div>
<div class="row g-3 mb-4">
<div class="col-6 col-md-3"><div class="stat-card bg-dark"><h6>🟢 Online / ⚪ Oflayn</h6><h3 id="s-online">...</h3><small id="s-offline-note"></small></div></div>
<div class="col-6 col-md-3"><div class="stat-card bg-primary"><h6>🚕 Faol buyurtmalar</h6><h3 id="s-active">...</h3></div></div>
<div class="col-6 col-md-3"><div class="stat-card bg-secondary"><h6>Bugungi daromad</h6><h3 id="s-rev-today">...</h3></div></div>
<div class="col-6 col-md-3"><div class="stat-card bg-danger"><h6>Oylik daromad</h6><h3 id="s-rev-month">...</h3></div></div>
</div>
<h4 class="mt-4">Top 10 haydovchilar (zakaslar bo'yicha)</h4>
<div class="table-responsive bg-white rounded shadow-sm p-2">
<table class="table table-sm table-striped mb-0" id="top-drivers-table">
<thead><tr><th>#</th><th>Ism</th><th>Telefon</th><th>Zakaslar</th><th>Reyting</th><th>Holat</th></tr></thead>
<tbody></tbody>
</table>
</div>"""

DASHBOARD_JS = """<script>
function loadDashboardStats(silent){
  fetch('/admin/api/stats').then(r=>r.json()).then(d=>{
    if(!d||d.error||d.drivers_count===undefined){if(!silent)adminError(d&&d.error?d.error:'Statistikani yuklab bo\\'lmadi');return;}
    document.getElementById('s-drivers').textContent=fmtNum(d.drivers_count);
    const pendEl=document.getElementById('s-pending-drivers');
    if(pendEl)pendEl.textContent=fmtNum(d.pending_drivers_count||0);
    const verNote=document.getElementById('s-verified-note');
    if(verNote)verNote.textContent='✅ Tasdiqlangan: '+fmtNum(d.verified_drivers_count||0)+' ta';
    document.getElementById('s-passengers').textContent=fmtNum(d.passengers_count);
    document.getElementById('s-orders').textContent=fmtNum(d.orders_count);
    document.getElementById('s-active').textContent=fmtNum(d.active_orders);
    const pr=d.presence||{};
    const onl=pr.verified_online!==undefined?pr.verified_online:(d.online_drivers||0);
    const off=pr.verified_offline!==undefined?pr.verified_offline:(d.offline_drivers||0);
    document.getElementById('s-online').textContent=fmtNum(onl)+' / '+fmtNum(off);
    const offNote=document.getElementById('s-offline-note');
    if(offNote)offNote.textContent='⚡ Jonli: '+fmtNum(pr.live_ws_online||0)+' ta';
    const setTxt=(id,val)=>{const el=document.getElementById(id);if(el)el.textContent=val;};
    setTxt('p-online',fmtNum(onl)+' ta');
    setTxt('p-offline',fmtNum(off)+' ta');
    setTxt('p-all-offline',fmtNum(pr.all_offline||0)+' ta');
    setTxt('p-ws-live',fmtNum(pr.live_ws_online||0)+' ta');
    setTxt('p-push-ready',fmtNum(pr.online_push_ready||0)+' ta');
    setTxt('p-ver-total',fmtNum(pr.verified_active_total||0));
    setTxt('p-all-total',fmtNum(pr.total_drivers||d.drivers_count||0));
    setTxt('dash-live-clock',pr.as_of_local?String(pr.as_of_local).split(' ')[1]||pr.as_of_local:new Date().toLocaleTimeString('ru-RU'));
    document.getElementById('s-rev-today').textContent=fmtNum(d.revenue_today)+" so'm";
    document.getElementById('s-rev-month').textContent=fmtNum(d.revenue_month)+" so'm";
    const banner=document.getElementById('dash-pending-banner');
    if(banner){
      if((d.pending_drivers_count||0)>0){
        banner.innerHTML=`<div class="alert alert-warning d-flex align-items-center justify-content-between flex-wrap gap-2 shadow-sm mb-3">
          <div><strong>🆕 ${d.pending_drivers_count} ta haydovchi hujjatlarini yuborgan va tasdiqlashni kutmoqda!</strong><br>
          <span class="small">Haydovchilar bo'limiga o'tib hujjatlarni ko'ring va «Tasdiqlash» tugmasini bosing.</span></div>
          <a href="/admin/drivers?filter=pending" class="btn btn-warning fw-bold">🔍 Hozir tekshirish →</a>
        </div>`;
      }else{
        banner.innerHTML='';
      }
    }
  }).catch(e=>{console.error(e);if(!silent)adminError('Statistikani yuklab bo\\'lmadi');});
}
function loadTopDrivers(){
  fetch('/admin/api/top-drivers').then(r=>r.json()).then(data=>{
    const tb=document.querySelector('#top-drivers-table tbody');
    tb.innerHTML='';
    if(!(Array.isArray(data)&&data.length))tb.innerHTML='<tr><td colspan="6" class="text-muted">Ma\\'lumot yo\\'q</td></tr>';
    (Array.isArray(data)?data:[]).forEach((d,i)=>{
      const online=d.is_online?'<span class="badge bg-success">🟢 Onlayn</span>':'<span class="badge bg-secondary">⚪ Oflayn</span>';
      const flags=(d.is_blocked?'<span class="badge bg-danger">🚫</span> ':'')+(d.is_verified?'':'<span class="badge bg-warning text-dark">tasdiqlanmagan</span> ');
      tb.innerHTML+=`<tr><td>${i+1}</td><td><a href="/admin/drivers?driver_id=${d.id}" class="text-decoration-none">${flags}${esc((d.first_name||'')+' '+(d.last_name||''))}</a></td><td>${esc(d.phone||'')}</td><td>${fmtNum(d.total_orders)}</td><td>${fmtRating(d.rating,d.rating_count)}</td><td>${online}</td></tr>`;
    });
  }).catch(e=>{console.error(e);adminError('Top haydovchilarni yuklab bo\\'lmadi');});
}
loadDashboardStats(false);
loadTopDrivers();
setInterval(()=>{if(document.visibilityState==='visible')loadDashboardStats(true);},5000);
</script>"""

STATISTICS_HTML = """<h2>📊 Statistika</h2>
<p class="text-muted">Foydalanuvchilar o'sishi, faollik va hududlar bo'yicha tahlil</p>

<h5 class="mt-3">🆕 Yangi foydalanuvchilar (yo'lovchilar) — ro'yxatdan o'tganlar</h5>
<div class="row g-3 mb-3">
<div class="col-md-3"><div class="stat-card bg-primary"><h6>So'nggi 24 soat</h6><h3 id="nu-day">...</h3></div></div>
<div class="col-md-3"><div class="stat-card bg-info"><h6>So'nggi 7 kun</h6><h3 id="nu-week">...</h3></div></div>
<div class="col-md-3"><div class="stat-card bg-success"><h6>So'nggi 30 kun</h6><h3 id="nu-month">...</h3></div></div>
<div class="col-md-3"><div class="stat-card bg-dark"><h6>So'nggi 1 yil</h6><h3 id="nu-year">...</h3></div></div>
</div>
<p class="text-muted small">Jami yo'lovchilar: <b id="nu-total">...</b> · Jami haydovchilar: <b id="nd-total">...</b></p>

<h5 class="mt-4">🔥 Faol foydalanuvchilar — ilovadan haqiqatda foydalanganlar</h5>
<div class="row g-3 mb-3">
<div class="col-md-3"><div class="stat-card bg-primary"><h6>Kunlik faol (DAU)</h6><h3 id="au-day">...</h3><small>so'nggi 24 soat</small></div></div>
<div class="col-md-3"><div class="stat-card bg-info"><h6>Haftalik faol (WAU)</h6><h3 id="au-week">...</h3><small>so'nggi 7 kun</small></div></div>
<div class="col-md-3"><div class="stat-card bg-success"><h6>Oylik faol (MAU)</h6><h3 id="au-month">...</h3><small>so'nggi 30 kun</small></div></div>
<div class="col-md-3"><div class="stat-card bg-dark"><h6>Yillik faol</h6><h3 id="au-year">...</h3><small>so'nggi 1 yil</small></div></div>
</div>
<p class="text-muted small">Faol haydovchilar — kunlik: <b id="ad-day">...</b> · haftalik: <b id="ad-week">...</b> · oylik: <b id="ad-month">...</b></p>

<div class="row">
<div class="col-md-8">
<div class="card mb-3"><div class="card-body">
<h6>📈 Kunlik yangi foydalanuvchilar (so'nggi 30 kun)</h6>
<canvas id="chart-daily" height="110"></canvas>
</div></div>
</div>
<div class="col-md-4">
<div class="card mb-3"><div class="card-body">
<h6>🧩 Buyurtma holatlari</h6>
<canvas id="chart-status" height="220"></canvas>
</div></div>
</div>
</div>

<div class="row">
<div class="col-md-6">
<div class="card mb-3"><div class="card-body">
<h6>📅 Oylik o'sish (so'nggi 12 oy)</h6>
<canvas id="chart-monthly" height="170"></canvas>
</div></div>
</div>
<div class="col-md-6">
<div class="card mb-3"><div class="card-body">
<h6>🕐 Faollik soatlari — qaysi soatda ko'p buyurtma berilgan</h6>
<canvas id="chart-hours" height="170"></canvas>
</div></div>
</div>
</div>

<div class="row">
<div class="col-md-6">
<div class="card mb-3"><div class="card-body">
<h6>🗓️ Hafta kunlari bo'yicha faollik — eng band kun</h6>
<canvas id="chart-weekday" height="170"></canvas>
</div></div>
</div>
<div class="col-md-6">
<div class="card mb-3"><div class="card-body">
<h6>💎 Mijozlar sodiqligi</h6>
<canvas id="chart-loyalty" height="170"></canvas>
<p class="text-muted small mt-2 mb-0">Takroriy mijozlar = bir martadan ko'p buyurtma berganlar. Bu ko'rsatkich qanchalik yuqori bo'lsa, ilova shunchalik "yopishqoq" (sodiqlik kuchli).</p>
</div></div>
</div>
</div>

<h5 class="mt-2">💰 Moliyaviy va sodiqlik ko'rsatkichlari</h5>
<div class="row g-3 mb-4">
<div class="col-md-3"><div class="stat-card bg-success"><h6>Umumiy aylanma (GMV)</h6><h3 id="fin-gmv">...</h3><small>yakunlangan buyurtmalar</small></div></div>
<div class="col-md-3"><div class="stat-card bg-primary"><h6>O'rtacha buyurtma summasi</h6><h3 id="fin-aov">...</h3><small>so'm</small></div></div>
<div class="col-md-3"><div class="stat-card bg-info"><h6>Takroriy mijozlar</h6><h3 id="fin-repeat">...</h3><small id="fin-repeat-rate"></small></div></div>
<div class="col-md-3"><div class="stat-card bg-dark"><h6>Jami unikal mijozlar</h6><h3 id="fin-distinct">...</h3><small>buyurtma berganlar</small></div></div>
</div>

<div class="row">
<div class="col-md-6">
<div class="card mb-3"><div class="card-body">
<h6>🏙️ Eng faol tumanlar/shaharlar (jo'nash joyi bo'yicha)</h6>
<canvas id="chart-districts" height="200"></canvas>
<table class="table table-sm mt-3" id="districts-table"><thead><tr><th>#</th><th>Tuman / Shahar</th><th>Buyurtmalar</th></tr></thead><tbody></tbody></table>
</div></div>
</div>
<div class="col-md-6">
<div class="card mb-3"><div class="card-body">
<h6>🛣️ Top yo'nalishlar</h6>
<table class="table table-sm" id="routes-stat-table"><thead><tr><th>#</th><th>Yo'nalish</th><th>Soni</th></tr></thead><tbody></tbody></table>
<h6 class="mt-3">🚕 Xizmat turlari</h6>
<canvas id="chart-services" height="140"></canvas>
</div></div>
</div>
</div>

<div class="row g-3 mb-4">
<div class="col-md-3"><div class="stat-card bg-success"><h6>Yakunlangan buyurtmalar</h6><h3 id="sum-completed">...</h3><small id="sum-completion-rate"></small></div></div>
<div class="col-md-3"><div class="stat-card bg-danger"><h6>Bekor qilingan</h6><h3 id="sum-cancelled">...</h3><small id="sum-cancel-rate"></small></div></div>
<div class="col-md-3"><div class="stat-card bg-warning"><h6>O'rtacha haydovchi reytingi</h6><h3 id="sum-rating">...</h3><small id="sum-rating-note">5 yulduzdan</small></div></div>
<div class="col-md-3"><div class="stat-card bg-secondary"><h6>Yangi haydovchilar (30 kun)</h6><h3 id="sum-new-drivers">...</h3></div></div>
</div>"""

STATISTICS_JS = """<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
<script>
const _fmt=n=>(Number(n)||0).toLocaleString();
const STATUS_LABELS={completed:'Yakunlangan',cancelled:'Bekor qilingan',new:'Yangi',accepted:'Qabul qilingan',in_progress:'Jarayonda',expired:'Muddati o\\'tgan',unknown:'Nomalum'};
const SERVICE_LABELS={taxi:'Taksi',parcel:'Pochta',full_car:'To\\'liq mashina'};
const PALETTE=['#0d6efd','#198754','#dc3545','#ffc107','#0dcaf0','#6610f2','#fd7e14','#20c997','#6c757d','#d63384'];
let _charts={};
function _mkChart(id,cfg){
  const el=document.getElementById(id);
  if(!el||typeof Chart==='undefined')return;
  if(_charts[id])_charts[id].destroy();
  _charts[id]=new Chart(el,cfg);
}
fetch('/admin/api/statistics').then(r=>r.json()).then(d=>{
  // Guard the shape before touching nested fields: on an error payload the very first
  // `d.new_users.day` threw, every card stayed on "..." and the only trace was in the
  // browser console.
  if(!d||d.error||!d.new_users){adminError(d&&d.error?d.error:'Statistikani yuklab bo\\'lmadi');return;}
  // ----- New users cards -----
  document.getElementById('nu-day').textContent=_fmt(d.new_users.day);
  document.getElementById('nu-week').textContent=_fmt(d.new_users.week);
  document.getElementById('nu-month').textContent=_fmt(d.new_users.month);
  document.getElementById('nu-year').textContent=_fmt(d.new_users.year);
  document.getElementById('nu-total').textContent=_fmt(d.new_users.total);
  document.getElementById('nd-total').textContent=_fmt(d.new_drivers.total);
  // ----- Active users cards -----
  document.getElementById('au-day').textContent=_fmt(d.active.dau);
  document.getElementById('au-week').textContent=_fmt(d.active.wau);
  document.getElementById('au-month').textContent=_fmt(d.active.mau);
  document.getElementById('au-year').textContent=_fmt(d.active.yau);
  document.getElementById('ad-day').textContent=_fmt(d.active.driver_dau);
  document.getElementById('ad-week').textContent=_fmt(d.active.driver_wau);
  document.getElementById('ad-month').textContent=_fmt(d.active.driver_mau);
  // ----- Summary cards -----
  document.getElementById('sum-completed').textContent=_fmt(d.completed_orders);
  document.getElementById('sum-completion-rate').textContent='Konversiya: '+(d.completion_rate??0)+'%';
  document.getElementById('sum-cancelled').textContent=_fmt(d.cancelled_orders);
  document.getElementById('sum-cancel-rate').textContent=(d.cancellation_rate??0)+'% bekor';
  // Averaged over rated drivers only — the old number averaged the 5.0 default too.
  document.getElementById('sum-rating').textContent=d.rated_drivers>0?Number(d.avg_driver_rating||0).toFixed(2):'—';
  const ratedNote=document.getElementById('sum-rating-note');
  if(ratedNote)ratedNote.textContent=d.rated_drivers>0?(_fmt(d.rated_drivers)+' ta baholangan haydovchi'):'hali baholanmagan';
  document.getElementById('sum-new-drivers').textContent=_fmt(d.new_drivers.month);

  // ----- Daily new users (line) -----
  // `||[]` on every series: a partial payload used to throw here and leave the rest of
  // the page frozen on "...".
  d.daily_new_users=d.daily_new_users||[];d.monthly_new_users=d.monthly_new_users||[];d.orders_by_hour=d.orders_by_hour||[];
  _mkChart('chart-daily',{type:'line',data:{labels:d.daily_new_users.map(x=>String(x.date||'').slice(5)),datasets:[{label:'Yangi foydalanuvchilar',data:d.daily_new_users.map(x=>x.count),borderColor:'#0d6efd',backgroundColor:'rgba(13,110,253,.15)',fill:true,tension:.3,pointRadius:2}]},options:{plugins:{legend:{display:false}},scales:{y:{beginAtZero:true,ticks:{precision:0}}}}});

  // ----- Monthly growth (bar) -----
  _mkChart('chart-monthly',{type:'bar',data:{labels:d.monthly_new_users.map(x=>x.month),datasets:[{label:'Yangi foydalanuvchilar',data:d.monthly_new_users.map(x=>x.count),backgroundColor:'#198754'}]},options:{plugins:{legend:{display:false}},scales:{y:{beginAtZero:true,ticks:{precision:0}}}}});

  // ----- Hours (bar) -----
  _mkChart('chart-hours',{type:'bar',data:{labels:d.orders_by_hour.map(x=>x.hour+':00'),datasets:[{label:'Buyurtmalar',data:d.orders_by_hour.map(x=>x.count),backgroundColor:'#fd7e14'}]},options:{plugins:{legend:{display:false}},scales:{y:{beginAtZero:true,ticks:{precision:0}}}}});

  // ----- Weekday activity (bar) -----
  _mkChart('chart-weekday',{type:'bar',data:{labels:(d.orders_by_weekday||[]).map(x=>x.day),datasets:[{label:'Buyurtmalar',data:(d.orders_by_weekday||[]).map(x=>x.count),backgroundColor:'#20c997'}]},options:{plugins:{legend:{display:false}},scales:{y:{beginAtZero:true,ticks:{precision:0}}}}});

  // ----- Loyalty (doughnut: repeat vs one-time) -----
  _mkChart('chart-loyalty',{type:'doughnut',data:{labels:['Takroriy mijozlar','Bir martalik'],datasets:[{data:[d.repeat_customers||0,d.one_time_customers||0],backgroundColor:['#198754','#adb5bd']}]},options:{plugins:{legend:{position:'bottom'}}}});

  // ----- Financial / loyalty cards -----
  document.getElementById('fin-gmv').textContent=_fmt(d.total_gmv)+" so'm";
  document.getElementById('fin-aov').textContent=_fmt(d.avg_order_value);
  document.getElementById('fin-repeat').textContent=_fmt(d.repeat_customers);
  document.getElementById('fin-repeat-rate').textContent='Sodiqlik: '+(d.repeat_rate||0)+'%';
  document.getElementById('fin-distinct').textContent=_fmt(d.distinct_customers);

  // ----- Status (doughnut) -----
  const stK=Object.keys(d.order_status||{});
  _mkChart('chart-status',{type:'doughnut',data:{labels:stK.map(k=>STATUS_LABELS[k]||k),datasets:[{data:stK.map(k=>d.order_status[k]),backgroundColor:PALETTE}]},options:{plugins:{legend:{position:'bottom'}}}});

  // ----- Services (doughnut) -----
  const svK=Object.keys(d.service_types||{});
  _mkChart('chart-services',{type:'doughnut',data:{labels:svK.map(k=>SERVICE_LABELS[k]||k),datasets:[{data:svK.map(k=>d.service_types[k]),backgroundColor:PALETTE}]},options:{plugins:{legend:{position:'bottom'}}}});

  // ----- Districts (horizontal bar + table) -----
  d.districts=d.districts||[];d.top_routes=d.top_routes||[];
  _mkChart('chart-districts',{type:'bar',data:{labels:d.districts.map(x=>x.name),datasets:[{label:'Buyurtmalar',data:d.districts.map(x=>x.count),backgroundColor:'#6610f2'}]},options:{indexAxis:'y',plugins:{legend:{display:false}},scales:{x:{beginAtZero:true,ticks:{precision:0}}}}});
  const dtb=document.querySelector('#districts-table tbody');dtb.innerHTML='';
  if(!d.districts.length)dtb.innerHTML='<tr><td colspan="3" class="text-muted">Hozircha ma\\'lumot yo\\'q</td></tr>';
  d.districts.forEach((x,i)=>{dtb.innerHTML+=`<tr><td>${i+1}</td><td>${esc(x.name)}</td><td>${_fmt(x.count)}</td></tr>`;});

  // ----- Top routes (table) -----
  const rtb=document.querySelector('#routes-stat-table tbody');rtb.innerHTML='';
  if(!d.top_routes.length)rtb.innerHTML='<tr><td colspan="3" class="text-muted">Hozircha ma\\'lumot yo\\'q</td></tr>';
  d.top_routes.forEach((x,i)=>{rtb.innerHTML+=`<tr><td>${i+1}</td><td>${esc(x.route)}</td><td>${_fmt(x.count)}</td></tr>`;});
}).catch(e=>{console.error(e);adminError('Statistikani yuklab bo\\'lmadi');});
</script>"""

DRIVERS_HTML = """<div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
<h2 class="mb-0">Haydovchilar</h2>
<div class="d-flex gap-2">
  <button class="btn btn-outline-secondary btn-sm" type="button" onclick="loadDrivers()">🔄 Yangilash</button>
  <button class="btn btn-primary btn-sm" type="button" data-bs-toggle="collapse" data-bs-target="#new-driver-form">➕ Yangi haydovchi qo'shish</button>
</div>
</div>

<!-- Prominent Pending Verification Queue -->
<div id="pending-drivers-box" class="mb-3" style="display:none"></div>

<div class="collapse mb-3" id="new-driver-form">
<div class="card card-body shadow-sm">
<h5>Yangi haydovchi qo'shish</h5>
<div class="row g-2">
<div class="col-md-3"><input class="form-control" id="nd-phone" placeholder="Telefon * (+998...)"></div>
<div class="col-md-3"><input class="form-control" id="nd-first" placeholder="Ism"></div>
<div class="col-md-3"><input class="form-control" id="nd-last" placeholder="Familiya"></div>
<div class="col-md-3"><input class="form-control" id="nd-pinfl" placeholder="JSHSHIR (14 raqam)"></div>
<div class="col-md-3"><input class="form-control" id="nd-carnum" placeholder="Mashina raqami"></div>
<div class="col-md-3"><input class="form-control" id="nd-model" placeholder="Modeli" list="car-models-list"></div>
<div class="col-md-3"><input class="form-control" id="nd-year" placeholder="Yili (masalan 2022)"></div>
<div class="col-md-3"><input class="form-control" id="nd-tgid" placeholder="Telegram ID (ixtiyoriy)"></div>
</div>
<datalist id="car-models-list"></datalist>
<div class="mt-2">
<button class="btn btn-success" onclick="createDriver()">Saqlash</button>
<span class="ms-2" id="nd-result"></span>
</div>
<small class="text-muted mt-1">Haydovchi <b>hujjat yubormagan</b> holatida yaratiladi. U ilovada hujjatlarni yuklagach "Kutilmoqda" navbatiga chiqadi.</small>
</div>
</div>

<!-- Live Online/Offline Summary Bar -->
<div class="live-presence-bar mb-3">
  <div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
    <div class="d-flex align-items-center flex-wrap gap-3">
      <button type="button" class="btn btn-sm btn-success fw-semibold" onclick="setDriverFilter('online')">
        🟢 Onlayn yoqilgan: <span id="live-online">0</span> ta
      </button>
      <button type="button" class="btn btn-sm btn-outline-secondary fw-semibold" onclick="setDriverFilter('offline')">
        ⚪ Onlayn yoqilmagan (tasdiqlangan): <span id="live-offline">0</span> ta
      </button>
      <span class="small text-muted">
        ⚡ Ilova ochiq (jonli): <b class="text-primary" id="live-ws">0</b> ta
        · 🔔 Push tayyor: <b id="live-push">0</b> ta
        · Jami bazada oflayn: <b id="live-offline-all">0</b> ta
      </span>
    </div>
    <div class="d-flex align-items-center gap-2">
      <span class="small text-muted"><span class="live-dot"></span>Jonli (5s) · <span id="drv-live-clock">--:--:--</span></span>
      <button type="button" class="btn btn-sm btn-outline-dark py-0 px-2" id="live-pause-btn" onclick="toggleDriversLive()">⏸ To'xtatish</button>
    </div>
  </div>
</div>

<!-- Quick Filter Pills -->
<div class="filter-pills mb-3" id="driver-filter-pills">
  <button type="button" class="btn btn-dark" data-filt="all" onclick="setDriverFilter('all')">Barchasi <span class="badge bg-secondary ms-1" id="cnt-all">0</span></button>
  <button type="button" class="btn btn-outline-warning text-dark fw-semibold" data-filt="pending" onclick="setDriverFilter('pending')">⏳ Tasdiq kutilmoqda <span class="badge bg-warning text-dark ms-1" id="cnt-pending">0</span></button>
  <button type="button" class="btn btn-outline-success" data-filt="verified" onclick="setDriverFilter('verified')">✅ Tasdiqlangan <span class="badge bg-success ms-1" id="cnt-verified">0</span></button>
  <button type="button" class="btn btn-outline-info text-dark fw-semibold" data-filt="online" onclick="setDriverFilter('online')">🟢 Onlayn yoqilgan <span class="badge bg-success ms-1" id="cnt-online">0</span></button>
  <button type="button" class="btn btn-outline-secondary fw-semibold" data-filt="offline" onclick="setDriverFilter('offline')">⚪ Oflayn (yoqilmagan) <span class="badge bg-secondary ms-1" id="cnt-offline">0</span></button>
  <button type="button" class="btn btn-outline-primary" data-filt="has_car" onclick="setDriverFilter('has_car')">🚗 Mashinasi bor <span class="badge bg-primary ms-1" id="cnt-has_car">0</span></button>
  <button type="button" class="btn btn-outline-secondary" data-filt="nodocs" onclick="setDriverFilter('nodocs')">📝 Hujjat yubormagan <span class="badge bg-secondary ms-1" id="cnt-nodocs">0</span></button>
  <button type="button" class="btn btn-outline-danger" data-filt="blocked" onclick="setDriverFilter('blocked')">🚫 Bloklangan <span class="badge bg-danger ms-1" id="cnt-blocked">0</span></button>
</div>

<div class="card card-body shadow-sm mb-3 py-2 px-3">
<div class="row g-2 align-items-center">
<div class="col-12 col-md-6">
  <div class="input-group input-group-sm">
    <span class="input-group-text bg-light">🔎</span>
    <input type="text" class="form-control" id="driver-search" placeholder="ID (masalan: 64 yoki 4), ism, telefon yoki mashina raqami...">
    <button class="btn btn-outline-secondary" type="button" onclick="clearDriverSearch()">✕</button>
  </div>
</div>
<div class="col-8 col-md-4">
  <select class="form-select form-select-sm" id="driver-filter" onchange="reloadDrivers()">
    <option value="all">Saralash: Muhimlar va yangilar yuqorida (Barchasi)</option>
    <option value="pending">⏳ Tasdiq kutilmoqda (hujjat yuborgan)</option>
    <option value="verified">✅ Tasdiqlangan haydovchilar</option>
    <option value="online">🟢 Onlayn yoqilgan (tasdiqlangan)</option>
    <option value="offline">⚪ Onlayn yoqilmagan (tasdiqlangan)</option>
    <option value="offline_all">⚪ Barcha oflayn haydovchilar (hammasi)</option>
    <option value="has_car">🚗 Mashina ma'lumoti borlar</option>
    <option value="nodocs">📝 Hujjat yubormaganlar</option>
    <option value="blocked">🚫 Bloklanganlar</option>
  </select>
</div>
<div class="col-4 col-md-2 text-end">
  <span class="badge bg-dark" id="driver-count">0 ta</span>
</div>
</div>
</div>

<div class="table-responsive bg-white rounded shadow-sm">
<table class="table table-hover align-middle table-sm mb-0" id="drivers-table">
<thead class="table-light"><tr><th>ID</th><th>Haydovchi</th><th>Telefon</th><th>Mashina</th><th>Raqam</th><th>Hujjatlar</th><th>Balans / Zakas</th><th>Holat</th><th>Amallar</th></tr></thead>
<tbody></tbody>
</table>
</div>
<div id="drivers-pager" class="mt-3"></div>

<!-- Driver details modal -->
<div class="modal fade" id="driver-detail-modal" tabindex="-1">
<div class="modal-dialog modal-lg modal-dialog-scrollable">
<div class="modal-content">
<div class="modal-header"><h5 class="modal-title">Haydovchi ma'lumotlari va hujjatlari</h5>
<button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>
<div class="modal-body" id="driver-detail-body">Yuklanmoqda...</div>
</div>
</div>
</div>
<!-- Driver edit modal -->
<div class="modal fade" id="driver-edit-modal" tabindex="-1">
<div class="modal-dialog modal-lg">
<div class="modal-content">
<div class="modal-header"><h5 class="modal-title">Ma'lumotni tahrirlash</h5>
<button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>
<div class="modal-body" id="driver-edit-body">Yuklanmoqda...</div>
<div class="modal-footer">
<div id="driver-edit-result" class="me-auto"></div>
<button class="btn btn-primary" onclick="saveDriverEdit()">Saqlash</button>
</div>
</div>
</div>
</div>"""

DRIVERS_JS = """<script>
let allDrivers=[];
let pendingDrivers=[];
let driverPage=1;

function setDriverFilter(val){
  const sel=document.getElementById('driver-filter');
  if(sel)sel.value=val;
  syncFilterPills(val);
  loadDrivers(1);
}
function syncFilterPills(val){
  document.querySelectorAll('#driver-filter-pills button[data-filt]').forEach(btn=>{
    const f=btn.getAttribute('data-filt');
    const active=(f===val);
    btn.classList.toggle('active',active);
    if(f==='all'){btn.className=active?'btn btn-dark':'btn btn-outline-dark';}
    else if(f==='pending'){btn.className=active?'btn btn-warning text-dark fw-bold':'btn btn-outline-warning text-dark fw-semibold';}
    else if(f==='verified'){btn.className=active?'btn btn-success':'btn btn-outline-success';}
    else if(f==='has_car'){btn.className=active?'btn btn-primary':'btn btn-outline-primary';}
    else if(f==='online'){btn.className=active?'btn btn-success fw-semibold':'btn btn-outline-info text-dark fw-semibold';}
    else if(f==='offline'){btn.className=active?'btn btn-secondary fw-semibold':'btn btn-outline-secondary fw-semibold';}
    else if(f==='nodocs'){btn.className=active?'btn btn-secondary':'btn btn-outline-secondary';}
    else if(f==='blocked'){btn.className=active?'btn btn-danger':'btn btn-outline-danger';}
  });
}
function clearDriverSearch(){
  const qEl=document.getElementById('driver-search');
  if(qEl){qEl.value='';reloadDrivers();}
}
function docBadgesHtml(d){
  const docs=[
    ['Guv.old',d.has_license],
    ['Guv.orqa',d.has_license_back],
    ['Tex.old',d.has_tech_passport],
    ['Tex.orqa',d.has_tech_passport_back],
    ['Mashina',d.has_car_photo]
  ];
  const uploadedCount=docs.filter(x=>x[1]).length;
  if(uploadedCount===0)return '<span class="text-muted small">Yuklanmagan (0/5)</span>';
  const badgeCls=uploadedCount>=4?'bg-success':'bg-warning text-dark';
  return `<span class="badge ${badgeCls}" title="${docs.map(x=>x[0]+': '+(x[1]?'Bor':'Yo\\'q')).join(', ')}">📎 ${uploadedCount}/5 rasm</span>`;
}
function renderPendingQueue(){
  const box=document.getElementById('pending-drivers-box');
  if(!box)return;
  if(!Array.isArray(pendingDrivers)||!pendingDrivers.length){
    box.style.display='none';
    box.innerHTML='';
    return;
  }
  box.style.display='block';
  const cards=pendingDrivers.map(d=>{
    const fullName=((d.first_name||'')+' '+(d.last_name||'')).trim()||('Haydovchi #'+d.id);
    const carInfo=[d.car_model,d.car_number,d.car_year].filter(Boolean).join(' · ')||'Mashina kiritilmagan';
    return `<div class="pending-driver-item mb-2 d-flex justify-content-between align-items-center flex-wrap gap-2">
      <div>
        <div class="fw-bold">
          <span class="badge bg-dark me-1">ID: ${d.id}</span>
          ${esc(fullName)}
          <span class="badge bg-warning text-dark ms-1">⏳ Hujjatlar tekshiruvda</span>
          ${docBadgesHtml(d)}
        </div>
        <div class="small text-muted mt-1">
          📞 <b>${esc(d.phone||'')}</b> ${d.contact_phone&&d.contact_phone!==d.phone?'('+esc(d.contact_phone)+')':''}
          · 🚗 <b>${esc(carInfo)}</b>
          ${d.telegram_id?` · TG: <code>${esc(d.telegram_id)}</code>`:''}
        </div>
      </div>
      <div class="action-btns">
        <button class="btn btn-sm btn-primary fw-semibold" onclick="showDriver(${d.id})">🔍 Hujjatlarni ko'rish</button>
        <button class="btn btn-sm btn-success fw-semibold" onclick="verifyDriver(${d.id})">✅ Tasdiqlash</button>
        <button class="btn btn-sm btn-danger" onclick="rejectDriver(${d.id})">❌ Rad etish</button>
        <a class="btn btn-sm btn-outline-secondary" href="/admin/api/drivers/${d.id}/pdf" target="_blank" rel="noopener">📄 PDF</a>
      </div>
    </div>`;
  }).join('');
  box.innerHTML=`<div class="pending-queue-card p-3">
    <div class="d-flex justify-content-between align-items-center mb-2 flex-wrap gap-1">
      <h5 class="mb-0 text-dark">⏳ Tasdiqlash kutilayotgan yangi haydovchilar (${pendingDrivers.length} ta)</h5>
      <span class="small text-muted">Telegram botga kelgan yangi hujjatlar shu yerda chiqadi</span>
    </div>
    ${cards}
  </div>`;
}
let driversLiveEnabled=true;
function toggleDriversLive(){
  driversLiveEnabled=!driversLiveEnabled;
  const btn=document.getElementById('live-pause-btn');
  if(btn)btn.textContent=driversLiveEnabled?'⏸ To\\'xtatish':'▶ Davom ettirish';
  if(driversLiveEnabled)loadDrivers(driverPage,true);
}
function loadDrivers(page,silent){
  driverPage=page||driverPage;
  const f=document.getElementById('driver-filter').value;
  syncFilterPills(f);
  const qEl=document.getElementById('driver-search');
  const q=qEl?qEl.value.trim():'';
  fetch('/admin/api/drivers?page='+driverPage+'&filter='+encodeURIComponent(f)+'&q='+encodeURIComponent(q))
  .then(r=>r.json()).then(d=>{
    if(!d||d.error||!Array.isArray(d.items)){if(!silent)adminError(d&&d.error?d.error:'Haydovchilarni yuklab bo\\'lmadi');return;}
    allDrivers=d.items;
    pendingDrivers=Array.isArray(d.pending_items)?d.pending_items:[];
    if(d.counts){
      ['all','pending','verified','has_car','online','offline','nodocs','blocked'].forEach(k=>{
        const el=document.getElementById('cnt-'+k);
        if(el&&d.counts[k]!==undefined)el.textContent=fmtNum(d.counts[k]);
      });
    }
    if(d.presence){
      const pr=d.presence;
      const setT=(id,v)=>{const el=document.getElementById(id);if(el)el.textContent=v;};
      setT('live-online',fmtNum(pr.verified_online||0));
      setT('live-offline',fmtNum(pr.verified_offline||0));
      setT('live-ws',fmtNum(pr.live_ws_online||0));
      setT('live-push',fmtNum(pr.online_push_ready||0));
      setT('live-offline-all',fmtNum(pr.all_offline||0));
      setT('drv-live-clock',pr.as_of_local?String(pr.as_of_local).split(' ')[1]||pr.as_of_local:new Date().toLocaleTimeString('ru-RU'));
    }
    document.getElementById('driver-count').textContent=fmtNum(d.total)+' ta';
    renderPendingQueue();
    renderDrivers();
    renderPager('drivers-pager',d,loadDrivers);
  }).catch(()=>{if(!silent)adminError('Haydovchilarni yuklab bo\\'lmadi');});
}
function reloadDrivers(){loadDrivers(1);}
function imgFallback(el){
  el.style.display='none';
  const note=document.createElement('div');
  note.className='text-danger small';
  note.textContent='Rasm yuklanmadi';
  el.parentNode.appendChild(note);
}
fetch('/api/car-models').then(r=>r.json()).then(d=>{
  const dl=document.getElementById('car-models-list');
  if(dl&&d&&Array.isArray(d.models)){dl.innerHTML=d.models.map(m=>`<option value="${esc(m)}">`).join('');}
}).catch(()=>{});
function renderDrivers(){
  const tb=document.querySelector('#drivers-table tbody');
  const data=allDrivers;
  tb.innerHTML='';
  if(!data.length){
    tb.innerHTML='<tr><td colspan="9" class="text-muted text-center py-4">Haydovchi topilmadi</td></tr>';
    return;
  }
  data.forEach(d=>{
    const isPending=!d.is_verified&&d.documents_submitted;
    const rowClass=isPending?'table-warning':'';
    const status=d.is_verified?'<span class="badge bg-success">✅ Tasdiqlangan</span>':
      (d.documents_submitted?'<span class="badge bg-warning text-dark">⏳ Kutilmoqda</span>':'<span class="badge bg-secondary">Hujjat yo\\'q</span>');
    const online=d.is_online
      ? ('<span class="badge bg-success">🟢 Onlayn</span>' + (d.ws_connected?' <span class="badge bg-info text-dark" title="Ilova hozir ochiq va serverga ulangan">⚡ Jonli</span>':''))
      : '<span class="badge bg-light text-secondary border">⚪ Oflayn</span>';
    const fullName=((d.first_name||'')+' '+(d.last_name||'')).trim()||'—';
    const carModel=d.car_model?`${esc(d.car_model)}${d.car_year?' ('+esc(d.car_year)+')':''}`:'<span class="text-muted">-</span>';
    const carNum=d.car_number?`<span class="badge bg-light text-dark border font-monospace">${esc(d.car_number)}</span>`:'<span class="text-muted">-</span>';
    tb.innerHTML+=`<tr class="${rowClass}">
      <td><span class="fw-bold">#${d.id}</span></td>
      <td>
        <div class="fw-semibold"><a href="javascript:void(0)" onclick="showDriver(${d.id})" class="text-decoration-none text-dark">${esc(fullName)}</a></div>
        ${d.is_blocked?'<span class="badge bg-danger">🚫 Bloklangan</span>':''}
        ${d.telegram_id?`<div class="text-muted" style="font-size:0.74rem">TG: ${esc(d.telegram_id)}</div>`:''}
      </td>
      <td>
        <div>${esc(d.phone||'')}</div>
        ${d.contact_phone&&d.contact_phone!==d.phone?`<div class="small text-muted">${esc(d.contact_phone)}</div>`:''}
      </td>
      <td>${carModel}</td>
      <td>${carNum}</td>
      <td><a href="javascript:void(0)" onclick="showDriver(${d.id})" class="text-decoration-none">${docBadgesHtml(d)}</a></td>
      <td>
        <div class="fw-semibold">${fmtNum(d.balance)} so'm</div>
        <div class="small text-muted">${d.total_orders||0} ta zakas</div>
      </td>
      <td>${status} ${online}</td>
      <td>
        <div class="action-btns">
          <button class="btn btn-sm btn-outline-dark" onclick="showDriver(${d.id})">🔍 Batafsil</button>
          <button class="btn btn-sm btn-outline-secondary" onclick="editDriver(${d.id})" title="Tahrirlash">✏️</button>
          ${!d.is_verified?`<button class="btn btn-sm btn-success" onclick="verifyDriver(${d.id})">✅ Tasdiqlash</button>`:''}
          ${(d.is_verified||d.documents_submitted)?`<button class="btn btn-sm btn-danger" onclick="rejectDriver(${d.id})">❌ Rad etish</button>`:''}
          <button class="btn btn-sm btn-outline-success" onclick="topUpDriver(${d.id})">💰 Balans +</button>
          <button class="btn btn-sm btn-outline-primary" onclick="pushDriver(${d.id})">🔔 Push</button>
          ${d.is_blocked
            ? `<button class="btn btn-sm btn-success" onclick="unblockDriver(${d.id})">Blokdan chiqarish</button>`
            : `<button class="btn btn-sm btn-outline-danger" onclick="blockDriver(${d.id})">Bloklash</button>`}
          <a class="btn btn-sm btn-outline-secondary" href="/admin/api/drivers/${d.id}/pdf" target="_blank" rel="noopener">PDF</a>
        </div>
      </td>
    </tr>`;
  });
}
function row(label,val){return `<tr><th style="width:40%">${esc(label)}</th><td>${esc(val==null||val===''?'-':String(val))}</td></tr>`;}
function showDriver(id){
  const modalEl=document.getElementById('driver-detail-modal');
  const body=document.getElementById('driver-detail-body');
  body.innerHTML='Yuklanmoqda...';
  const modal=bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
  fetch('/admin/api/drivers/'+id).then(r=>r.json()).then(d=>{
    if(d.error){body.innerHTML='<div class="alert alert-danger">'+esc(d.error)+'</div>';return;}
    let photos='';
    const kinds=[
      ['license','Guvohnoma (old tomoni)',d.has_license],
      ['license_back','Guvohnoma (orqa tomoni)',d.has_license_back],
      ['tech_passport','Texpasport (old tomoni)',d.has_tech_passport],
      ['tech_passport_back','Texpasport (orqa tomoni)',d.has_tech_passport_back],
      ['car','Mashina surati',d.has_car_photo]
    ];
    kinds.forEach(([k,label,has])=>{
      if(has){
        photos+=`<div class="col-6 col-md-4 text-center mb-3">
          <div class="small fw-semibold mb-1 text-success">✅ ${esc(label)}</div>
          <a href="/admin/api/drivers/${id}/photo/${k}" target="_blank" rel="noopener">
            <img src="/admin/api/drivers/${id}/photo/${k}" style="max-width:100%;max-height:180px;border:2px solid #198754;border-radius:8px;object-fit:cover" loading="lazy" onerror="imgFallback(this)">
          </a>
        </div>`;
      }else{
        photos+=`<div class="col-6 col-md-4 text-center mb-3">
          <div class="small text-muted mb-1">❌ ${esc(label)}</div>
          <div class="p-3 bg-light border rounded text-muted small">Yuborilmagan</div>
        </div>`;
      }
    });
    const statusBanner=d.is_verified
      ? '<div class="alert alert-success py-2 mb-3">✅ <b>Haydovchi tasdiqlangan</b> — zakaslar qabul qila oladi.</div>'
      : (d.documents_submitted
          ? '<div class="alert alert-warning py-2 mb-3">⏳ <b>Hujjatlar yuborilgan — tasdiqlash kutilmoqda!</b> Quyidagi rasmlarni ko\\'rib chiqib «Tasdiqlash» tugmasini bosing.</div>'
          : '<div class="alert alert-secondary py-2 mb-3">📝 Haydovchi hali ilovada barcha hujjatlarni yubormagan.</div>');

    const actionBar=`<div class="d-flex flex-wrap gap-2 mb-3">
      ${!d.is_verified?`<button class="btn btn-success fw-bold" onclick="verifyDriver(${d.id},false,true)">✅ Haydovchini tasdiqlash</button>`:''}
      ${(d.is_verified||d.documents_submitted)?`<button class="btn btn-danger" onclick="rejectDriver(${d.id},true)">❌ Rad etish</button>`:''}
      <button class="btn btn-outline-secondary" onclick="bootstrap.Modal.getInstance(document.getElementById('driver-detail-modal')).hide();editDriver(${d.id})">✏️ Tahrirlash</button>
      <button class="btn btn-outline-success" onclick="topUpDriver(${d.id})">💰 Balans +</button>
      <button class="btn btn-outline-primary" onclick="grantDriverBonusDays(${d.id})">🎁 Bonus kun +</button>
      <a class="btn btn-outline-dark" href="/admin/api/drivers/${id}/pdf" target="_blank" rel="noopener">📄 PDF yuklab olish</a>
    </div>`;

    const payBadge=(st)=>({approved:'bg-success',pending:'bg-warning text-dark',rejected:'bg-danger',cancelled:'bg-secondary'}[st]||'bg-secondary');
    const payLabel=(st)=>({approved:'Tasdiqlangan',pending:'Kutilmoqda',rejected:'Rad etilgan',cancelled:'Bekor'}[st]||st);
    const payProv=(pv)=>({manual_app:'Ilova',manual_bot:'Telegram',atmos:'Atmos',click:'Click'}[pv]||pv);
    const payRows=(Array.isArray(d.recent_payments)&&d.recent_payments.length)
      ? d.recent_payments.map(p=>`<tr>
          <td>#${Number(p.id)}</td>
          <td><b>${p.amount?fmtNum(p.amount)+" so'm":'—'}</b></td>
          <td class="small">${esc(payProv(p.provider))}</td>
          <td><span class="badge ${payBadge(p.status)}">${esc(payLabel(p.status))}</span></td>
          <td class="small">${esc(fmtDt(p.created_at))}</td>
          <td class="small">${p.has_receipt?`<a href="/admin/api/payments/${Number(p.id)}/receipt" target="_blank" rel="noopener" class="btn btn-sm btn-outline-primary py-0 px-2">🧾 Chek</a>`:'<span class="text-muted">—</span>'}</td>
        </tr>`).join('')
      : '<tr><td colspan="6" class="text-muted small">Hozircha to\\'lovlar tarixi yo\\'q</td></tr>';

    body.innerHTML=`${statusBanner}${actionBar}
    <h6>📎 Yuklangan hujjat rasmlari (ustiga bossangiz kattalashadi)</h6>
    <div class="row mb-3">${photos}</div>
    <h6>📋 Batafsil anketa</h6>
    <table class="table table-sm table-bordered">
    ${row('ID',d.id)}${row('Telegram ID',d.telegram_id)}${row('Ism',d.first_name)}${row('Familiya',d.last_name)}
    ${row('JSHSHIR',d.pinfl)}${row('Telefon',d.phone)}${row('Aloqa telefoni',d.contact_phone)}
    ${row('Mashina modeli',d.car_model)}${row('Mashina raqami',d.car_number)}
    ${row('Yili',d.car_year)}${row('Rangi',d.car_color)}${row('O\\'rindiqlar',d.seats)}
    ${row('Balans',fmtNum(d.balance)+" so'm")}${row('Reyting',fmtRating(d.rating,d.rating_count)+' ('+fmtNum(d.rating_count)+' baho)')}
    ${row('Zakaslar',d.total_orders)}${row('Tasdiqlangan',d.is_verified?'Ha':'Yo\\'q')}${row('Hujjatlar yuborilgan',d.documents_submitted?'Ha':'Yo\\'q')}
    ${row('Online holati',d.is_online?(d.ws_connected?'🟢 Onlayn (⚡ Ilova jonli aloqada)':'🟢 Onlayn yoqilgan'):'⚪ Oflayn (yoqilmagan)')}
    ${row('Onlayn bo\\'lgan vaqti',fmtDt(d.online_since))}${row('Bloklangan',d.is_blocked?'Ha':'Yo\\'q')}
    ${row('Obuna tugashi (bepul bonus)',fmtDt(d.subscription_until))}${row('Ro\\'yxatdan o\\'tgan',fmtDt(d.created_at))}
    ${row('Oxirgi faollik',fmtDt(d.last_active))}
    </table>
    <h6 class="mt-3">💳 Oxirgi to'lovlari va cheklar arxivi</h6>
    <div class="table-responsive mb-3">
      <table class="table table-sm table-striped mb-0">
        <thead><tr><th>ID</th><th>Summa</th><th>Manba</th><th>Holat</th><th>Vaqt</th><th>Chek</th></tr></thead>
        <tbody>${payRows}</tbody>
      </table>
    </div>
    ${actionBar}`;
  }).catch(()=>{body.innerHTML='<div class="alert alert-danger">Xatolik</div>';});
}
function createDriver(){
  const body={
    phone:document.getElementById('nd-phone').value.trim(),
    first_name:document.getElementById('nd-first').value.trim(),
    last_name:document.getElementById('nd-last').value.trim(),
    pinfl:document.getElementById('nd-pinfl').value.trim(),
    car_number:document.getElementById('nd-carnum').value.trim(),
    car_model:document.getElementById('nd-model').value.trim(),
    car_year:document.getElementById('nd-year').value.trim(),
    telegram_id:document.getElementById('nd-tgid').value.trim()
  };
  if(!body.phone){alert('Telefon raqam kerak');return;}
  const res=document.getElementById('nd-result');
  res.textContent='...';
  fetch('/admin/api/drivers',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  .then(r=>r.json().then(d=>({ok:r.ok,d}))).then(({ok,d})=>{
    res.innerHTML='<span class="text-'+(ok?'success':'danger')+'">'+esc(d.detail||d.error||'')+'</span>';
    if(ok){['nd-phone','nd-first','nd-last','nd-pinfl','nd-carnum','nd-model','nd-year','nd-tgid'].forEach(i=>document.getElementById(i).value='');loadDrivers();}
  }).catch(()=>{res.innerHTML='<span class="text-danger">Xato</span>';});
}
function verifyDriver(id,force,refreshModal){
  const url='/admin/api/drivers/'+id+'/verify'+(force?'?force=1':'');
  fetch(url,{method:'POST'}).then(r=>r.json().then(d=>({ok:r.ok,d}))).then(({ok,d})=>{
    if(!ok&&d&&d.can_force){
      if(confirm(d.error+"\\n\\nShunga qaramay bu haydovchini majburiy tasdiqlaysizmi?")){
        verifyDriver(id,true,refreshModal);
      }
      return;
    }
    if(d&&d.error){alert(d.error);return;}
    loadDrivers();
    if(refreshModal)showDriver(id);
  }).catch(()=>alert('Xatolik'));
}
function rejectDriver(id,refreshModal){
  if(!confirm('Haydovchini rad etamizmi? Tasdiq va hujjatlar holati bekor qilinadi hamda haydovchiga qayta yuklash haqida xabar boradi.'))return;
  fetch('/admin/api/drivers/'+id+'/reject',{method:'POST'}).then(r=>r.json()).then(d=>{
    if(d.error)alert(d.error);
    loadDrivers();
    if(refreshModal)showDriver(id);
  }).catch(()=>alert('Xatolik'));
}
const _topUpInFlight={};
function topUpDriver(id){
  if(_topUpInFlight[id]){alert('Iltimos kutib turing...');return;}
  const raw=prompt("Qancha so'm qo'shilsin? (manfiy = ayirish)");
  if(raw===null)return;
  const normalized=String(raw).replace(/[\\s\\u00a0’']/g,'').replace(/,/g,'');
  if(!/^-?\\d+$/.test(normalized)){alert("Noto'g'ri summa. Faqat raqam kiriting, masalan: 50000");return;}
  const amount=parseInt(normalized,10);
  if(!Number.isSafeInteger(amount)||amount===0){alert("Noto'g'ri summa");return;}
  const pretty=amount.toLocaleString('ru-RU').replace(/\\u00a0/g,' ');
  if(!confirm((amount>0?'Qo\\'shilsin: +':'Ayirilsin: ')+pretty+" so'm\\n\\nTasdiqlaysizmi?"))return;
  const idempotency_key=(globalThis.crypto&&globalThis.crypto.randomUUID)?globalThis.crypto.randomUUID():`admin-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  _topUpInFlight[id]=true;
  fetch('/admin/api/drivers/'+id+'/balance',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({amount,idempotency_key})}).then(r=>r.json()).then(d=>{alert(d.detail||d.error||'Bajarildi');loadDrivers();}).catch(()=>alert('Xato')).finally(()=>{delete _topUpInFlight[id];});
}
function grantDriverBonusDays(id){
  const raw=prompt("Haydovchiga necha kun bepul (komissiyasiz) bonus qo'shilsin? (1-365)","30");
  if(raw===null)return;
  const cleaned=String(raw).trim();
  if(!/^\\d+$/.test(cleaned)){alert("Faqat butun son kiriting, masalan: 30");return;}
  const days=parseInt(cleaned,10);
  if(days<1||days>365){alert("Kunlar soni 1 dan 365 gacha bo'lishi kerak");return;}
  if(!confirm("Haydovchiga +"+days+" kun bepul bonus qo'shilsinmi?"))return;
  fetch('/admin/api/drivers/'+id+'/bonus-days',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({days,notify:true})})
    .then(r=>r.json()).then(d=>{alert(d.detail||d.error||'Bajarildi');loadDrivers();viewDriver(id);})
    .catch(()=>alert('Xatolik'));
}
function pushDriver(id){
  const msg=prompt('Xabar matni:');
  if(msg)fetch('/admin/api/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({target:'specific',recipient_id:id,recipient_type:'driver',message:msg})}).then(r=>r.json()).then(d=>alert(d.detail||d.error||'Yuborildi')).catch(()=>alert('Xatolik'));
}
function blockDriver(id){
  if(!confirm('Haydovchini bloklashni tasdiqlaysizmi? U zakas ola olmaydi va ilovaga kira olmaydi.'))return;
  fetch('/admin/api/drivers/'+id+'/block',{method:'POST'})
    .then(r=>r.json()).then(d=>{alert(d.detail||d.error||'OK');loadDrivers();})
    .catch(()=>alert('Xatolik'));
}
function unblockDriver(id){
  if(!confirm('Haydovchini blokdan chiqaramizmi?'))return;
  fetch('/admin/api/drivers/'+id+'/unblock',{method:'POST'})
    .then(r=>r.json()).then(d=>{alert(d.detail||d.error||'OK');loadDrivers();})
    .catch(()=>alert('Xatolik'));
}
const EDIT_FIELDS=[['ed-first','first_name','Ism'],['ed-last','last_name','Familiya'],['ed-phone','phone','Telefon'],['ed-contact','contact_phone','Aloqa telefoni'],['ed-pinfl','pinfl','JSHSHIR'],['ed-model','car_model','Mashina modeli'],['ed-carnum','car_number','Mashina raqami'],['ed-color','car_color','Rangi'],['ed-year','car_year','Yili'],['ed-seats','seats',"O'rindiqlar"],['ed-tgid','telegram_id','Telegram ID']];
let editingDriverId=null;
function editDriver(id){
  editingDriverId=id;
  const body=document.getElementById('driver-edit-body');
  body.innerHTML='Yuklanmoqda...';
  bootstrap.Modal.getOrCreateInstance(document.getElementById('driver-edit-modal')).show();
  fetch('/admin/api/drivers/'+id).then(r=>r.json()).then(d=>{
    if(d.error){body.innerHTML='<div class="alert alert-danger">'+esc(d.error)+'</div>';return;}
    body.innerHTML='<div class="row g-2">'+EDIT_FIELDS.map(([elId,key,label])=>
      `<div class="col-md-6"><label class="form-label small mb-0">${esc(label)}</label>
      <input class="form-control form-control-sm" id="${elId}" value="${esc(d[key]==null?'':d[key])}"></div>`
    ).join('')+'</div><div class="form-text mt-2">Bo\\'sh qoldirilgan maydon tozalanadi. Telefon va Telegram ID takrorlanmasligi tekshiriladi.</div>';
  }).catch(()=>{body.innerHTML='<div class="alert alert-danger">Xatolik</div>';});
}
function saveDriverEdit(){
  if(!editingDriverId)return;
  const out=document.getElementById('driver-edit-result');
  const body={};
  for(const [elId,key] of EDIT_FIELDS){
    const el=document.getElementById(elId);
    if(!el)continue;
    const raw=String(el.value).trim();
    if(key==='seats'){if(raw===''){continue;}if(!/^\\d+$/.test(raw)){out.innerHTML='<div class="alert alert-danger mb-0">O\\'rindiqlar soni butun son bo\\'lishi kerak</div>';return;}body[key]=parseInt(raw,10);continue;}
    if(key==='telegram_id'){if(raw===''){continue;}if(!/^\\d+$/.test(raw)){out.innerHTML='<div class="alert alert-danger mb-0">Telegram ID raqam bo\\'lishi kerak</div>';return;}body[key]=raw;continue;}
    body[key]=raw;
  }
  out.innerHTML='<div class="text-muted">Saqlanmoqda...</div>';
  fetch('/admin/api/drivers/'+editingDriverId,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  .then(r=>r.json()).then(d=>{
    out.innerHTML='<div class="alert alert-'+(d.error?'danger':'success')+' mb-0">'+esc(d.detail||d.error||'Saqlandi')+'</div>';
    if(!d.error)loadDrivers();
  }).catch(()=>{out.innerHTML='<div class="alert alert-danger mb-0">Saqlashda xatolik</div>';});
}
const driverSearchEl=document.getElementById('driver-search');
if(driverSearchEl)driverSearchEl.addEventListener('input',debounce(reloadDrivers,350));
// Support URL query params ?filter=pending or ?driver_id=64
(function initDriversPage(){
  const params=new URLSearchParams(window.location.search);
  const initFilt=params.get('filter');
  if(initFilt){
    const sel=document.getElementById('driver-filter');
    if(sel)sel.value=initFilt;
  }
  const initQ=params.get('q');
  if(initQ&&driverSearchEl)driverSearchEl.value=initQ;
  loadDrivers(1);
  const openId=params.get('driver_id');
  if(openId&&/^\\d+$/.test(openId)){
    setTimeout(()=>showDriver(parseInt(openId,10)),250);
  }
  setInterval(()=>{
    if(!driversLiveEnabled||document.visibilityState!=='visible')return;
    if(document.querySelector('.modal.show'))return;
    if(driverSearchEl&&document.activeElement===driverSearchEl)return;
    loadDrivers(driverPage,true);
  },5000);
})();
</script>"""

PASSENGERS_HTML = """<h2>Yo'lovchilar</h2>
<div class="mb-3">
<input type="text" class="form-control w-auto d-inline" id="passenger-search" placeholder="Ism yoki telefon bo'yicha qidirish..." style="min-width:280px">
<select class="form-select w-auto d-inline" id="passenger-filter" onchange="reloadPassengers()">
<option value="all">Barchasi</option>
<option value="active">Faol</option>
<option value="blocked">Bloklangan</option>
</select>
<span class="ms-2 text-muted" id="passenger-count"></span>
</div>
<div class="table-responsive">
<table class="table table-striped table-sm" id="passengers-table">
<thead><tr><th>ID</th><th>Ism</th><th>Telefon</th><th>Til</th><th>Bonus</th><th>Reyting</th><th>Holat</th><th>Ro'yxatdan o'tgan</th><th>Amal</th></tr></thead>
<tbody></tbody>
</table>
</div>
<div id="passengers-pager" class="mt-2"></div>"""

PASSENGERS_JS = """<script>
let allPassengers=[];
// Search, filter and paging are server-side now (see /admin/api/passengers).
function renderPassengers(){
const data=allPassengers;
const tb=document.querySelector('#passengers-table tbody');
tb.innerHTML='';
if(!data.length){tb.innerHTML='<tr><td colspan="9" class="text-muted">Yo\\'lovchi yo\\'q</td></tr>';}
data.forEach(u=>{
// `is_blocked` was returned by the API but had no column, so a blocked passenger looked
// identical to an active one.
const state=u.is_blocked?'<span class="badge bg-danger">🚫 Bloklangan</span>':'<span class="badge bg-success">Faol</span>';
const act=u.is_blocked
  ?`<button class="btn btn-sm btn-success" onclick="unblockPassenger(${u.id})">Blokdan chiqarish</button>`
  :`<button class="btn btn-sm btn-outline-danger" onclick="blockPassenger(${u.id})">Bloklash</button>`;
const LANGS={uz:"O'zbek",ru:'Rus',en:'Ingliz'};
tb.innerHTML+=`<tr><td>${Number(u.id)}</td><td>${esc(u.first_name||'')} ${esc(u.last_name||'')}</td><td>${esc(u.phone)}</td><td>${esc(LANGS[u.language]||u.language||"O'zbek")}</td><td>${fmtNum(u.bonus_balance)}</td><td>${Number(u.rating||0)>0?Number(u.rating).toFixed(1):'—'}</td><td>${state}</td><td class="small">${esc(fmtDt(u.created_at))}</td><td>${act}</td></tr>`;
});
}
let passengerPage=1;
function loadPassengers(page){
passengerPage=page||passengerPage;
const qEl=document.getElementById('passenger-search');
const q=qEl?qEl.value.trim():'';
const fEl=document.getElementById('passenger-filter');
const f=fEl?fEl.value:'all';
fetch('/admin/api/passengers?page='+passengerPage+'&q='+encodeURIComponent(q)+'&filter='+encodeURIComponent(f))
.then(r=>r.json()).then(d=>{
if(!d||d.error||!Array.isArray(d.items)){adminError(d&&d.error?d.error:'Yo\\'lovchilarni yuklab bo\\'lmadi');return;}
allPassengers=d.items;
const cnt=document.getElementById('passenger-count');
if(cnt)cnt.textContent=fmtNum(d.total)+' ta';
renderPassengers();
renderPager('passengers-pager',d,loadPassengers);
}).catch(()=>adminError('Yo\\'lovchilarni yuklab bo\\'lmadi'));
}
function reloadPassengers(){loadPassengers(1);}
function blockPassenger(id){
if(!confirm('Yo\\'lovchini bloklaysizmi? U ilovaga kira olmaydi va buyurtma bera olmaydi.'))return;
fetch('/admin/api/passengers/'+id+'/block',{method:'POST'}).then(r=>r.json()).then(d=>{alert(d.detail||d.error||'OK');loadPassengers();}).catch(()=>alert('Xatolik'));
}
function unblockPassenger(id){
if(!confirm('Yo\\'lovchini blokdan chiqaramizmi?'))return;
fetch('/admin/api/passengers/'+id+'/unblock',{method:'POST'}).then(r=>r.json()).then(d=>{alert(d.detail||d.error||'OK');loadPassengers();}).catch(()=>alert('Xatolik'));
}
const passengerSearchEl=document.getElementById('passenger-search');
if(passengerSearchEl)passengerSearchEl.addEventListener('input',debounce(reloadPassengers,400));
loadPassengers(1);
</script>"""

ORDERS_HTML = """<h2>Buyurtmalar</h2>
<div class="mb-3">
<select class="form-select w-auto d-inline" id="status-filter" onchange="reloadOrders()">
<option value="all">Barchasi</option>
<option value="active">Faol (yangi/qabul/jarayonda)</option>
<option value="new">Yangi</option>
<option value="accepted">Qabul qilingan</option>
<option value="in_progress">Jarayonda</option>
<option value="completed">Yakunlangan</option>
<option value="cancelled">Bekor qilingan</option>
<option value="expired">Muddati o'tgan (hech kim olmagan)</option>
</select>
<input type="text" class="form-control w-auto d-inline" id="order-search" placeholder="Telefon, ism yoki shahar..." style="min-width:260px">
<span class="ms-2 text-muted" id="order-count"></span>
</div>
<div class="table-responsive">
<table class="table table-striped table-sm" id="orders-table">
<thead><tr><th>ID</th><th>Yo'lovchi</th><th>Telefon</th><th>Yo'nalish</th><th>Xizmat</th><th>Narx</th><th>Komissiya</th><th>Holat</th><th>Haydovchi</th><th>Sana</th></tr></thead>
<tbody></tbody>
</table>
</div>
<div id="orders-pager" class="mt-2"></div>"""

ORDERS_JS = """<script>
// The table used to print the raw English snake_case status, and both `in_progress` and
// `expired` fell through to the same grey badge — an active ride looked like a dead one.
const ORDER_STATUS={'new':{l:'Yangi',c:'bg-primary'},'accepted':{l:'Qabul qilingan',c:'bg-info'},'in_progress':{l:'Jarayonda',c:'bg-warning text-dark'},'completed':{l:'Yakunlangan',c:'bg-success'},'cancelled':{l:'Bekor qilingan',c:'bg-danger'},'expired':{l:"Muddati o'tgan",c:'bg-dark'}};
const SERVICE_NAMES={taxi:'Taksi',parcel:'Pochta',full_car:"To'liq mashina"};
const CANCELLED_BY={passenger:"yo'lovchi",driver:'haydovchi',system:'tizim',admin:'admin'};
let orderPage=1;
function reloadOrders(){loadOrders(1);}
function loadOrders(page){
orderPage=page||orderPage;
const st=document.getElementById('status-filter').value;
const qEl=document.getElementById('order-search');
const q=qEl?qEl.value.trim():'';
fetch('/admin/api/orders?status='+encodeURIComponent(st)+'&page='+orderPage+'&q='+encodeURIComponent(q))
.then(r=>r.json()).then(payload=>{
const tb=document.querySelector('#orders-table tbody');
tb.innerHTML='';
if(!payload||payload.error||!Array.isArray(payload.items)){adminError(payload&&payload.error?payload.error:'Buyurtmalarni yuklab bo\\'lmadi');return;}
const data=payload.items;
const cnt=document.getElementById('order-count');
if(cnt)cnt.textContent=fmtNum(payload.total)+' ta';
if(!data.length){tb.innerHTML='<tr><td colspan="10" class="text-muted">Buyurtma yo\\'q</td></tr>';}
data.forEach(o=>{
const st=ORDER_STATUS[o.status]||{l:o.status,c:'bg-secondary'};
const comm=(o.commission_effective||0);
const commHtml=comm>0?fmtNum(comm):'<span class="text-muted">0</span>';
let driverHtml='<span class="text-muted">-</span>';
if(o.driver_name||o.driver_phone){
const carPart=o.driver_car_number?' · '+esc(o.driver_car_number):'';
driverHtml=`<div>${esc(o.driver_name||'-')}${carPart}</div>`+
`<div class="text-muted small">${esc(o.driver_phone||'')}</div>`+
(o.accepted_at?`<div class="text-muted small">${esc(fmtDt(o.accepted_at))}</div>`:'');
}
// Who ended it and why — a passenger cancellation and a system reap both used to read
// simply "cancelled".
let stHtml=`<span class="badge ${st.c}">${esc(st.l)}</span>`;
if(o.cancelled_by||o.cancel_reason){
const by=CANCELLED_BY[o.cancelled_by]||o.cancelled_by||'';
stHtml+=`<div class="text-muted small">${esc(by)}${o.cancel_reason?': '+esc(o.cancel_reason):''}</div>`;
}
const svc=esc(SERVICE_NAMES[o.service_type]||o.service_type||'-')+(o.person_count?` <span class="text-muted">· ${o.person_count} kishi</span>`:'');
tb.innerHTML+=`<tr><td>${o.id}</td><td>${esc(o.passenger_name||'-')}</td><td>${esc(o.passenger_phone)}</td><td>${esc(o.from_city)} - ${esc(o.to_city)}</td><td class="small">${svc}</td><td>${fmtNum(o.price)}</td><td>${commHtml}</td><td>${stHtml}</td><td>${driverHtml}</td><td class="small">${esc(fmtDt(o.created_at))}</td></tr>`;
});
renderPager('orders-pager',payload,loadOrders);
}).catch(()=>adminError('Buyurtmalarni yuklab bo\\'lmadi'));
}
const orderSearchEl=document.getElementById('order-search');
if(orderSearchEl)orderSearchEl.addEventListener('input',debounce(reloadOrders,400));
loadOrders(1);
</script>"""

PUSH_LOG_HTML = """<h2>Push diagnostika</h2>
<p class="text-muted">Nega bildirishnoma yetmayotganini aniqlash uchun. Push faqat
<b>tasdiqlangan + online + token ro'yxatdan o'tgan</b> haydovchiga boradi.</p>
<div class="row g-3 mb-3">
<div class="col-md-3"><div class="card"><div class="card-body">
<div class="text-muted small">Online haydovchilar</div>
<div class="fs-3" id="pl-online">-</div></div></div></div>
<div class="col-md-3"><div class="card"><div class="card-body">
<div class="text-muted small">Online + token bor</div>
<div class="fs-3" id="pl-online-token">-</div>
<div class="small" id="pl-unreachable"></div></div></div></div>
<div class="col-md-3"><div class="card"><div class="card-body">
<div class="text-muted small">24 soatda qabul qilingan</div>
<div class="fs-3" id="pl-sent">-</div>
<div class="small text-muted">Expo oldi (yetkazildi degani emas)</div></div></div></div>
<div class="col-md-3"><div class="card"><div class="card-body">
<div class="text-muted small">Yetkazildi / xato</div>
<div class="fs-3"><span class="text-success" id="pl-delivered">-</span>
<span class="text-muted">/</span><span class="text-danger" id="pl-failed">-</span></div></div></div></div>
</div>
<div class="mb-3">
<button class="btn btn-outline-primary btn-sm" id="pl-check" onclick="checkReceipts()">
Yetkazilganini Expo dan tekshirish</button>
<span class="ms-2 small" id="pl-check-result"></span>
</div>
<div id="pl-diagnosis"></div>
<div id="pl-notoken-wrap" style="display:none">
<h5 class="mt-4">Online, lekin push bora olmaydigan haydovchilar</h5>
<p class="text-muted small mb-2">Bu haydovchilar zakasni faqat ilova ochiq turganda ko'radi.
Ilovani ochib, bildirishnoma ruxsatini berishlari kerak — yoki ilovaning yangi versiyasini o'rnatishlari.</p>
<div class="table-responsive mb-4">
<table class="table table-sm table-bordered" id="pl-notoken">
<thead><tr><th>ID</th><th>Ism</th><th>Telefon</th><th>Mashina</th></tr></thead><tbody></tbody></table>
</div>
</div>
<h5 class="mt-4">Eng ko'p uchragan xatolar (7 kun)</h5>
<div class="table-responsive mb-4">
<table class="table table-sm" id="pl-errors"><thead><tr><th>Xato</th><th>Soni</th></tr></thead><tbody></tbody></table>
</div>
<h5>Oxirgi push'lar</h5>
<p class="text-muted small mb-2">Oxirgi 200 ta yozuv ko'rsatiladi.</p>
<div class="mb-3">
<select class="form-select w-auto d-inline" id="pl-status" onchange="loadPushLog()">
<option value="all">Barchasi</option>
<option value="failed">Faqat xatolar</option>
<option value="sent">Faqat yuborilganlar</option>
<option value="delivered">Faqat yetkazilganlar</option>
</select>
</div>
<div class="table-responsive">
<table class="table table-striped table-sm" id="pl-table">
<thead><tr><th>ID</th><th>Sana</th><th>Kimga</th><th>Turi</th><th>Sarlavha</th><th>Holat</th><th>Xato</th></tr></thead>
<tbody></tbody>
</table>
</div>"""

PUSH_LOG_JS = """<script>
// Human labels instead of raw keys/statuses in the table.
const PUSH_STATUS={sent:'Yuborildi',delivered:'Yetkazildi',failed:'Xato'};
const PUSH_TYPES={admin:'Admin xabari',new_order:'Yangi zakas',order_accepted:'Zakas qabul qilindi',order_cancelled:'Zakas bekor qilindi',balance:'Balans',promo:'Aksiya'};
const PUSH_RECIPIENTS={driver:'Haydovchi',user:"Yo'lovchi"};
function loadPushLog(){
const st=document.getElementById('pl-status').value;
fetch('/admin/api/push-log?status='+st).then(r=>r.json()).then(d=>{
if(!d||d.error||!d.summary){adminError(d&&d.error?d.error:'Push diagnostikani yuklab bo\\'lmadi');return;}
const s=d.summary||{};
// Coalesce: on a partial payload these printed "undefined" in the cards and the
// subtraction below produced NaN, which then drove the diagnosis text.
const online=s.drivers_online||0, onlineToken=s.drivers_online_with_token||0;
document.getElementById('pl-online').textContent=online;
document.getElementById('pl-online-token').textContent=onlineToken;
const unreachable=(online-onlineToken);
document.getElementById('pl-unreachable').innerHTML=unreachable>0
?'<span class="text-danger">'+unreachable+' ta token yo\\'q</span>':'<span class="text-success">hammasida token bor</span>';
document.getElementById('pl-sent').textContent=(s.last_24h||{}).sent||0;
document.getElementById('pl-delivered').textContent=(s.last_24h||{}).delivered||0;
document.getElementById('pl-failed').textContent=(s.last_24h||{}).failed||0;

// Turn the numbers into a plain-language verdict, so the cause does not have to be
// inferred from four separate counters.
//
// Tokenless drivers are checked BEFORE the send counters on purpose. Judging by the
// counters alone said "push yuborish ishlayapti" while 3 of 5 online drivers could not
// receive anything — technically true and completely misleading, because a driver with no
// token is never counted as a failure: no send is even attempted for them.
const sent=(s.last_24h||{}).sent||0, failed=(s.last_24h||{}).failed||0;
const delivered=(s.last_24h||{}).delivered||0;
let msg='', cls='info';
if(sent>0 && delivered===0 && failed===0){
msg='Expo '+sent+' ta push ni QABUL QILDI, lekin yetkazilganini hech biri tasdiqlamagan. Bu telefonga yetgan degani EMAS. Yuqoridagi tugmani bosib Expo dan tekshiring.';cls='warning';
}else if(failed>0 && delivered===0){
// Checked before the tokenless drivers on purpose: "nothing is being delivered at all"
// outranks "some drivers are unreachable", and reporting the smaller problem first hid
// the bigger one entirely.
msg='Yetkazilgan push YO\\'Q — '+failed+' tasi rad etilgan. Pastdagi xato matnini o\\'qing. MismatchSenderId bo\\'lsa, ilovadagi google-services.json Expo dagi FCM kalitidan BOSHQA Firebase loyihasiga tegishli; DeviceNotRegistered bo\\'lsa token eskirgan.';cls='danger';
}else if(online>0 && onlineToken===0){
msg='Online haydovchilarning HECH BIRIDA push token yo\\'q, ya\\'ni ilova yopiqda zakas hech kimga bormaydi. Ilova tokenni ro\\'yxatdan o\\'tkaza olmayapti — bildirishnoma ruxsati yoki eski ilova versiyasi.';cls='danger';
}else if(unreachable>0){
msg=unreachable+' ta online haydovchiga push BORA OLMAYDI (token yo\\'q). Ular zakasni faqat ilova ochiq turganda ko\\'radi — yopiqda o\\'tkazib yuboradi. Pastdagi ro\\'yxatdan kimligini ko\\'ring.'+(failed>0?' Bundan tashqari ba\\'zi push xato bilan qaytgan.':'');cls='warning';
}else if(failed>0){
msg='Bir qismi xato bilan qaytdi — pastdagi jadvalda sababini ko\\'ring.';cls='warning';
}else if(delivered>0){
msg=delivered+' ta push telefonga YETKAZILGANI Expo tomonidan tasdiqlangan. Shunga qaramay ko\\'rinmayotgan bo\\'lsa, muammo qurilma tomonida (batareya optimizatsiyasi, bildirishnoma o\\'chirilgan).';cls='success';
}else if(sent>0){
msg='Push xatosiz yuborilyapti. Yetkazilganini aniqlash uchun yuqoridagi tugmani bosing.';cls='info';
}else{
msg='24 soat ichida umuman push yuborilmagan. Zakas yaratilganda online haydovchi bo\\'lmagan bo\\'lishi mumkin.';cls='secondary';
}
document.getElementById('pl-diagnosis').innerHTML='<div class="alert alert-'+cls+'">'+esc(msg)+'</div>';

const nt=d.online_without_token||[];
document.getElementById('pl-notoken-wrap').style.display=nt.length?'':'none';
const ntb=document.querySelector('#pl-notoken tbody');ntb.innerHTML='';
nt.forEach(x=>{ntb.innerHTML+=`<tr><td>${x.id}</td><td>${esc(x.name||'-')}</td><td>${esc(x.phone||'')}</td><td>${esc(x.car_number||'')}</td></tr>`;});

const et=document.querySelector('#pl-errors tbody');et.innerHTML='';
(s.top_errors||[]).forEach(e=>{et.innerHTML+=`<tr><td><code>${esc(e.error)}</code></td><td>${e.count}</td></tr>`;});
if(!(s.top_errors||[]).length)et.innerHTML='<tr><td colspan="2" class="text-muted">Xato yo\\'q</td></tr>';

const tb=document.querySelector('#pl-table tbody');tb.innerHTML='';
(d.rows||[]).forEach(r=>{
const badge=r.status==='delivered'?'bg-success':(r.status==='sent'?'bg-primary':(r.status==='failed'?'bg-danger':'bg-secondary'));
const who=r.recipient_name?esc(r.recipient_name):(esc(PUSH_RECIPIENTS[r.recipient_type]||r.recipient_type||'')+' #'+Number(r.recipient_id||0));
tb.innerHTML+=`<tr><td>${Number(r.id)}</td><td class="small">${esc(fmtDt(r.created_at))}</td><td>${who}</td><td>${esc(PUSH_TYPES[r.type]||r.type||'-')}</td><td>${esc(r.title||'')}</td><td><span class="badge ${badge}">${esc(PUSH_STATUS[r.status]||r.status||'?')}</span></td><td class="small text-danger">${esc(r.error||'')}</td></tr>`;
});
if(!(d.rows||[]).length)tb.innerHTML='<tr><td colspan="7" class="text-muted">Yozuv yo\\'q</td></tr>';
}).catch(()=>adminError('Push diagnostikani yuklab bo\\'lmadi'));
}
function checkReceipts(){
const btn=document.getElementById('pl-check'), out=document.getElementById('pl-check-result');
btn.disabled=true;out.textContent='Tekshirilyapti...';
fetch('/admin/api/push-receipts',{method:'POST'}).then(r=>r.json()).then(d=>{
btn.disabled=false;
if(d.error){out.innerHTML='<span class="text-danger">'+esc(d.error)+'</span>';return;}
out.innerHTML='<span class="text-muted">'+fmtNum(d.checked)+' ta tekshirildi: '+fmtNum(d.delivered)+' yetkazildi, '+fmtNum(d.failed)+' xato, '+fmtNum(d.pending)+' hali navbatda</span>';
loadPushLog();
}).catch(e=>{btn.disabled=false;out.innerHTML='<span class="text-danger">'+esc(String(e))+'</span>';});
}
loadPushLog();
</script>"""

PUSH_HTML = """<h2>Push xabar yuborish</h2>
<div class="card" style="max-width:500px;">
<div class="card-body">
<div class="mb-3">
<label class="form-label">Kimga</label>
<select class="form-select" id="push-target" onchange="toggleRecipient()">
<option value="all">Barchaga</option>
<option value="drivers">Haydovchilarga</option>
<option value="passengers">Yo'lovchilarga</option>
<option value="specific">Aniq foydalanuvchiga</option>
</select>
</div>
<div class="mb-3 d-none" id="recipient-row">
<label class="form-label">ID (foydalanuvchi yoki haydovchi)</label>
<input type="number" class="form-control" id="push-recipient">
<select class="form-select mt-1" id="push-rtype">
<option value="driver">Haydovchi</option>
<option value="user">Yo'lovchi</option>
</select>
</div>
<div class="mb-3">
<label class="form-label">Xabar matni</label>
<textarea class="form-control" id="push-message" rows="3"></textarea>
</div>
<div class="form-check mb-3">
<input class="form-check-input" type="checkbox" id="push-telegram" checked>
<label class="form-check-label" for="push-telegram">
Ilova o'rnatmaganlarga Telegram bot orqali yuborish
</label>
<div class="form-text">Push token faqat mobil ilovani ochgan foydalanuvchilarda bo'ladi.
Botdan ro'yxatdan o'tganlarga xabar Telegram orqali boradi.</div>
</div>
<button class="btn btn-primary" id="push-btn" onclick="sendPush()">Yuborish</button>
<div id="push-result" class="mt-2"></div>
</div>
</div>"""

PUSH_JS = """<script>
function toggleRecipient(){
const v=document.getElementById('push-target').value;
document.getElementById('recipient-row').classList.toggle('d-none',v!=='specific');
}
function pushStatsHtml(s){
if(!s)return '';
let h='<hr class="my-2"><div class="small">';
// fmtNum() everywhere: these came straight from the response and printed "undefined"
// whenever a field was absent.
h+='<div>Qabul qiluvchilar: <b>'+fmtNum(s.recipients)+'</b></div>';
h+='<div>Push token bor: <b>'+fmtNum(s.with_token)+'</b> — yuborildi: <b>'+fmtNum(s.push_sent)+'</b>'+(s.push_failed?', xato: <b>'+fmtNum(s.push_failed)+'</b>':'')+'</div>';
if(s.telegram_queued)h+='<div>Telegram: <b>'+fmtNum(s.telegram_queued)+'</b> ta xabar fonda yuborilmoqda</div>';
else if(s.telegram_attempted)h+='<div>Telegram: <b>'+fmtNum(s.telegram_sent)+'</b> yuborildi'+(s.telegram_failed?', <b>'+fmtNum(s.telegram_failed)+'</b> xato':'')+' ('+fmtNum(s.telegram_attempted)+' ta urinish)</div>';
if(s.unreached)h+='<div class="text-warning">Darhol yetib bormadi: <b>'+fmtNum(s.unreached)+'</b></div>';
if(s.inbox_saved)h+='<div class="text-success">Xabar ilovada saqlandi — hamma ilovani ochganda ko\\'radi</div>';
if(s.errors&&s.errors.length){
h+='<div class="mt-2">Sabablari:<ul class="mb-0">';
s.errors.forEach(function(e){h+='<li>'+esc(e.error)+' — '+e.count+' ta</li>';});
h+='</ul></div>';
}
return h+'</div>';
}
function sendPush(){
const target=document.getElementById('push-target').value;
const message=document.getElementById('push-message').value;
const recipient_id=parseInt(document.getElementById('push-recipient').value)||null;
const recipient_type=document.getElementById('push-rtype').value;
const telegram=document.getElementById('push-telegram').checked;
const btn=document.getElementById('push-btn');
const box=document.getElementById('push-result');
if(!message.trim()){box.innerHTML='<div class="alert alert-danger">Xabar matni bo\\'sh</div>';return;}
// A broadcast can take a while (Telegram is rate-limited), so disable the button
// instead of letting an impatient click send the same message twice.
btn.disabled=true;btn.textContent='Yuborilmoqda...';
box.innerHTML='<div class="alert alert-secondary">Yuborilmoqda, kuting...</div>';
fetch('/admin/api/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({target,message,recipient_id,recipient_type,telegram})})
.then(r=>r.json()).then(d=>{
const level=d.error?'danger':(d.level||'success');
box.innerHTML='<div class="alert alert-'+level+'">'+esc(d.detail||d.error||'Yuborildi')+pushStatsHtml(d.stats)+'</div>';
}).catch(e=>{box.innerHTML='<div class="alert alert-danger">Xato: '+esc(String(e))+'</div>';})
.finally(()=>{btn.disabled=false;btn.textContent='Yuborish';});
}
</script>"""

ROUTES_HTML = """<h2>Yo'nalishlar va narxlar</h2>
<div class="table-responsive">
<table class="table table-striped table-sm" id="routes-table">
<thead><tr><th>ID</th><th>Qayerdan</th><th>Qayerga</th><th>Narx (1 kishi)</th><th>To'liq mashina</th><th>Pochta</th><th>Faol</th><th>Amal</th></tr></thead>
<tbody></tbody>
</table>
</div>"""

ROUTES_JS = """<script>
function loadRoutes(){
fetch('/admin/api/routes').then(r=>r.json()).then(payload=>{
const tb=document.querySelector('#routes-table tbody');
tb.innerHTML='';
const data=Array.isArray(payload)?payload:[];
if(!Array.isArray(payload))adminError(payload&&payload.error?payload.error:'Yo\\'nalishlarni yuklab bo\\'lmadi');
if(!data.length)tb.innerHTML='<tr><td colspan="8" class="text-muted">Yo\\'nalish yo\\'q</td></tr>';
data.forEach(rt=>{
// `is_active` was returned by the API but had neither a column nor a control, so a
// route taken out of service looked identical to a live one.
tb.innerHTML+=`<tr${rt.is_active?'':' class="table-secondary"'}>
<td>${Number(rt.id)}</td><td>${esc(rt.from_city)}</td><td>${esc(rt.to_city)}</td>
<td><input type="number" class="form-control form-control-sm" value="${Number(rt.price_per_person)||0}" id="pp-${Number(rt.id)}" style="width:100px"></td>
<td><input type="number" class="form-control form-control-sm" value="${Number(rt.full_car_price)||0}" id="fc-${Number(rt.id)}" style="width:100px"></td>
<td><input type="number" class="form-control form-control-sm" value="${Number(rt.parcel_price)||0}" id="pr-${Number(rt.id)}" style="width:100px"></td>
<td><input type="checkbox" class="form-check-input" id="ac-${Number(rt.id)}" ${rt.is_active?'checked':''}></td>
<td><button class="btn btn-sm btn-success" onclick="saveRoute(${Number(rt.id)})">Saqlash</button></td>
</tr>`;
});
}).catch(()=>adminError('Yo\\'nalishlarni yuklab bo\\'lmadi'));
}
function saveRoute(id){
const body={};
// An empty field made parseInt return NaN, which JSON.stringify turns into null.
for(const [prefix,key] of [['pp-','price_per_person'],['fc-','full_car_price'],['pr-','parcel_price']]){
const raw=String(document.getElementById(prefix+id).value).trim();
if(!/^\\d+$/.test(raw)){alert('Narxlar butun son bo\\'lishi kerak (bo\\'sh qoldirmang)');return;}
body[key]=parseInt(raw,10);
}
const ac=document.getElementById('ac-'+id);
if(ac)body.is_active=ac.checked;
fetch('/admin/api/routes/'+id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json()).then(d=>{if(d.ok){loadRoutes();alert('Saqlandi');}else alert(d.error||'Xato');}).catch(()=>alert('Saqlashda xatolik'));
}
loadRoutes();
</script>"""

SETTINGS_HTML = """<h2>Sozlamalar</h2>
<p class="text-muted">Bu qiymatlar darhol kuchga kiradi — ilova va bot ularni bazadan
o'qiydi. Bo'sh qoldirmang.</p>
<div class="row">
<div class="col-lg-6">
<div class="card mb-3"><div class="card-body">
<h6 class="mb-3">💰 Komissiya va balans</h6>
<div class="mb-3">
<label class="form-label">Komissiya (%) — har bir zakazdan</label>
<input type="number" class="form-control" id="set-commission">
</div>
<div class="mb-3">
<label class="form-label">Minimal balans (so'm)</label>
<input type="number" class="form-control" id="set-min-balance">
<div class="form-text">Haydovchi zakas olishi uchun kerakli eng kam balans.</div>
</div>
</div></div>

<div class="card mb-3 border-success"><div class="card-body">
<h6 class="mb-3">💳 Hisob to'ldirish kartasi va Avto-tasdiqlash</h6>
<div class="mb-3">
<label class="form-label">Qabul qiluvchi karta raqami (16 ta raqam)</label>
<input type="text" class="form-control" id="set-topup-card" placeholder="4916 9903 0251 4895" maxlength="24">
<div class="form-text">Haydovchi ilovasi va Telegram botda darhol yangilanadi.</div>
</div>
<div class="mb-3">
<label class="form-label">Karta egasi ismi (ixtiyoriy)</label>
<input type="text" class="form-control" id="set-topup-holder" placeholder="Masalan: AZIZJON X." maxlength="80">
</div>
<div class="form-check mb-2">
<input class="form-check-input" type="checkbox" id="set-ai-auto-approve">
<label class="form-check-label" for="set-ai-auto-approve">
🤖 AI orqali cheklarni avtomatik tasdiqlash
</label>
<div class="form-text" id="set-ai-vision-status">AI chekdagi summa va karta oxirgi 4 raqamini tekshiradi. Faqat 92%+ aniq mos kelganda avtomatik tushiradi, shubhali cheklar adminga yuboriladi.</div>
</div>
<div class="mb-2">
<label class="form-label">Avto-tasdiqlash maksimal summasi (so'm)</label>
<input type="number" class="form-control" id="set-ai-auto-max" placeholder="200000">
<div class="form-text">Bundan katta summalar har doim admin tasdig'iga yuboriladi.</div>
</div>
</div></div>

<div class="card mb-3"><div class="card-body">
<h6 class="mb-3">🎁 Bepul sinov</h6>
<div class="mb-3">
<label class="form-label">Bepul sinov muddati (kun)</label>
<input type="number" class="form-control" id="set-trial-days">
</div>
<div class="mb-3">
<label class="form-label">Bepul haydovchilar limiti</label>
<input type="number" class="form-control" id="set-trial-limit">
<div class="form-text">Hozirgacha berilgan: <b id="set-trial-used">-</b> ta</div>
</div>
<hr class="my-3">
<h6 class="mb-2">✨ Oldingi haydovchilarga bonus kun qo'shish</h6>
<div class="form-text mb-2">Avval ro'yxatdan o'tgan haydovchilarga ham qo'shimcha komissiyasiz kun beradi (obunasi tugaganlarga bugundan boshlab, faol bo'lganlarga mavjud muddat ustiga qo'shiladi).</div>
<div class="mb-2">
<label class="form-label">Qo'shiladigan kunlar soni</label>
<input type="number" class="form-control" id="grant-bonus-days" value="30" min="1" max="365">
</div>
<div class="mb-2">
<label class="form-label">Kimlarga berilsin</label>
<select class="form-select" id="grant-bonus-scope">
<option value="all_active">Barcha faol (bloklanmagan) haydovchilarga</option>
<option value="verified">Faqat tasdiqlangan haydovchilarga</option>
<option value="expired_only">Faqat obunasi tugagan / obunasiz haydovchilarga</option>
</select>
</div>
<div class="form-check mb-3">
<input class="form-check-input" type="checkbox" id="grant-bonus-notify" checked>
<label class="form-check-label" for="grant-bonus-notify">Haydovchilarga Telegram va ilova orqali xabar yuborish</label>
</div>
<button type="button" class="btn btn-success" id="btn-grant-bonus" onclick="grantBulkBonusDays()">🎁 Oldingi haydovchilarga bonus kun qo'shish</button>
<div id="grant-bonus-result" class="mt-2"></div>
</div></div>

<div class="card mb-3 border-primary"><div class="card-body">
<h6 class="mb-3">📲 Majburiy yangilash (Force Update — Play Market)</h6>
<div class="form-text mb-2">Play Marketda yangi versiya chiqqanidan so'ng shu yerga yangi versiya raqamini (masalan, <b>1.0.3</b>) yozib saqlang. Eski versiyadagi foydalanuvchilarda ilova ochilganda <b>"Yangilash talab qilinadi"</b> oynasi chiqib, Play Marketga yo'naltiradi.</div>
<div class="mb-3">
<label class="form-label">Yo'lovchi ilovasi minimal versiyasi (Sarix Go)</label>
<input type="text" class="form-control" id="set-passenger-min-version" placeholder="1.0.0">
</div>
<div class="mb-3">
<label class="form-label">Haydovchi ilovasi minimal versiyasi (Sarix Driver)</label>
<input type="text" class="form-control" id="set-driver-min-version" placeholder="1.0.0">
</div>
<div class="form-text text-warning">⚠️ Ehtiyot bo'ling: faqat yangi versiya Google Play'da <b>Production</b>da tasdiqlanib chiqqanidan keyin o'zgartiring!</div>
</div></div>

<div class="card mb-3 border-warning"><div class="card-body">
<h6 class="mb-3">🛠 Texnik xizmat rejimi</h6>
<div class="form-text mb-2">Bot va mobil ilovalar <b>alohida</b> to'xtatiladi. Serverni
yangilashda ikkalasini ham belgilang.</div>
<div class="form-check">
<input class="form-check-input" type="checkbox" id="set-maintenance">
<label class="form-check-label" for="set-maintenance">
🤖 Telegram bot to'xtatilgan
</label>
<div class="form-text">Bot admindan boshqa hammaga "Texnik ishlar olib borilmoqda"
deb javob beradi. Mobil ilovalarga ta'sir qilmaydi.</div>
</div>
<div class="form-check mt-3">
<input class="form-check-input" type="checkbox" id="set-maintenance-apps">
<label class="form-check-label" for="set-maintenance-apps">
📱 Mobil ilovalar to'xtatilgan
</label>
<div class="form-text">Yo'lovchi va haydovchi ilovalari ochilganda to'xtatish ekranini
ko'rsatadi. Botga ta'sir qilmaydi.</div>
</div>
<div class="form-text text-danger mt-2">Ehtiyot bo'ling: yoqilgan paytda foydalanuvchilar
zakas bera olmaydi.</div>
</div></div>
</div>

<div class="col-lg-6">
<div class="card mb-3"><div class="card-body">
<h6 class="mb-3">⭐ Sodiqlik (loyalty)</h6>
<div class="mb-3">
<label class="form-label">Bir safar uchun ball</label>
<input type="number" class="form-control" id="set-loyalty-points">
</div>
<div class="mb-3">
<label class="form-label">Bonusga aylanish chegarasi (ball)</label>
<input type="number" class="form-control" id="set-loyalty-threshold">
</div>
<div class="mb-3">
<label class="form-label">Chegaraga yetganda beriladigan bonus (so'm)</label>
<input type="number" class="form-control" id="set-loyalty-reward">
</div>
<div class="mb-3">
<label class="form-label">Bir safarga ishlatilishi mumkin bo'lgan maksimal bonus (so'm)</label>
<input type="number" class="form-control" id="set-bonus-max">
</div>
</div></div>

<div class="card mb-3"><div class="card-body">
<h6 class="mb-3">👥 Taklif (referral)</h6>
<div class="mb-3">
<label class="form-label">Taklif qilgan uchun bonus (so'm)</label>
<input type="number" class="form-control" id="set-ref-referrer">
</div>
<div class="mb-3">
<label class="form-label">Taklif qilingan uchun bonus (so'm)</label>
<input type="number" class="form-control" id="set-ref-new">
</div>
<div class="mb-3">
<label class="form-label">Taklif qilingan necha safarda bonus oladi</label>
<input type="number" class="form-control" id="set-ref-rides">
</div>
<div class="mb-3">
<label class="form-label">Bir foydalanuvchi uchun maksimal taklif soni (0 = cheksiz)</label>
<input type="number" class="form-control" id="set-ref-max">
</div>
</div></div>
</div>
</div>
<button class="btn btn-primary" onclick="saveSettings()">Saqlash</button>
<div id="settings-result" class="mt-2"></div>"""

SETTINGS_JS = """<script>
// Every key the backend reads live. The page used to expose only the first four, so the
// eight loyalty/referral values — which decide how much bonus money is paid out — could
// be changed only with direct database access.
const SETTING_FIELDS=[
['set-commission','commission_percent'],
['set-trial-days','free_trial_days'],
['set-trial-limit','free_trial_limit'],
['set-min-balance','min_balance'],
['set-loyalty-points','loyalty_points_per_ride'],
['set-loyalty-threshold','loyalty_reward_threshold'],
['set-loyalty-reward','loyalty_reward_bonus'],
['set-bonus-max','bonus_max_per_ride'],
['set-ref-referrer','referral_referrer_bonus'],
['set-ref-new','referral_new_user_bonus'],
['set-ref-rides','referral_new_user_max_rides'],
['set-ref-max','referral_max_rewarded'],
['set-ai-auto-max','ai_topup_auto_max_amount']
];
const VERSION_FIELDS=[
['set-passenger-min-version','passenger_min_version'],
['set-driver-min-version','driver_min_version']
];
// Boolean switches: [checkbox id, setting key, label used in the confirm dialog].
// Two independent flags — the bot and the apps are paused separately, and checking both is
// how you pause everything.
const MAINTENANCE_FIELDS=[
['set-maintenance','maintenance_mode','Telegram bot'],
['set-maintenance-apps','maintenance_mode_apps','mobil ilovalar']
];
function fmtCard(v){
const d=String(v||'').replace(/\\D/g,'');
return d.replace(/(\\d{4})(?=\\d)/g,'$1 ');
}
function loadSettings(){
fetch('/admin/api/settings').then(r=>r.json()).then(d=>{
if(!d||d.error){adminError(d&&d.error?d.error:'Sozlamalarni yuklab bo\\'lmadi');return;}
// `??`, not `||`: 0 is a legal value for these settings, and `||` displayed a saved
// 0% commission as 10% — then the next Save wrote that 10% back.
SETTING_FIELDS.forEach(([id,key])=>{const el=document.getElementById(id);if(el)el.value=d[key]??'';});
VERSION_FIELDS.forEach(([id,key])=>{const el=document.getElementById(id);if(el)el.value=d[key]??'1.0.0';});
const cardEl=document.getElementById('set-topup-card');
if(cardEl)cardEl.value=fmtCard(d.topup_card_number||'');
const holderEl=document.getElementById('set-topup-holder');
if(holderEl)holderEl.value=d.topup_card_holder||'';
const aiEl=document.getElementById('set-ai-auto-approve');
if(aiEl)aiEl.checked=!!d.ai_topup_auto_approve;
const aiNote=document.getElementById('set-ai-vision-status');
if(aiNote&&!d.ai_vision_configured){
aiNote.textContent='⚠️ Avto-tasdiqlash ishlashi uchun Railway sozlamalarida OPENAI_API_KEY kiritilgan bo\\'lishi kerak.';
}
const used=document.getElementById('set-trial-used');
if(used)used.textContent=fmtNum(d.free_trial_granted_count);
MAINTENANCE_FIELDS.forEach(([id,key])=>{const el=document.getElementById(id);if(el)el.checked=!!d[key];});
}).catch(()=>adminError('Sozlamalarni yuklab bo\\'lmadi'));
}
function saveSettings(){
const out=document.getElementById('settings-result');
const body={};
for(const [id,key] of SETTING_FIELDS){
const el=document.getElementById(id);
if(!el)continue;
const raw=String(el.value).trim();
// Validate here instead of shipping NaN -> JSON null to the server.
if(!/^\\d+$/.test(raw)){out.innerHTML='<div class="alert alert-danger">"'+esc(el.previousElementSibling?el.previousElementSibling.textContent:key)+'" butun son bo\\'lishi kerak (bo\\'sh qoldirmang)</div>';el.focus();return;}
body[key]=parseInt(raw,10);
}
for(const [id,key] of VERSION_FIELDS){
const el=document.getElementById(id);
if(!el)continue;
const raw=String(el.value).trim().replace(/^[vV]/,'');
if(!/^\\d+\\.\\d+\\.\\d+$/.test(raw)){out.innerHTML='<div class="alert alert-danger">"'+esc(el.previousElementSibling?el.previousElementSibling.textContent:key)+'" versiya formati xato (masalan: 1.0.3)</div>';el.focus();return;}
body[key]=raw;
}
const cardEl=document.getElementById('set-topup-card');
if(cardEl){
const digits=String(cardEl.value||'').replace(/\\D/g,'');
if(digits&&digits.length!==16){out.innerHTML='<div class="alert alert-danger">Karta raqami aniq 16 ta raqamdan iborat bo\\'lishi kerak</div>';cardEl.focus();return;}
body.topup_card_number=digits;
}
const holderEl=document.getElementById('set-topup-holder');
if(holderEl)body.topup_card_holder=String(holderEl.value||'').trim();
const aiEl=document.getElementById('set-ai-auto-approve');
if(aiEl)body.ai_topup_auto_approve=!!aiEl.checked;
// Confirm ONCE, listing exactly what is being paused. Two separate confirms for two
// checkboxes trained the operator to click through them, which defeats the point.
const turningOn=[];
for(const [id,,label] of MAINTENANCE_FIELDS){
const el=document.getElementById(id);
if(el&&el.checked)turningOn.push(label);
}
if(turningOn.length&&!confirm('Texnik xizmat rejimi YOQILADI: '+turningOn.join(' va ')+'.\\n\\nDavom etilsinmi?'))return;
for(const [id,key] of MAINTENANCE_FIELDS){
const el=document.getElementById(id);
if(el)body[key]=el.checked;
}
fetch('/admin/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json()).then(d=>{
out.innerHTML='<div class="alert alert-'+(d.error?'danger':'success')+'">'+esc(d.detail||d.error||'Saqlandi')+'</div>';
if(!d.error)loadSettings();
}).catch(()=>{out.innerHTML='<div class="alert alert-danger">Saqlashda xatolik</div>';});
}
function grantBulkBonusDays(){
const out=document.getElementById('grant-bonus-result');
const btn=document.getElementById('btn-grant-bonus');
const raw=String(document.getElementById('grant-bonus-days').value||'').trim();
if(!/^\\d+$/.test(raw)){out.innerHTML='<div class="alert alert-danger">Kunlar soni butun son bo\\'lishi kerak</div>';return;}
const days=parseInt(raw,10);
if(days<1||days>365){out.innerHTML='<div class="alert alert-danger">Kunlar soni 1 dan 365 gacha bo\\'lishi kerak</div>';return;}
const scopeEl=document.getElementById('grant-bonus-scope');
const scope=scopeEl.value;
const scopeText=scopeEl.options[scopeEl.selectedIndex].text;
const notify=document.getElementById('grant-bonus-notify').checked;
if(!confirm(scopeText+' +'+days+' kun bepul bonus qo\\'shilsinmi?'))return;
btn.disabled=true;
out.innerHTML='<div class="text-muted small">Bajarilmoqda...</div>';
fetch('/admin/api/drivers/grant-bonus-days',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({days,scope,notify})})
.then(r=>r.json()).then(d=>{
out.innerHTML='<div class="alert alert-'+(d.error?'danger':'success')+'">'+esc(d.detail||d.error||'Bajarildi')+'</div>';
}).catch(()=>{
out.innerHTML='<div class="alert alert-danger">Xatolik yuz berdi</div>';
}).finally(()=>{btn.disabled=false;});
}
loadSettings();
</script>"""


# Sidebar entries, in display order. Kept as data so the current page can be highlighted
# (the stylesheet always had a `.sidebar a.active` rule, but nothing ever set the class).
NAV_ITEMS = (
    ("/admin/", "Dashboard"),
    ("/admin/statistics", "📊 Statistika"),
    ("/admin/drivers", "Haydovchilar"),
    ("/admin/passengers", "Yo'lovchilar"),
    ("/admin/orders", "Buyurtmalar"),
    ("/admin/push", "Push xabar"),
    ("/admin/push-log", "🔔 Push diagnostika"),
    ("/admin/routes", "Yo'nalishlar"),
    ("/admin/payments", "💳 To'lovlar"),
    ("/admin/settings", "Sozlamalar"),
    ("/admin/audit", "🧾 Audit jurnali"),
)


def render_nav(active=""):
    """Build the sidebar, marking `active` (a path from NAV_ITEMS) as current."""
    links = []
    for href, label in NAV_ITEMS:
        cls = ' class="active"' if href == active else ""
        links.append(f'<a href="{href}"{cls}>{label}</a>')
    return "\n".join(links)


def render_page(title, content, extra_js="", active="", csrf_token=""):
    """Render a page using the base template.

    `csrf_token` is rendered into the logout form server-side: it used to be filled only
    by an inline DOMContentLoaded handler, so with that script blocked logout was a
    permanent 403.
    """
    from html import escape

    return BASE_HTML.format(
        title=title,
        content=content,
        nav=render_nav(active),
        csrf_token=escape(csrf_token or "", quote=True),
        bootstrap_css=BOOTSTRAP_CSS,
        bootstrap_js=BOOTSTRAP_JS,
        extra_js=extra_js,
    )


AUDIT_HTML = """<h2>🧾 Audit jurnali</h2>
<p class="text-muted">Panelda bajarilgan har bir muhim amal shu yerda yozib boriladi:
kim, qachon, qaysi IP dan. Bu jurnal faqat o'qish uchun — o'zgartirilmaydi va o'chirilmaydi.</p>
<div class="mb-3">
<select class="form-select w-auto d-inline" id="audit-action" onchange="loadAudit()">
<option value="">Barcha amallar</option>
<option value="auth.">Kirish / chiqish</option>
<option value="driver.">Haydovchi amallari</option>
<option value="driver.balance_adjust">Balans o'zgarishi</option>
<option value="user.">Yo'lovchi amallari</option>
<option value="route.">Narx o'zgarishi</option>
<option value="settings.">Sozlama o'zgarishi</option>
<option value="push.">Push xabarlar</option>
</select>
<select class="form-select w-auto d-inline ms-1" id="audit-limit" onchange="loadAudit()">
<option value="200">Oxirgi 200</option>
<option value="500">Oxirgi 500</option>
<option value="50">Oxirgi 50</option>
</select>
<span class="ms-2 text-muted" id="audit-count"></span>
</div>
<div class="table-responsive">
<table class="table table-striped table-sm" id="audit-table">
<thead><tr><th>ID</th><th>Sana</th><th>Kim</th><th>Amal</th><th>Obyekt</th><th>IP</th><th>Tafsilot</th></tr></thead>
<tbody></tbody>
</table>
</div>"""

AUDIT_JS = """<script>
const AUDIT_LABELS={'auth.login_success':'Kirdi','auth.login_failure':'Kirish xato','auth.logout':'Chiqdi','auth.rate_limited':'Cheklandi','driver.verify':'Haydovchi tasdiqlandi','driver.reject':'Haydovchi rad etildi','driver.block':'Haydovchi bloklandi','driver.unblock':'Haydovchi blokdan chiqdi','driver.create':'Haydovchi qo\\'shildi','driver.balance_adjust':'Balans o\\'zgardi','user.block':'Yo\\'lovchi bloklandi','user.unblock':'Yo\\'lovchi blokdan chiqdi','route.update':'Narx o\\'zgardi','settings.update':'Sozlama o\\'zgardi','push.send':'Push yuborildi'};
// Turn the stored JSON detail blob into something readable instead of dumping it raw.
function auditDetails(raw){
if(!raw)return '';
let o;
try{o=JSON.parse(raw);}catch(e){return esc(String(raw));}
if(!o||typeof o!=='object')return esc(String(raw));
const label={amount:'summa',balance_after:'yangi balans',idempotency_key:'kalit',phone:'telefon',username:'login',recipients:'qabul qiluvchilar',sent_count:'yuborildi',push_sent:'push',telegram_sent:'telegram',unreached:'yetmadi',announcement_id:'xabar ID',before:'oldin',after:'keyin',changes:"o'zgarishlar",recipient_type:'turi',is_verified:'tasdiqlangan',telegram_queued:'telegram navbatda'};
const parts=[];
for(const [k,v] of Object.entries(o)){
if(v===null||v===''||(typeof v==='object'&&!Object.keys(v||{}).length))continue;
const name=label[k]||k;
const val=(typeof v==='object')?JSON.stringify(v):String(v);
parts.push(esc(name)+': '+esc(typeof v==='number'?fmtNum(v):val));
}
return parts.join(' · ');
}
function loadAudit(){
const act=document.getElementById('audit-action').value;
const lim=document.getElementById('audit-limit').value;
fetch('/admin/api/audit?action='+encodeURIComponent(act)+'&limit='+encodeURIComponent(lim)).then(r=>r.json()).then(payload=>{
const tb=document.querySelector('#audit-table tbody');
tb.innerHTML='';
const data=Array.isArray(payload)?payload:[];
if(!Array.isArray(payload))adminError(payload&&payload.error?payload.error:'Jurnalni yuklab bo\\'lmadi');
document.getElementById('audit-count').textContent=data.length+' ta yozuv'+(data.length>=Number(lim)?' (eng yangilari — cheklov '+lim+')':'');
if(!data.length)tb.innerHTML='<tr><td colspan="7" class="text-muted">Yozuv yo\\'q</td></tr>';
data.forEach(r=>{
const label=AUDIT_LABELS[r.action]||r.action;
const money=r.action==='driver.balance_adjust';
const target=r.target_type?esc(r.target_type)+(r.target_id?' #'+esc(r.target_id):''):'-';
tb.innerHTML+=`<tr${money?' class="table-warning"':''}><td>${Number(r.id)}</td><td class="small">${esc(fmtDt(r.created_at))}</td><td>${esc(r.admin_username||'')}</td><td>${esc(label)}</td><td>${target}</td><td class="small">${esc(r.remote_ip||'-')}</td><td class="small text-muted" style="max-width:380px;word-break:break-word">${auditDetails(r.details)}</td></tr>`;
});
}).catch(()=>adminError('Jurnalni yuklab bo\\'lmadi'));
}
loadAudit();
</script>"""

PAYMENTS_HTML = """<div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
<h2 class="mb-0">💳 To'lovlar tarixi va cheklar arxivi</h2>
<button class="btn btn-outline-secondary btn-sm" type="button" onclick="loadPayments()">🔄 Yangilash</button>
</div>
<p class="text-muted small mb-3">Haydovchilar ilova va Telegram bot orqali yuborgan barcha to'lovlar, summalar, aniq vaqtlar va chek rasmlari arxivi.</p>

<!-- Summary KPI Cards -->
<div class="row g-2 mb-3">
  <div class="col-6 col-md-3"><div class="stat-card bg-success py-3"><h6 class="mb-1">📅 Bugun tasdiqlangan</h6><h4 class="mb-0" id="ps-today-sum">...</h4><small id="ps-today-cnt">0 ta</small></div></div>
  <div class="col-6 col-md-3"><div class="stat-card bg-primary py-3"><h6 class="mb-1">📆 Oxirgi 7 kun</h6><h4 class="mb-0" id="ps-week-sum">...</h4><small id="ps-week-cnt">0 ta</small></div></div>
  <div class="col-6 col-md-3"><div class="stat-card bg-info py-3"><h6 class="mb-1">🗓 Bu oy</h6><h4 class="mb-0" id="ps-month-sum">...</h4><small id="ps-month-cnt">0 ta</small></div></div>
  <div class="col-6 col-md-3"><div class="stat-card bg-dark py-3"><h6 class="mb-1">💰 Jami arxiv</h6><h4 class="mb-0" id="ps-all-sum">...</h4><small id="ps-all-cnt">0 ta</small></div></div>
</div>

<!-- Quick Status Pills -->
<div class="filter-pills mb-3" id="pay-status-pills">
  <button type="button" class="btn btn-dark" data-st="all" onclick="setPayStatus('all')">Barchasi (Arxiv) <span class="badge bg-secondary ms-1" id="pc-all">0</span></button>
  <button type="button" class="btn btn-outline-warning text-dark fw-semibold" data-st="pending" onclick="setPayStatus('pending')">⏳ Kutilmoqda <span class="badge bg-warning text-dark ms-1" id="pc-pending">0</span></button>
  <button type="button" class="btn btn-outline-success" data-st="approved" onclick="setPayStatus('approved')">✅ Tasdiqlangan <span class="badge bg-success ms-1" id="pc-approved">0</span></button>
  <button type="button" class="btn btn-outline-danger" data-st="rejected" onclick="setPayStatus('rejected')">❌ Rad etilgan <span class="badge bg-danger ms-1" id="pc-rejected">0</span></button>
  <button type="button" class="btn btn-outline-secondary" data-st="cancelled" onclick="setPayStatus('cancelled')">🚫 Muddati o'tgan <span class="badge bg-secondary ms-1" id="pc-cancelled">0</span></button>
</div>

<!-- Search & Filters -->
<div class="card card-body shadow-sm mb-3 py-2 px-3">
  <div class="row g-2 align-items-center">
    <div class="col-12 col-md-5">
      <div class="input-group input-group-sm">
        <span class="input-group-text bg-light">🔎</span>
        <input type="text" class="form-control" id="pay-search" placeholder="Haydovchi ismi, telefoni, mashina raqami yoki chek #ID...">
        <button class="btn btn-outline-secondary" type="button" onclick="clearPaySearch()">✕</button>
      </div>
    </div>
    <div class="col-6 col-md-2">
      <select class="form-select form-select-sm" id="pay-period" onchange="loadPayments(1)">
        <option value="all">Barcha vaqt</option>
        <option value="today">Bugun</option>
        <option value="week">Oxirgi 7 kun</option>
        <option value="month">Bu oy</option>
      </select>
    </div>
    <div class="col-6 col-md-2">
      <select class="form-select form-select-sm" id="pay-provider" onchange="loadPayments(1)">
        <option value="all">Barcha manbalar</option>
        <option value="manual_app">📱 Ilova (chek)</option>
        <option value="manual_bot">🤖 Telegram bot</option>
        <option value="atmos">💳 Atmos</option>
        <option value="click">💳 Click</option>
      </select>
    </div>
    <div class="col-12 col-md-3 text-md-end">
      <span class="badge bg-warning text-dark me-1" id="pay-pending-count" style="display:none"></span>
      <span class="small text-muted" id="pay-filter-sum"></span>
    </div>
  </div>
</div>

<input type="hidden" id="pay-status" value="all">

<div class="table-responsive bg-white rounded shadow-sm">
<table class="table table-hover table-sm align-middle mb-0" id="payments-table">
<thead class="table-light"><tr><th>ID</th><th>Haydovchi</th><th>Summa</th><th>Manba</th><th>Holat</th><th>Chek arxivi</th><th>Yuborilgan vaqt</th><th>Tasdiqlangan / Amal</th></tr></thead>
<tbody></tbody>
</table>
</div>
<div id="payments-pager" class="mt-2"></div>
<div class="modal fade" id="receipt-modal" tabindex="-1">
<div class="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
<div class="modal-content">
<div class="modal-header">
  <h5 class="modal-title" id="receipt-modal-title">🧾 To'lov cheki (Arxiv)</h5>
  <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
</div>
<div class="modal-body text-center">
  <div id="receipt-meta" class="text-start small bg-light border rounded p-2 mb-3"></div>
  <div id="receipt-body">Yuklanmoqda...</div>
</div>
<div class="modal-footer">
  <a id="receipt-download-btn" href="#" class="btn btn-sm btn-outline-primary" style="display:none" target="_blank" rel="noopener">⬇️ Chekni yuklab olish</a>
  <button type="button" class="btn btn-sm btn-secondary" data-bs-dismiss="modal">Yopish</button>
</div>
</div>
</div>
</div>"""

PAYMENTS_JS = """<script>
const PAY_STATUS={pending:{l:'Kutilmoqda',c:'bg-warning text-dark'},processing:{l:'Ishlanmoqda',c:'bg-info'},approved:{l:'Tasdiqlangan',c:'bg-success'},rejected:{l:'Rad etilgan',c:'bg-danger'},cancelled:{l:"Muddati o'tgan",c:'bg-secondary'}};
const PAY_PROVIDER={manual_app:'📱 Ilova',manual_bot:'🤖 Telegram',atmos:'💳 Atmos',click:'💳 Click'};
let payPage=1;
let payItemsById={};

function setPayStatus(val){
  document.getElementById('pay-status').value=val;
  syncPayPills(val);
  loadPayments(1);
}
function syncPayPills(val){
  document.querySelectorAll('#pay-status-pills button[data-st]').forEach(btn=>{
    const f=btn.getAttribute('data-st');
    const active=(f===val);
    if(f==='all')btn.className=active?'btn btn-dark':'btn btn-outline-dark';
    else if(f==='pending')btn.className=active?'btn btn-warning text-dark fw-bold':'btn btn-outline-warning text-dark fw-semibold';
    else if(f==='approved')btn.className=active?'btn btn-success':'btn btn-outline-success';
    else if(f==='rejected')btn.className=active?'btn btn-danger':'btn btn-outline-danger';
    else if(f==='cancelled')btn.className=active?'btn btn-secondary':'btn btn-outline-secondary';
  });
}
function clearPaySearch(){
  const el=document.getElementById('pay-search');
  if(el){el.value='';loadPayments(1);}
}
function loadPayments(page){
  payPage=page||payPage;
  const st=document.getElementById('pay-status').value||'all';
  const q=(document.getElementById('pay-search')||{}).value||'';
  const period=(document.getElementById('pay-period')||{}).value||'all';
  const provider=(document.getElementById('pay-provider')||{}).value||'all';
  syncPayPills(st);
  const qs='status='+encodeURIComponent(st)+'&page='+payPage+'&q='+encodeURIComponent(q.trim())+'&period='+encodeURIComponent(period)+'&provider='+encodeURIComponent(provider);
  fetch('/admin/api/payments?'+qs).then(r=>r.json()).then(d=>{
    if(!d||d.error||!Array.isArray(d.items)){adminError(d&&d.error?d.error:'To\\'lovlarni yuklab bo\\'lmadi');return;}
    const badge=document.getElementById('pay-pending-count');
    if(badge){
      badge.textContent=d.pending_total?d.pending_total+' ta kutilmoqda':'';
      badge.style.display=d.pending_total?'':'none';
    }
    if(d.counts){
      ['all','pending','approved','rejected','cancelled'].forEach(k=>{
        const el=document.getElementById('pc-'+k);
        if(el&&d.counts[k]!==undefined)el.textContent=fmtNum(d.counts[k]);
      });
    }
    if(d.summary){
      const s=d.summary;
      const setT=(id,v)=>{const el=document.getElementById(id);if(el)el.textContent=v;};
      setT('ps-today-sum',fmtNum(s.today_total)+" so'm");
      setT('ps-today-cnt',fmtNum(s.today_count)+' ta to\\'lov');
      setT('ps-week-sum',fmtNum(s.week_total)+" so'm");
      setT('ps-week-cnt',fmtNum(s.week_count)+' ta to\\'lov');
      setT('ps-month-sum',fmtNum(s.month_total)+" so'm");
      setT('ps-month-cnt',fmtNum(s.month_count)+' ta to\\'lov');
      setT('ps-all-sum',fmtNum(s.all_approved_total)+" so'm");
      setT('ps-all-cnt',fmtNum(s.all_approved_count)+' ta to\\'lov');
      setT('pay-filter-sum',d.total?('Filtrda: '+fmtNum(d.total)+' ta · '+fmtNum(s.filtered_approved_total)+" so'm"):'');
    }
    const tb=document.querySelector('#payments-table tbody');
    tb.innerHTML='';
    payItemsById={};
    if(!d.items.length)tb.innerHTML='<tr><td colspan="8" class="text-muted text-center py-4">To\\'lov topilmadi</td></tr>';
    d.items.forEach(p=>{
      payItemsById[p.id]=p;
      const stInfo=PAY_STATUS[p.status]||{l:p.status,c:'bg-secondary'};
      const who=`<div><a href="/admin/drivers?driver_id=${Number(p.driver_id)}" class="fw-semibold text-decoration-none text-dark">${esc(p.driver_name||('#'+Number(p.driver_id)))}</a>${p.driver_blocked?' <span class="badge bg-danger">🚫</span>':''}</div>`+
        `<div class="text-muted small">${esc(p.driver_phone||'')}${p.driver_car?' · '+esc(p.driver_car):''} · balans: ${fmtNum(p.driver_balance)}</div>`;
      const amtHtml=p.amount>0
        ? `<b>${fmtNum(p.amount)}</b> so'm`
        : '<span class="badge bg-warning text-dark">Chekda ko\\'ring</span>';
      const bonusNote=p.bonus_amount?`<div class="text-success small">+${fmtNum(p.bonus_amount)} bonus</div>`:'';
      const receipt=p.has_receipt
        ? `<div class="d-flex gap-1 align-items-center">
             <button class="btn btn-sm btn-outline-primary" onclick="showReceipt(${Number(p.id)})">🧾 Ko'rish</button>
             <a class="btn btn-sm btn-outline-secondary" href="/admin/api/payments/${Number(p.id)}/receipt?download=1" title="Yuklab olish">⬇️</a>
           </div>`
        : '<span class="text-muted small">yo\\'q</span>';
      const act=p.status==='pending'
        ? `<div class="d-flex gap-1 flex-wrap">
             <button class="btn btn-sm btn-success" onclick="approvePayment(${Number(p.id)},${Number(p.amount)})">✅ Tasdiqlash</button>
             <button class="btn btn-sm btn-outline-danger" onclick="rejectPayment(${Number(p.id)})">❌ Rad</button>
           </div>`
        : `<span class="text-muted small">${p.processed_at?esc(fmtDt(p.processed_at)):'—'}</span>`;
      const rowCls=p.status==='pending'?'table-warning':'';
      tb.innerHTML+=`<tr class="${rowCls}"><td class="fw-bold">#${Number(p.id)}</td><td>${who}</td><td>${amtHtml}${bonusNote}</td><td class="small">${esc(PAY_PROVIDER[p.provider]||p.provider)}</td><td><span class="badge ${stInfo.c}">${esc(stInfo.l)}</span></td><td>${receipt}</td><td class="small">${esc(fmtDt(p.created_at))}</td><td>${act}</td></tr>`;
    });
    renderPager('payments-pager',d,loadPayments);
  }).catch(()=>adminError('To\\'lovlarni yuklab bo\\'lmadi'));
}
function showReceipt(id){
  const p=payItemsById[id];
  const titleEl=document.getElementById('receipt-modal-title');
  const metaEl=document.getElementById('receipt-meta');
  const body=document.getElementById('receipt-body');
  const dlBtn=document.getElementById('receipt-download-btn');
  if(titleEl)titleEl.textContent='🧾 To\\'lov cheki #'+id;
  if(metaEl){
    if(p){
      const stInfo=PAY_STATUS[p.status]||{l:p.status,c:'bg-secondary'};
      metaEl.innerHTML=`<div class="row g-1">
        <div class="col-md-6"><b>Haydovchi:</b> ${esc(p.driver_name||('#'+p.driver_id))} (${esc(p.driver_phone||'-')})</div>
        <div class="col-md-6"><b>Summa:</b> ${p.amount?fmtNum(p.amount)+" so'm":'Aniqlanmagan'} · <span class="badge ${stInfo.c}">${esc(stInfo.l)}</span></div>
        <div class="col-md-6"><b>Yuborilgan:</b> ${esc(fmtDt(p.created_at)||'-')}</div>
        <div class="col-md-6"><b>Qayta ishlangan:</b> ${esc(fmtDt(p.processed_at)||'-')} · <b>Manba:</b> ${esc(PAY_PROVIDER[p.provider]||p.provider)}</div>
      </div>`;
    }else{
      metaEl.innerHTML='';
    }
  }
  if(dlBtn){
    dlBtn.href='/admin/api/payments/'+id+'/receipt?download=1';
    dlBtn.style.display='';
  }
  body.innerHTML='Yuklanmoqda...';
  bootstrap.Modal.getOrCreateInstance(document.getElementById('receipt-modal')).show();
  const img=new Image();
  img.style.maxWidth='100%';
  img.style.maxHeight='70vh';
  img.style.borderRadius='8px';
  img.onload=()=>{body.innerHTML='';body.appendChild(img);};
  img.onerror=()=>{body.innerHTML='<div class="alert alert-warning mb-0">Kvitansiyani yuklab bo\\'lmadi. Eski to\\'lov bo\\'lsa, fayl arxivlanmasdan oldin o\\'chib ketgan bo\\'lishi mumkin.</div>';};
  img.src='/admin/api/payments/'+id+'/receipt';
}
const _payInFlight={};
function approvePayment(id,amount){
  if(_payInFlight[id]){alert('Iltimos kutib turing...');return;}
  let finalAmount=Number(amount)||0;
  if(finalAmount<=0){
    const raw=prompt("Chek summasi avtomatik aniqlanmagan.\\nChekda ko'rsatilgan aniq summani kiriting (masalan: 50000):");
    if(raw===null)return;
    const cleaned=String(raw).replace(/[\\s\\u00a0’',]/g,'');
    if(!/^\\d+$/.test(cleaned)||parseInt(cleaned,10)<=0){alert("Summa noto'g'ri. Faqat musbat raqam kiriting.");return;}
    finalAmount=parseInt(cleaned,10);
  }
  if(!confirm('To\\'lovni tasdiqlaysizmi?\\n\\n'+fmtNum(finalAmount)+" so'm haydovchi balansiga qo'shiladi.\\nBu amalni bekor qilish mumkin emas."))return;
  _payInFlight[id]=true;
  const opts={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({amount:finalAmount})};
  fetch('/admin/api/payments/'+id+'/approve',opts).then(r=>r.json()).then(d=>{
    alert(d.detail||d.error||'OK');loadPayments();
  }).catch(()=>alert('Xatolik')).finally(()=>{delete _payInFlight[id];});
}
function rejectPayment(id){
  if(_payInFlight[id]){alert('Iltimos kutib turing...');return;}
  if(!confirm('To\\'lovni rad etamizmi? Haydovchiga xabar boradi.'))return;
  _payInFlight[id]=true;
  fetch('/admin/api/payments/'+id+'/reject',{method:'POST'}).then(r=>r.json()).then(d=>{
    alert(d.detail||d.error||'OK');loadPayments();
  }).catch(()=>alert('Xatolik')).finally(()=>{delete _payInFlight[id];});
}
const paySearchEl=document.getElementById('pay-search');
if(paySearchEl)paySearchEl.addEventListener('input',debounce(()=>loadPayments(1),350));
loadPayments(1);
</script>"""

CSRF_ERROR_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Sessiya eskirgan - Sarix Go Admin</title>
<link rel="stylesheet" href="{bootstrap_css}">
</head>
<body class="bg-light">
<div class="container">
<div class="row justify-content-center mt-5">
<div class="col-md-5">
<div class="card shadow"><div class="card-body p-4 text-center">
<h5 class="mb-3">Sessiya eskirgan</h5>
<p class="text-muted">Xavfsizlik tekshiruvi (CSRF) o'tmadi. Bu ko'pincha sahifa uzoq vaqt
ochiq qolganda yoki ikkita oynada bir vaqtda ishlaganda bo'ladi.</p>
<a class="btn btn-primary" href="/admin/login">Qaytadan kirish</a>
</div></div>
</div>
</div>
</div>
</body>
</html>"""


def render_csrf_error():
    """Styled page for a failed CSRF check.

    This used to be `web.Response(text="CSRF validation failed")` — a bare plain-text
    dead end with no way back to the login form.
    """
    return CSRF_ERROR_HTML.format(bootstrap_css=BOOTSTRAP_CSS)


def render_login(error="", csrf_token=""):
    """Render the login page."""
    from html import escape

    error_html = ""
    if error:
        error_html = '<div class="alert alert-danger">{}</div>'.format(escape(error))
    return LOGIN_HTML.format(
        bootstrap_css=BOOTSTRAP_CSS,
        error=error_html,
        csrf_token=escape(csrf_token, quote=True),
    )
