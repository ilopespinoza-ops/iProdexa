// ================== iProdexa – Frontend ==================
const $ = s => document.querySelector(s);

let me = null;
let productos = [];
let carrito = [];
let clientes = [];
let rango = 'mes';
let metodo = 'efectivo';
let busquedaInv = '';
let catInv = null;
let busquedaCli = '';

const Q = n => 'Q' + Number(n).toFixed(2);

async function api(path, opts = {}) {
  const cfg = { headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', ...opts };
  if (cfg.body) cfg.body = JSON.stringify(cfg.body);
  const res = await fetch('/api' + path, cfg);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Error del servidor');
  return data;
}

// ---------- Login con teclado numérico y botones de usuario ----------
let pin = '';
let usuarioSeleccionado = null;

function pintarPin() {
  $('#pin-display').textContent = '•'.repeat(pin.length);
}

async function cargarUsuariosLogin() {
  try {
    const users = await api('/usuarios/nombres');
    $('#user-buttons').innerHTML = users.map(u =>
      `<button class="user-btn${usuarioSeleccionado === u.username ? ' selected' : ''}" data-u="${u.username}">
         <span class="ub-avatar">${(u.nombre || u.username).charAt(0).toUpperCase()}</span> ${u.username}
       </button>`).join('') || '<p class="empty-hint">No hay usuarios.</p>';
    document.querySelectorAll('.user-btn').forEach(b => b.addEventListener('click', () => {
      usuarioSeleccionado = b.dataset.u;
      document.querySelectorAll('.user-btn').forEach(x => x.classList.toggle('selected', x.dataset.u === usuarioSeleccionado));
    }));
  } catch (e) {
    $('#user-buttons').innerHTML = '<p class="empty-hint">No se pudieron cargar los usuarios: ' + e.message + '</p>';
  }
}

document.addEventListener('click', e => {
  const b = e.target.closest('#keypad button');
  if (!b) return;
  const k = b.dataset.k;
  if (k === 'C') pin = '';
  else if (k === 'del') pin = pin.slice(0, -1);
  else if (pin.length < 8) pin += k;
  pintarPin();
});

async function login() {
  const username = usuarioSeleccionado;
  $('#login-error').textContent = '';
  if (!username) { $('#login-error').textContent = 'Selecciona un usuario'; return; }
  try {
    me = await api('/login', { method: 'POST', body: { username, pin } });
    pin = '';
    pintarPin();
    entrarApp();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
}
$('#btn-login').addEventListener('click', login);

// ---------- Paso 1 del login: verificar el CUE de la empresa ----------
async function verificarCUE() {
  const cue = $('#cue-input').value.trim().toUpperCase();
  $('#cue-error').textContent = '';
  if (!cue) { $('#cue-error').textContent = 'Escribe el CUE de tu empresa'; return; }
  try {
    const emp = await api('/empresa/cue', { method: 'POST', body: { cue } });
    $('#cue-step').hidden = true;
    $('#user-step').hidden = false;
    $('#empresa-nombre').textContent = '🏢 ' + (emp.nombre_comercial || emp.razon_social);
    usuarioSeleccionado = null;
    pin = ''; pintarPin();
    await cargarUsuariosLogin();
  } catch (err) {
    $('#cue-error').textContent = err.message;
  }
}
$('#btn-cue').addEventListener('click', verificarCUE);
$('#cue-input').addEventListener('keydown', e => { if (e.key === 'Enter') verificarCUE(); });
$('#btn-cambiar-empresa').addEventListener('click', e => {
  e.preventDefault();
  $('#user-step').hidden = true;
  $('#cue-step').hidden = false;
  $('#cue-input').value = '';
  $('#user-buttons').innerHTML = '';
  usuarioSeleccionado = null;
  pin = ''; pintarPin();
});

// ---------- Shell de la app ----------
const TABS = [
  { id: 'inicio', nombre: 'Inicio', icono: '🏠' },
  { id: 'ventas', nombre: 'Ventas', icono: '💰' },
  { id: 'inventario', nombre: 'Inventario', icono: '📦' },
  { id: 'traslados', nombre: 'Traslados', icono: '🚚' },
  { id: 'compras', nombre: 'Compras', icono: '🧾', admin: true },
  { id: 'reportes', nombre: 'Reportes', icono: '📊' },
  { id: 'clientes', nombre: 'Clientes', icono: '👥' },
  { id: 'usuarios', nombre: 'Usuarios', icono: '👤', admin: true },
  { id: 'vendedores', nombre: 'Vendedores', icono: '🧑‍💼', admin: true },
  { id: 'config', nombre: 'Config', icono: '⚙️', admin: true }
];

let empresaInfo = null; // tipo de empresa, giro y establecimientos (bodegas)

async function entrarApp() {
  $('#landing').hidden = true;
  $('#app').hidden = false;
  $('#greeting').textContent = 'Hola, ' + (me.email || me.username);
  empresaInfo = await api('/empresa').catch(() => null);
  const tabs = TABS.filter(t => !t.admin || me.rol === 'admin');
  $('#tabs').innerHTML = tabs.map(t =>
    `<button class="tab" data-tab="${t.id}">${t.icono} ${t.nombre}</button>`).join('');
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => seleccionarTab(b.dataset.tab)));
  $('#btn-volver-inicio') && $('#btn-volver-inicio').addEventListener('click', () => seleccionarTab('inicio'));
  seleccionarTab('inicio');
  // Alertas de inventario: stock bajo, sin stock y vencimientos
  api('/alertas').then(a => {
    const msgs = [];
    if (a.bajo.length) msgs.push('⚠️ STOCK BAJO: ' + a.bajo.map(x => `${x.nombre} (${x.stock})`).join(', '));
    if (a.sin.length) msgs.push('⛔ SIN STOCK: ' + a.sin.map(x => x.nombre).join(', '));
    if (a.vence.length) msgs.push('⏳ VENCE EN MENOS DE 7 DÍAS: ' + a.vence.map(x => `${x.nombre} (${new Date(x.fecha_vencimiento).toLocaleDateString('es-GT')})`).join(', '));
    if (a.vencidos.length) msgs.push('🚫 VENCIDOS: ' + a.vencidos.map(x => `${x.nombre} (${new Date(x.fecha_vencimiento).toLocaleDateString('es-GT')})`).join(', '));
    if (msgs.length) alert('🔔 ALERTAS DE INVENTARIO\n\n' + msgs.join('\n'));
  }).catch(() => {});
}

$('#btn-logout').addEventListener('click', async () => {
  // No deja cerrar sesión si la caja sigue abierta: primero obliga a hacer el cierre en Ventas
  try {
    const caja = await api('/caja/estado');
    if (caja.abierta) {
      alert('🔒 No puedes cerrar sesión: la caja está ABIERTA.\nVe al apartado de Ventas y realiza el CIERRE DE CAJA primero.');
      return;
    }
  } catch (e) { /* si falla la consulta, deja salir con normalidad */ }
  await api('/logout', { method: 'POST' }).catch(() => {});
  location.reload();
});

// Selecciona un apartado desde el menú Inicio o desde las pestañas de arriba
function seleccionarTab(id) {
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x.dataset.tab === id));
  // En el menú Inicio se ocultan la barra de pestañas y el botón de regreso
  const esInicio = (id === 'inicio');
  $('#tabs').hidden = esInicio;
  $('.home-bar') && ($('.home-bar').hidden = esInicio);
  render(id);
}

// ---------- INICIO (menú principal tras el login) ----------
async function renderInicio() {
  const tabs = TABS.filter(t => !t.admin || me.rol === 'admin');
  $('#view').innerHTML = `
    <h2 style="text-align:center;margin:10px 0 2px">👋 ¡Hola, ${me.nombre || me.username}!</h2>
    <p class="empty-hint" style="margin-bottom:24px">Elige a qué apartado quieres entrar</p>
    <div class="menu-inicio">
      ${tabs.filter(t => t.id !== 'inicio').map(t =>
        `<button class="btn-inicio" data-tab="${t.id}"><span class="mi-icono">${t.icono}</span><span>${t.nombre}</span></button>`).join('')}
    </div>`;
  document.querySelectorAll('.btn-inicio').forEach(b => b.addEventListener('click', () => seleccionarTab(b.dataset.tab)));
}

async function render(tab) {
  try {
    if (tab === 'inicio') await renderInicio();
    else if (tab === 'ventas') await renderVentas();
    else if (tab === 'inventario') await renderInventario();
    else if (tab === 'traslados') await renderTraslados();
    else if (tab === 'compras') await renderCompras();
    else if (tab === 'reportes') await renderReportes();
    else if (tab === 'clientes') await renderClientes();
    else if (tab === 'usuarios') await renderUsuarios();
    else if (tab === 'vendedores') await renderVendedores();
    else if (tab === 'config') await renderConfig();
  } catch (e) { alert('Error: ' + e.message); }
}

// ---------- VENTAS (POS) ----------
let categoriaSel = null;
let busquedaProd = '';
let modoCliente = 'CF';
let nombreDetectado = '';
let cfgEmpresa = null;
let vendedoresLista = [];
let promosLista = [];

// Calcula el descuento de promociones activas sobre el carrito actual (vista previa)
function calcularPromosCarrito() {
  const hoy = new Date().toISOString().slice(0, 10);
  let desc = 0;
  const nombres = [];
  // Si se eligió una promoción específica en el POS, solo esa se considera
  const selPromo = $('#venta-promo') ? Number($('#venta-promo').value) || 0 : 0;
  for (const pr of (promosLista || [])) {
    if (selPromo && Number(pr.id) !== selPromo) continue;
    const fi = String(pr.fecha_inicio).slice(0, 10), ff = String(pr.fecha_fin).slice(0, 10);
    if (hoy < fi || hoy > ff) continue;
    if (pr.establecimiento_id && me.establecimiento_id && Number(pr.establecimiento_id) !== Number(me.establecimiento_id)) continue;
    const ids = new Set((pr.items || []).map(i => Number(i.producto_id)));
    const lineas = carrito.map(l => ({ l, p: productos.find(x => x.id === l.id) })).filter(x => x.p && ids.has(x.p.id));
    if (!lineas.length) continue;
    const subtotal = lineas.reduce((s, x) => s + Number(x.p.precio) * x.l.cantidad, 0);
    if (Number(pr.compra_minima) > 0 && subtotal < Number(pr.compra_minima)) continue;
    let d = 0;
    if (pr.tipo_promo === 'porcentaje') d = subtotal * (Number(pr.valor_promo) / 100);
    else if (pr.tipo_promo === 'quetzales') d = Math.min(Number(pr.valor_promo), subtotal);
    else if (pr.tipo_promo === 'combo') {
      const llevas = Math.max(2, Number(pr.combo_n) || 2);
      const pagas = Math.min(llevas - 1, Math.max(1, Number(pr.valor_promo) || (llevas - 1)));
      for (const x of lineas) d += Math.floor(x.l.cantidad / llevas) * (llevas - pagas) * Number(x.p.precio);
    }
    else if (pr.tipo_promo === 'personalizada') d = Math.max(subtotal - Number(pr.valor_promo), 0);
    if (d > 0) { desc += d; nombres.push(pr.nombre); }
  }
  return { desc: Math.min(desc, totalCarrito() - 0.01), nombres };
}

// Refresca el total del carrito mostrando el descuento de promociones aplicables
function refrescarTotalCarrito() {
  const total = totalCarrito();
  const promo = calcularPromosCarrito();
  const manual = Number($('#venta-descuento') && $('#venta-descuento').value) || 0;
  const linea = $('#promo-linea');
  if (linea) {
    if (promo.desc > 0) {
      linea.hidden = false;
      linea.innerHTML = `🎉 Promoción aplicada: <b>${promo.nombres.join(', ')}</b> · <b style="color:#16a34a">- ${Q(promo.desc)}</b>`;
    } else linea.hidden = true;
  }
  const finalT = Math.max(total - manual - promo.desc, 0);
  $('#cart-total').textContent = Q(finalT);
  const btn = $('#btn-confirmar');
  if (btn) btn.textContent = 'Confirmar Venta — ' + Q(finalT);
}
const stockSuc = p => Number(p.stock_sucursal != null ? p.stock_sucursal : p.stock) || 0;

// Validación oficial de NIT de Guatemala (SAT, módulo 11)
function validarNITSAT(nit) {
  nit = String(nit || '').trim().toUpperCase();
  if (!nit || nit === 'CF' || nit === 'C/F') return true;
  if (!/^\d{6,9}-[0-9K]$/.test(nit)) return false;
  const [correlativo, dv] = nit.split('-');
  const verificador = dv === 'K' ? 10 : Number(dv);
  let factor = correlativo.length + 1;
  let suma = 0;
  for (const d of correlativo) { suma += Number(d) * factor; factor--; }
  const digito = 11 - (suma % 11);
  return (digito === 11 ? 0 : digito) === verificador;
}

async function renderVentas() {
  // Apertura de caja obligatoria antes de usar el POS
  const caja = await api('/caja/estado').catch(() => ({ abierta: false }));
  if (!caja.abierta) return renderAperturaCaja();
  const aperturaInfo = caja.ultimo ? new Date(caja.ultimo.fecha).toLocaleString('es-GT') : '';
  productos = await api('/productos');
  clientes = await api('/clientes');
  vendedoresLista = await api('/vendedores');
  cfgEmpresa = await api('/config').catch(() => null);
  promosLista = await api('/promociones').catch(() => []);
  carrito = [];
  metodo = 'efectivo';
  categoriaSel = null;
  busquedaProd = '';
  modoCliente = 'CF';
  nombreDetectado = '';
  $('#view').innerHTML = `
  <div class="pos">
    <div class="panel">
      <h3>Seleccionar Productos</h3>
      <input type="text" id="sku-input" placeholder="📷 Escanear código de barras (lector USB)" autocomplete="off" style="border-color:#16a34a;font-weight:600">
      <input type="text" id="prod-buscar" placeholder="🔍 Buscar producto por nombre o SKU..." style="margin-top:8px">
      <div class="cat-row" id="categorias"></div>
      <div class="product-grid" id="pgrid"></div>
    </div>
    <div>
      <div class="panel" style="border:1px solid #16a34a;margin-bottom:12px;padding:10px 14px;display:flex;justify-content:space-between;align-items:center">
        <span style="font-size:13px;color:#16a34a">🔓 Caja abierta${aperturaInfo ? ' desde ' + aperturaInfo : ''}</span>
        <button class="btn-dark" id="btn-cerrar-caja" style="padding:6px 12px">🔒 Cerrar caja</button>
      </div>
      <div class="panel">
        <h3>Carrito</h3>
        <div id="cart-lines"><p class="empty-hint">Haz clic en un producto para agregar.</p></div>
        <div id="promo-linea" style="font-size:13px;background:#f0fdf4;border:1px dashed #16a34a;border-radius:9px;padding:8px 10px;margin:8px 0" hidden></div>
        <div class="cart-total"><span>Total</span><span id="cart-total">${Q(0)}</span></div>
      </div>
      <div class="panel" style="margin-top:14px">
        <div class="field">
          <label>Cliente</label>
          <select id="cliente-modo">
            <option value="CF">Consumidor Final</option>
            <option value="NIT">NIT</option>
          </select>
        </div>
        <div class="field" id="nit-field" hidden>
          <label>NIT del Cliente *</label>
          <input id="cliente-nit" placeholder="Ej: 1234567-8K" autocomplete="off">
        </div>
        <div class="field" id="nombre-field" hidden>
          <label>Nombre</label>
          <input id="cliente-nombre-auto" readonly style="background:#f3f4f6" placeholder="Se detecta automáticamente">
        </div>
        <div class="field">
          <label>Vendedor que realiza la venta *</label>
          <select id="venta-vendedor">
            <option value="">Selecciona…</option>
            ${vendedoresLista.filter(v => v.activo).map(v => `<option value="${v.id}">${v.nombre}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Método de Pago</label>
          <div class="pay-methods">
            <button data-m="efectivo" class="selected">💵 Efectivo</button>
            <button data-m="tarjeta">💳 Tarjeta</button>
            <button data-m="mixto">🛒 Mixto</button>
          </div>
          <div id="efectivo-wrap" hidden>
            <label>Monto en Efectivo (Q)</label>
            <input id="monto-efectivo" type="number" step="0.01" value="0.00">
          </div>
          <div id="pos-wrap" hidden>
            <button type="button" class="btn-green-outline" id="btn-conectar-pos" style="width:100%;margin-top:8px">🔌 Conectar / detectar POS</button>
            <p id="pos-status" style="font-size:12px;color:#6b7280;margin:6px 0 0">Ningún POS conectado. Para cobrar con tarjeta es obligatorio conectar uno.</p>
          </div>
        </div>
        <div class="field">
          <label>Promoción a aplicar</label>
          <select id="venta-promo">
            <option value="">Automática (se detectan todas las activas)</option>
            ${promosLista.filter(pr => String(pr.fecha_fin).slice(0,10) >= new Date().toISOString().slice(0,10) && String(pr.fecha_inicio).slice(0,10) <= new Date().toISOString().slice(0,10)).map(pr => `<option value="${pr.id}">🎁 ${pr.nombre} · ${descPromo(pr)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Realizar descuento (Q) — opcional, déjalo vacío si no hay</label>
          <input id="venta-descuento" type="number" step="0.01" min="0" placeholder="0.00" value="">
        </div>
        <button class="btn-dark btn-block" style="margin-top:14px" id="btn-confirmar">Confirmar Venta — ${Q(0)}</button>
        <p class="login-error" id="venta-error"></p>
      </div>
    </div>
  </div>`;
  pintarCategorias();
  pintarProductos();
  $('#btn-cerrar-caja').addEventListener('click', modalCierreCaja);
  $('#sku-input').focus();
  $('#sku-input').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const sku = $('#sku-input').value.trim();
    if (!sku) return;
    const prod = productos.find(p => String(p.sku || '').toLowerCase() === sku.toLowerCase());
    if (prod) {
      if (stockSuc(prod) <= 0) { alert('Sin stock de ' + prod.nombre + ' en tu sucursal'); }
      else agregar(prod.id);
    } else {
      alert('No hay ningún producto con el SKU: ' + sku);
    }
    $('#sku-input').value = '';
  });
  $('#prod-buscar').addEventListener('input', e => {
    busquedaProd = e.target.value;
    pintarProductos();
  });
  $('#cliente-modo').addEventListener('change', e => {
    modoCliente = e.target.value;
    $('#nit-field').hidden = modoCliente !== 'NIT';
    $('#nombre-field').hidden = modoCliente !== 'NIT';
    if (modoCliente !== 'NIT') { $('#cliente-nit').value = ''; $('#cliente-nombre-auto').value = ''; }
  });
  $('#cliente-nit').addEventListener('input', detectarNombre);
  document.querySelectorAll('.pay-methods button').forEach(b => b.addEventListener('click', () => {
    metodo = b.dataset.m;
    document.querySelectorAll('.pay-methods button').forEach(x => x.classList.toggle('selected', x === b));
    $('#efectivo-wrap').hidden = metodo !== 'mixto';
    $('#pos-wrap').hidden = metodo === 'efectivo'; // el POS solo importa al cobrar con tarjeta o mixto
  }));
  const btnPOS = $('#btn-conectar-pos');
  if (btnPOS) btnPOS.addEventListener('click', conectarPOS);
  $('#btn-confirmar').addEventListener('click', confirmarVenta);
  $('#venta-descuento').addEventListener('input', refrescarTotalCarrito);
  $('#venta-promo').addEventListener('change', refrescarTotalCarrito);
}

async function detectarNombre() {
  const nit = $('#cliente-nit').value.trim().toUpperCase();
  nombreDetectado = '';
  const campo = $('#cliente-nombre-auto');
  if (!nit) { campo.value = ''; campo.setAttribute('readonly', ''); campo.style.background = '#f3f4f6'; return; }
  if (!validarNITSAT(nit)) {
    campo.value = '❌ NIT inválido (algoritmo SAT)';
    campo.setAttribute('readonly', '');
    campo.style.background = '#f3f4f6';
    campo.style.color = '#dc2626';
    return;
  }
  campo.style.color = '';
  try {
    const c = await api('/clientes/por-nit/' + encodeURIComponent(nit));
    if (c && c.nombre && c.nombre !== 'Consumidor Final') {
      // Cliente ya registrado: el nombre se pone solo y queda bloqueado
      nombreDetectado = c.nombre;
      campo.value = c.nombre;
      campo.setAttribute('readonly', '');
      campo.style.background = '#f3f4f6';
    } else {
      // NIT válido pero aún no registrado: deja escribir el nombre
      campo.value = '';
      campo.removeAttribute('readonly');
      campo.style.background = '#fff';
      campo.placeholder = 'Escribe el nombre del cliente';
      campo.focus();
    }
  } catch (e) {
    campo.value = '';
    campo.removeAttribute('readonly');
    campo.style.background = '#fff';
    campo.placeholder = 'Escribe el nombre del cliente';
  }
}

function pintarCategorias() {
  const cats = [...new Set(productos.map(p => p.categoria))];
  $('#categorias').innerHTML = cats.length
    ? `<span class="cat-lbl">Categorías:</span>` + cats.map(c =>
        `<button class="cat-btn${c === categoriaSel ? ' selected' : ''}" data-c="${c}">${c}</button>`).join('')
    : '';
  document.querySelectorAll('.cat-btn').forEach(b => b.addEventListener('click', () => {
    categoriaSel = categoriaSel === b.dataset.c ? null : b.dataset.c;
    pintarCategorias();
    pintarProductos();
  }));
}

function pintarProductos() {
  let lista = [];
  if (busquedaProd.trim()) {
    const q = busquedaProd.toLowerCase();
    lista = productos.filter(p => p.nombre.toLowerCase().includes(q) || String(p.sku || '').toLowerCase().includes(q));
  } else if (categoriaSel) {
    lista = productos.filter(p => p.categoria === categoriaSel);
  }
  if (!busquedaProd.trim() && !categoriaSel) {
    $('#pgrid').innerHTML = '<p class="empty-hint">Selecciona una categoría, busca un producto o escanea su código de barras.</p>';
    return;
  }
  $('#pgrid').innerHTML = lista.map(p => `
    <div class="product-card${stockSuc(p) <= 0 ? ' sin-stock' : ''}" data-id="${p.id}">
      <div class="p-name">${p.nombre}</div>
      <div class="p-price">${Q(p.precio)}</div>
      <div class="p-stock">Stock: ${stockSuc(p)}</div>
      <div class="p-sku">📎 ${p.sku || 'N/A'}</div>
    </div>`).join('') || '<p class="empty-hint">No hay productos en esta búsqueda o categoría.</p>';
  document.querySelectorAll('.product-card').forEach(c => c.addEventListener('click', () => {
    if (c.classList.contains('sin-stock')) return;
    agregar(Number(c.dataset.id));
  }));
}

function agregar(id) {
  const line = carrito.find(l => l.id === id);
  if (line) line.cantidad++;
  else carrito.push({ id, cantidad: 1 });
  pintarCarrito();
}

function totalCarrito() {
  return carrito.reduce((s, l) => {
    const p = productos.find(x => x.id === l.id);
    return s + Number(p.precio) * l.cantidad;
  }, 0);
}

function pintarCarrito() {
  const wrap = $('#cart-lines');
  if (!carrito.length) {
    wrap.innerHTML = '<p class="empty-hint">Haz clic en un producto para agregar.</p>';
  } else {
    wrap.innerHTML = carrito.map(l => {
      const p = productos.find(x => x.id === l.id);
      const sub = Number(p.precio) * l.cantidad;
      return `<div class="cart-line">
        <span>${p.nombre} × ${l.cantidad}</span>
        <span class="qty-btns">
          <button data-act="mas" data-id="${l.id}">+</button>
          <button data-act="menos" data-id="${l.id}">−</button>
          <button data-act="del" data-id="${l.id}">✕</button>
          <b>${Q(sub)}</b>
        </span>
      </div>`;
    }).join('');
    wrap.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      const id = Number(b.dataset.id), act = b.dataset.act;
      const line = carrito.find(l => l.id === id);
      if (act === 'mas') line.cantidad++;
      if (act === 'menos') { line.cantidad--; if (line.cantidad <= 0) carrito = carrito.filter(l => l.id !== id); }
      if (act === 'del') carrito = carrito.filter(l => l.id !== id);
      pintarCarrito();
    }));
  }
  const total = totalCarrito();
  refrescarTotalCarrito();
}

// ---------- Apertura y cierre de caja ----------
function horaAhora() { return new Date().toLocaleString('es-GT'); }

function selectVendedoresCaja(idSel) {
  return vendedoresLista.filter(v => v.activo).map(v =>
    `<option value="${v.id}" ${idSel === v.id ? 'selected' : ''}>${v.nombre}</option>`).join('') ||
    '<option value="">(Primero registra vendedores)</option>';
}

async function renderAperturaCaja() {
  vendedoresLista = await api('/vendedores').catch(() => []);
  $('#view').innerHTML = `
    <div class="panel" style="max-width:460px;margin:40px auto;text-align:center">
      <h3>🔓 Apertura de caja</h3>
      <p class="empty-hint" style="text-align:center;margin-bottom:18px">Antes de vender se debe abrir la caja de tu sucursal.</p>
      <label style="text-align:left">Hora y fecha de apertura (automática)</label>
      <input value="${horaAhora()}" readonly style="background:#f3f4f6">
      <label style="text-align:left">Vendedor que realiza la apertura *</label>
      <select id="caja-vendedor"><option value="">Selecciona…</option>${selectVendedoresCaja()}</select>
      <button class="btn-green btn-block" style="margin-top:16px" id="btn-abrir-caja">✅ Abrir caja</button>
      <p class="login-error" id="caja-error"></p>
    </div>`;
  $('#btn-abrir-caja').addEventListener('click', async () => {
    $('#caja-error').textContent = '';
    const vendedorId = Number($('#caja-vendedor').value) || 0;
    if (!vendedorId) { $('#caja-error').textContent = 'Selecciona el vendedor que realiza la apertura'; return; }
    try {
      await api('/caja/apertura', { method: 'POST', body: { vendedor_id: vendedorId } });
      alert('🔓 Caja abierta a las ' + horaAhora());
      renderVentas();
    } catch (e) { $('#caja-error').textContent = e.message; }
  });
}

async function modalCierreCaja() {
  vendedoresLista = await api('/vendedores').catch(() => []);
  abrirModal('🔒 Cierre de caja', `
    <label>Hora y fecha del cierre (automática)</label>
    <input value="${horaAhora()}" readonly style="background:#f3f4f6">
    <label>Vendedor que realiza el cierre *</label>
    <select id="caja-vendedor-cierre"><option value="">Selecciona…</option>${selectVendedoresCaja()}</select>`,
    async () => {
      const vendedorId = Number($('#caja-vendedor-cierre').value) || 0;
      if (!vendedorId) { alert('Selecciona el vendedor que realiza el cierre'); return false; }
      try {
        const r = await api('/caja/cierre', { method: 'POST', body: { vendedor_id: vendedorId } });
        alert('🔒 Caja cerrada a las ' + horaAhora() + '\nVentas de la caja: ' + r.ventas + ' · Total: ' + Q(r.total));
        renderInicio();
        return true;
      } catch (e) { alert(e.message); return false; }
    });
}

// ---------- Detección de POS (terminal de tarjeta) conectado a la PC ----------
// Usa la Web Serial API del navegador (Chrome/Edge): pide permiso una vez y guarda el puerto
let posPuerto = null;

async function conectarPOS() {
  if (!('serial' in navigator)) {
    alert('Tu navegador no puede detectar POS por puerto serial.\nUsa Google Chrome o Microsoft Edge actualizado (la app debe estar en http://localhost:3000).');
    return;
  }
  try {
    posPuerto = await navigator.serial.requestPort(); // abre el selector de dispositivos de la PC
    if (!posPuerto.readable) await posPuerto.open({ baudRate: 115200 });
    $('#pos-status').textContent = '✅ POS detectado y conectado';
    $('#pos-status').style.color = '#16a34a';
    alert('✅ POS detectado y conectado correctamente. Ya puedes cobrar con tarjeta.');
  } catch (e) {
    posPuerto = null;
    $('#pos-status').textContent = '❌ Ningún POS detectado. Conecta el POS a la PC y presiona el botón de nuevo.';
    $('#pos-status').style.color = '#b91c1c';
    alert('No se detectó ningún POS conectado a esta PC.\nConecta el POS, presiona "Conectar / detectar POS" y otorga el permiso.');
  }
}

// Devuelve true solo si hay un POS disponible (para cobros con tarjeta o mixto)
async function posDisponible() {
  if (posPuerto) return true;
  try {
    if ('serial' in navigator) {
      const ports = await navigator.serial.getPorts(); // puertos ya autorizados antes
      if (ports.length) {
        posPuerto = ports[0];
        if (!posPuerto.readable) await posPuerto.open({ baudRate: 115200 });
        return true;
      }
    }
  } catch (e) { posPuerto = null; }
  return false;
}

async function confirmarVenta() {
  $('#venta-error').textContent = '';
  if (!carrito.length) { $('#venta-error').textContent = 'El carrito está vacío'; return; }
  const vendedorId = Number($('#venta-vendedor').value) || 0;
  if (!vendedorId) { $('#venta-error').textContent = 'Selecciona el vendedor que realiza la venta'; return; }
  // Cobro con tarjeta o mixto: obligatorio que haya un POS conectado a la PC
  if (metodo === 'tarjeta' || metodo === 'mixto') {
    const hayPOS = await posDisponible();
    if (!hayPOS) {
      $('#venta-error').textContent = 'No se detectó ningún POS conectado a esta PC. Presiona "🔌 Conectar / detectar POS" o cobra en efectivo.';
      $('#pos-wrap').hidden = false;
      return;
    }
  }
  const nit = modoCliente === 'NIT' ? $('#cliente-nit').value.trim().toUpperCase() : 'CF';
  if (modoCliente === 'NIT' && (!nit || nit === 'CF')) {
    $('#venta-error').textContent = 'Ingresa el NIT del cliente para procesar la venta.';
    return;
  }
  if (modoCliente === 'NIT' && !validarNITSAT(nit)) {
    $('#venta-error').textContent = 'El NIT no es válido según el algoritmo de la SAT.';
    return;
  }
  if (metodo === 'mixto' && (Number($('#monto-efectivo').value) || 0) <= 0) {
    $('#venta-error').textContent = 'Ingresa el monto en efectivo para procesar el pago.';
    return;
  }
  const nombreEscrito = modoCliente === 'NIT' ? $('#cliente-nombre-auto').value.trim() : '';
  const nombreCliente = modoCliente === 'CF' ? 'Consumidor Final' : (nombreEscrito || 'Cliente ' + nit);
  let descuento = Number($('#venta-descuento') && $('#venta-descuento').value) || 0;
  if (descuento < 0) { $('#venta-error').textContent = 'El descuento no puede ser negativo'; return; }
  if (descuento > 0 && descuento >= totalCarrito()) {
    $('#venta-error').textContent = 'El descuento no puede ser igual o mayor al total de la venta';
    return;
  }
  try {
    const r = await api('/ventas', { method: 'POST', body: {
      items: carrito.map(l => ({ id: l.id, cantidad: l.cantidad })),
      cliente_nit: nit, cliente_nombre: nombreCliente, metodo_pago: metodo, descuento: descuento,
      promo_id: ($('#venta-promo') && Number($('#venta-promo').value)) || 0, vendedor_id: vendedorId
    }});
    const serie = cfgEmpresa ? cfgEmpresa.serie_factura || 'A' : 'A';
    const sub = totalCarrito();
    const txtDesc = descuento > 0 ? ` (incluye descuento de ${Q(descuento)})` : '';
    const txtPromos = (r.promos && r.promos.length)
      ? `\n\n🎉 PROMOCIÓN APLICADA:\n` + r.promos.map(p => `• ${p.nombre} (${p.detalle}) — descuento ${Q(p.descuento)}`).join('\n')
      : '';
    alert(`✅ Venta registrada\nFactura No. ${serie}-${r.factura} · Total: ${Q(r.total)}${txtDesc}${txtPromos}\n\nSe enviarán a imprimir automáticamente: voucher de la empresa, factura y voucher del cliente.`);
    // Impresión automática: 1) Voucher EMPRESA  2) Factura  3) Voucher CLIENTE (sin preguntar)
    imprimirDoc('VOUCHER DE VENTA', cuerpoVoucher(r, sub), '— Copia para la EMPRESA —');
    imprimirDoc('FACTURA', cuerpoFactura(r, sub), '¡Gracias por su compra!');
    setTimeout(() => imprimirDoc('VOUCHER DE VENTA', cuerpoVoucher(r, sub), '— Copia para el CLIENTE — · ¡Gracias por su preferencia!'), 400);
    renderVentas();
  } catch (e) { $('#venta-error').textContent = e.message; }
}

// ---------- Impresión de voucher y factura ----------
const NOMBRE_METODO = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', mixto: 'Mixto (efectivo + tarjeta)' };

function imprimirDoc(titulo, cuerpo, pie) {
  const logo = cfgEmpresa && cfgEmpresa.logo ? `<div class="c"><img src="${cfgEmpresa.logo}" style="max-height:70px;max-width:170px"></div>` : '';
  const w = window.open('', '_blank', 'width=440,height=720');
  if (!w) { alert('Permite las ventanas emergentes del navegador para poder imprimir'); return; }
  w.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>${titulo}</title>
    <style>
      body { font-family: 'Courier New', monospace; font-size: 13px; color: #000; margin: 0; padding: 14px; width: 300px; }
      h1 { font-size: 16px; text-align: center; margin: 4px 0 2px; }
      h2 { font-size: 14px; text-align: center; border-top: 1px dashed #000; border-bottom: 1px dashed #000; margin: 6px 0; padding: 4px 0; letter-spacing: 1px; }
      .c { text-align: center; } .r { text-align: right; } .l { text-align: left; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      td { padding: 2px 0; vertical-align: top; }
      .sep { border-top: 1px dashed #000; margin: 6px 0; }
      .pie { text-align: center; font-size: 12px; margin-top: 8px; }
    </style></head><body>
    ${logo}
    <h1>${(cfgEmpresa && cfgEmpresa.nombre_empresa) || 'iProdexa'}</h1>
    <div class="c">NIT: ${(cfgEmpresa && cfgEmpresa.nit_empresa) || 'No configurado'}</div>
    <h2>${titulo}</h2>
    ${cuerpo}
    <div class="sep"></div>
    <div class="pie">${pie}</div>
    <div class="c" style="font-size:10px;margin-top:6px">${new Date().toLocaleString('es-GT')}</div>
    </body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => { w.print(); }, 300); // deja que el documento cargue antes de abrir el diálogo de impresión
}

// Datos que lleva un voucher de venta (recibo): referencia, fecha, método de pago, vendedor, sucursal, cliente, productos y totales
function cuerpoVoucher(r, sub) {
  const items = r.items.map(i =>
    `<tr><td>${i.nombre}</td><td class="r">×${i.cantidad}</td><td class="r">${Q(i.precio * i.cantidad)}</td></tr>`).join('');
  return `
    <div class="l">Referencia: #${String(r.venta_id).padStart(5, '0')}</div>
    <div class="l">Fecha: ${new Date().toLocaleString('es-GT')}</div>
    <div class="l">Método de pago: ${NOMBRE_METODO[r.metodo] || r.metodo}</div>
    <div class="l">Vendedor: ${r.vendedor || '—'}</div>
    <div class="l">Sucursal: ${r.sucursal || 'Global'}</div>
    <div class="l">Cliente: ${r.cliente.nombre} · NIT: ${r.cliente.nit}</div>
    <div class="sep"></div>
    <table>${items}</table>
    <div class="sep"></div>
    <table>
      <tr><td>Subtotal</td><td class="r">${Q(sub)}</td></tr>
      ${Number(r.descuento) > 0 ? `<tr><td>Descuento</td><td class="r">- ${Q(r.descuento)}</td></tr>` : ''}
      ${(r.promos && r.promos.length) ? `<tr><td>🎉 ${r.promos.map(p => p.nombre).join(', ')}</td><td class="r">incluido</td></tr>` : ''}
      <tr><td><b>TOTAL</b></td><td class="r"><b>${Q(r.total)}</b></td></tr>
    </table>`;
}

// Datos de factura al estilo de Guatemala: serie y número, cliente con NIT, detalle con precio unitario, totales
function cuerpoFactura(r, sub) {
  const serie = (cfgEmpresa && cfgEmpresa.serie_factura) || 'A';
  const items = r.items.map(i =>
    `<tr><td>${i.nombre}</td><td class="r">${i.cantidad}</td><td class="r">${Q(i.precio)}</td><td class="r">${Q(i.precio * i.cantidad)}</td></tr>`).join('');
  return `
    <table>
      <tr><td><b>Factura No.: ${serie}-${r.factura}</b></td><td class="r">Serie: ${serie}</td></tr>
    </table>
    <div class="l">Fecha y hora: ${new Date().toLocaleString('es-GT')}</div>
    <div class="sep"></div>
    <div class="l">Cliente: <b>${r.cliente.nombre}</b></div>
    <div class="l">NIT del cliente: ${r.cliente.nit}</div>
    <div class="l">Vendedor: ${r.vendedor || '—'}</div>
    <div class="sep"></div>
    <table>
      <tr><td><b>Descripción</b></td><td class="r"><b>Cant.</b></td><td class="r"><b>P. Unitario</b></td><td class="r"><b>Valor</b></td></tr>
      <tr><td colspan="4"><div class="sep" style="margin:4px 0"></div></td></tr>
      ${items}
    </table>
    <div class="sep"></div>
    <table>
      <tr><td>Subtotal</td><td class="r">${Q(sub)}</td></tr>
      ${Number(r.descuento) > 0 ? `<tr><td>Descuento</td><td class="r">- ${Q(r.descuento)}</td></tr>` : ''}
      ${(r.promos && r.promos.length) ? `<tr><td>🎉 ${r.promos.map(p => p.nombre).join(', ')}</td><td class="r">incluido</td></tr>` : ''}
      <tr><td><b>TOTAL A PAGAR</b></td><td class="r"><b>${Q(r.total)}</b></td></tr>
      <tr><td>Método de pago</td><td class="r">${NOMBRE_METODO[r.metodo] || r.metodo}</td></tr>
    </table>`;
}

// ---------- INVENTARIO ----------
function esEmpresaServicios() { return empresaInfo && empresaInfo.tipo_empresa === 'servicios'; }
function esEmpresaRopa() { return empresaInfo && empresaInfo.tipo_empresa === 'comercial' && empresaInfo.giro === 'Ropa y Calzado'; }

function detallesProd(p) {
  if (esEmpresaServicios()) {
    const partes = [];
    if (p.tipo_servicio) partes.push(p.tipo_servicio);
    if (p.duracion) partes.push('⏱ ' + p.duracion);
    return partes.join(' · ') || '—';
  }
  if (esEmpresaRopa()) {
    const partes = [];
    if (p.talla) partes.push('Talla ' + p.talla);
    if (p.color) partes.push(p.color);
    if (p.unidad_medida) partes.push(p.unidad_medida);
    return partes.join(' · ') || p.categoria || '—';
  }
  return p.categoria || '—';
}

async function renderInventario() {
  productos = await api('/productos');
  busquedaInv = ''; // al entrar (o limpiar la búsqueda) se ve el inventario completo
  catInv = null;
  // El inventario que se muestra por defecto es el de la sucursal del usuario con la sesión iniciada
  const valor = productos.reduce((s, p) => s + Number(p.precio) * stockSuc(p), 0);
  const bajos = productos.filter(p => stockSuc(p) > 0 && stockSuc(p) <= 10).length;
  const sin = productos.filter(p => stockSuc(p) <= 0).length;
  const esAdmin = me.rol === 'admin';
  const esServ = esEmpresaServicios();
  const lblArticulo = esServ ? 'Servicios' : 'Productos';
  $('#view').innerHTML = `
    <div class="cards-row">
      <div class="stat-card"><div class="lbl">📦 Total ${lblArticulo}</div><div class="val">${productos.length}</div></div>
      <div class="stat-card"><div class="lbl">💰 Valor Inventario</div><div class="val">${Q(valor)}</div></div>
      <div class="stat-card"><div class="lbl">⚠️ Stock Bajo</div><div class="val">${bajos}</div></div>
      <div class="stat-card"><div class="lbl">⛔ Sin Stock</div><div class="val">${sin}</div></div>
    </div>
    <div class="toolbar">
      <input type="text" id="inv-buscar" placeholder="Buscar...">
      <button class="btn-green-outline" id="btn-promos">🎁 Promociones</button>
      ${esAdmin ? `<button class="btn-dark" id="btn-add-prod">+ Agregar ${esServ ? 'Servicio' : 'Producto'}</button>` : ''}
    </div>
    <div class="cat-row" id="inv-categorias"></div>
    <table>
      <thead><tr><th>${esServ ? 'Servicio' : 'Producto'}</th><th>SKU</th><th>${esServ ? 'Tipo / Duración' : (esEmpresaRopa() ? 'Talla · Color · Unidad' : 'Categoría')}</th><th>Precio</th><th>Costo</th><th>Stock</th><th>${esServ ? 'Detalles' : 'Vence'}</th><th>Estado</th><th>Acciones</th></tr></thead>
      <tbody id="inv-body"></tbody>
    </table>`;
  $('#inv-buscar').addEventListener('input', e => { busquedaInv = e.target.value; pintarInventario(); });
  // Chips de categoría para filtrar el inventario
  const catsInv = [...new Set(productos.map(p => p.categoria))];
  $('#inv-categorias').innerHTML = catsInv.length
    ? `<span class="cat-lbl">Categorías:</span><button class="cat-btn${catInv === null ? ' selected' : ''}" data-cat="">Todas</button>` +
      catsInv.map(c => `<button class="cat-btn${catInv === c ? ' selected' : ''}" data-cat="${c}">${c}</button>`).join('')
    : '';
  document.querySelectorAll('#inv-categorias .cat-btn').forEach(b => b.addEventListener('click', () => {
    catInv = b.dataset.cat || null;
    pintarInventario();
    // volver a pintar los chips para marcar el seleccionado
    document.querySelectorAll('#inv-categorias .cat-btn').forEach(x => x.classList.toggle('selected', (x.dataset.cat || null) === catInv));
  }));
  $('#btn-promos').addEventListener('click', modalPromociones);
  if (esAdmin) $('#btn-add-prod').addEventListener('click', () => modalProducto());
  pintarInventario();
}

function estadoProd(p) {
  const s = stockSuc(p);
  if (s <= 0) return '<span class="badge out">Sin Stock</span>';
  if (s <= 10) return '<span class="badge low">Stock Bajo</span>';
  return '<span class="badge ok">OK</span>';
}

function fechaVence(p) {
  if (!p.fecha_vencimiento) return '<span style="color:#9ca3af">No vence</span>';
  const f = new Date(p.fecha_vencimiento);
  const dias = Math.ceil((f - new Date()) / 86400000);
  const txt = f.toLocaleDateString('es-GT', { day: 'numeric', month: 'short', year: 'numeric' });
  if (dias < 0) return `<span class="badge out">Vencido · ${txt}</span>`;
  if (dias <= 7) return `<span class="badge low">Vence pronto · ${txt}</span>`;
  return txt;
}

function pintarInventario() {
  const esAdmin = me.rol === 'admin';
  const esServ = esEmpresaServicios();
  const q = busquedaInv.toLowerCase();
  let f = productos.filter(p => p.nombre.toLowerCase().includes(q) || String(p.sku || '').toLowerCase().includes(q));
  if (catInv) f = f.filter(p => p.categoria === catInv);
  $('#inv-body').innerHTML = f.map(p => `<tr>
    <td style="cursor:pointer" title="Ver ficha técnica" data-ficha="${p.id}"><b>${p.nombre}</b>${p.descripcion ? `<br><small style="color:#6b7280">${p.descripcion}</small>` : ''}</td>
    <td><code>${p.sku || 'N/A'}</code></td><td>${detallesProd(p)}</td><td>${Q(p.precio)}</td><td>${Q(p.costo)}</td><td>${stockSuc(p)}</td>
    <td>${esServ ? (p.duracion || '—') : fechaVence(p)}</td>
    <td>${estadoProd(p)}</td>
    <td class="row-actions">${esAdmin ? `<button class="edit" data-edit="${p.id}">✏️</button> <button class="del" data-del="${p.id}">🗑️</button>` : '—'}</td>
  </tr>`).join('') || '<tr><td colspan="9" class="empty-hint">Sin resultados.</td></tr>';
  // Ficha técnica: clic sobre el nombre del producto
  document.querySelectorAll('[data-ficha]').forEach(td => td.addEventListener('click', () =>
    modalFichaProd(productos.find(p => p.id === Number(td.dataset.ficha)))));
  if (esAdmin) {
    document.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () =>
      modalProducto(productos.find(p => p.id === Number(b.dataset.edit)))));
    document.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('¿Eliminar este producto?')) return;
      await api('/productos/' + b.dataset.del, { method: 'DELETE' });
      renderInventario();
    }));
  }
}

// ---------- FICHA TÉCNICA DEL PRODUCTO (clic sobre el nombre) ----------
function modalFichaProd(p) {
  if (!p) return;
  const esServ = esEmpresaServicios();
  const fila = (l, v) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid #f3f4f6">
    <span style="color:#6b7280;font-size:13px">${l}</span><b style="text-align:right;font-size:13px">${v || '—'}</b></div>`;
  const badge = estadoProd(p);
  const fv = p.fecha_vencimiento ? new Date(p.fecha_vencimiento).toLocaleDateString('es-GT') : '';
  $('#modal').innerHTML = `
    <h3>📋 Ficha técnica · ${p.nombre}</h3>
    <div style="margin:8px 0 4px">${badge}</div>
    <div style="max-height:340px;overflow:auto">
      ${fila('SKU / Código', `<code>${p.sku || 'N/A'}</code>`)}
      ${fila('Categoría', p.categoria)}
      ${esServ ? fila('Tipo de servicio', p.tipo_servicio) + fila('Duración', p.duracion)
        : (esEmpresaRopa() ? fila('Talla', p.talla) + fila('Color', p.color) + fila('Unidad de medida', p.unidad_medida) : '')}
      ${fila('Descripción', p.descripcion)}
      ${fila('Observaciones', p.observaciones)}
      ${fila('Precio de venta', Q(p.precio))}
      ${fila('Costo', Q(p.costo))}
      ${me.rol === 'admin' ? fila('Margen por unidad', Q(Number(p.precio) - Number(p.costo))) : ''}
      ${fila('Stock en tu sucursal', stockSuc(p))}
      ${fila('Stock total (todas las sucursales)', p.stock)}
      ${esServ ? '' : fila('Fecha de vencimiento', fv)}
      ${fila('Estado de vencimiento', esServ ? 'No aplica (servicio)' : fechaVence(p).replace(/<[^>]+>/g, ''))}
    </div>
    <div class="modal-actions">
      <button id="m-cerrar" style="background:#6b7280;color:#fff;border:none;border-radius:9px;padding:10px 16px;font-weight:600;cursor:pointer">Cerrar</button>
    </div>`;
  $('#modal-overlay').hidden = false;
  $('#m-cerrar').addEventListener('click', cerrarModal);
}

function modalProducto(p) {
  const esNuevo = !p;
  const fv = p && p.fecha_vencimiento ? new Date(p.fecha_vencimiento).toISOString().slice(0, 10) : '';
  const esc = s => String(s == null ? '' : s).replace(/"/g, '&quot;');
  let campos = '';
  if (esEmpresaServicios()) {
    // Empresa de servicios: SKU, Tipo de servicio, Duración
    campos = `
    <label>Nombre del servicio</label><input id="m-nombre" value="${esc(p ? p.nombre : '')}">
    <label>SKU / Código (usa N/A si no tiene)</label><input id="m-sku" value="${esc(p ? (p.sku || 'N/A') : 'N/A')}">
    <label>Descripción</label><input id="m-descripcion" placeholder="En qué consiste el servicio" value="${esc(p ? p.descripcion : '')}">
    <label>Tipo de servicio *</label><input id="m-tipo-servicio" placeholder="Ej: Reparación, Consulta, Corte" value="${esc(p ? p.tipo_servicio : '')}">
    <label>Duración *</label><input id="m-duracion" placeholder="Ej: 2 horas, 45 minutos" value="${esc(p ? p.duracion : '')}">`;
  } else if (esEmpresaRopa()) {
    // Venta de ropa: SKU, Descripción, Talla, Color, Unidad de medida
    campos = `
    <label>Nombre</label><input id="m-nombre" value="${esc(p ? p.nombre : '')}">
    <label>SKU / Código de barras (usa N/A si no tiene)</label><input id="m-sku" value="${esc(p ? (p.sku || 'N/A') : 'N/A')}">
    <label>Descripción</label><input id="m-descripcion" placeholder="Ej: Camisa manga larga" value="${esc(p ? p.descripcion : '')}">
    <label>Talla *</label><input id="m-talla" placeholder="Ej: M, G, 32" value="${esc(p ? p.talla : '')}">
    <label>Color *</label><input id="m-color" placeholder="Ej: Azul" value="${esc(p ? p.color : '')}">
    <label>Unidad de medida *</label><input id="m-unidad" placeholder="Ej: Pieza" value="${esc(p ? p.unidad_medida : 'Pieza')}">`;
  } else {
    // Minimarket / productos generales (igual que siempre)
    campos = `
    <label>Nombre</label><input id="m-nombre" value="${esc(p ? p.nombre : '')}">
    <label>SKU / Código de barras (usa N/A si no tiene)</label><input id="m-sku" value="${esc(p ? (p.sku || 'N/A') : 'N/A')}">
    <label>Categoría</label><input id="m-categoria" value="${esc(p ? p.categoria : '')}">`;
  }
  campos += `
    <label>Precio (Q)</label><input id="m-precio" type="number" step="0.01" value="${p ? p.precio : ''}">
    <label>Costo (Q)</label><input id="m-costo" type="number" step="0.01" value="${p ? p.costo : ''}">
    <label>Stock</label><input id="m-stock" type="number" value="${p ? p.stock : 0}">` +
    (esEmpresaServicios() ? '' : `
    <label>Fecha de vencimiento (déjalo vacío si no vence)</label>
    <input id="m-vence" type="date" value="${fv}">`);
  campos += `
    <label>Observaciones (notas internas)</label><input id="m-observaciones" placeholder="Ej: Se vende por docena, frágil, garanía 30 días" value="${esc(p ? p.observaciones : '')}">`;

  abrirModal(`${esNuevo ? 'Agregar' : 'Editar'} ${esEmpresaServicios() ? 'Servicio' : 'Producto'}`, campos,
    async () => {
      const body = {
        nombre: $('#m-nombre').value,
        sku: $('#m-sku').value.trim() || 'N/A',
        categoria: ($('#m-categoria') ? $('#m-categoria').value : '') || 'general',
        descripcion: $('#m-descripcion') ? $('#m-descripcion').value : '',
        observaciones: $('#m-observaciones') ? $('#m-observaciones').value : '',
        talla: $('#m-talla') ? $('#m-talla').value : '',
        color: $('#m-color') ? $('#m-color').value : '',
        unidad_medida: $('#m-unidad') ? $('#m-unidad').value : '',
        tipo_servicio: $('#m-tipo-servicio') ? $('#m-tipo-servicio').value : '',
        duracion: $('#m-duracion') ? $('#m-duracion').value : '',
        precio: Number($('#m-precio').value) || 0,
        costo: Number($('#m-costo').value) || 0,
        stock: Number($('#m-stock').value) || 0,
        fecha_vencimiento: $('#m-vence') ? ($('#m-vence').value || '') : ''
      };
      if (!body.nombre) { alert('El nombre es obligatorio'); return false; }
      if (!body.sku) { alert('El SKU no puede quedar vacío'); return false; }
      if (esEmpresaServicios() && !body.tipo_servicio) { alert('El tipo de servicio es obligatorio'); return false; }
      if (esEmpresaServicios() && !body.duracion) { alert('La duración es obligatoria'); return false; }
      if (esEmpresaRopa() && !body.talla) { alert('La talla es obligatoria'); return false; }
      if (esEmpresaRopa() && !body.color) { alert('El color es obligatorio'); return false; }
      if (esEmpresaRopa() && !body.unidad_medida) { alert('La unidad de medida es obligatoria'); return false; }
      if (esNuevo) await api('/productos', { method: 'POST', body });
      else await api('/productos/' + p.id, { method: 'PUT', body });
      renderInventario();
      return true;
    });
}

// ---------- PROMOCIONES (inventario) ----------
// Descripción legible de una promoción (por el tipo)
function descPromo(pr) {
  if (pr.tipo_promo === 'combo') {
    const llevas = Number(pr.combo_n) || 2, pagas = Number(pr.valor_promo) || (llevas - 1);
    return `Combo ${llevas}×${pagas} (llevas ${llevas}, pagas ${pagas})`;
  }
  if (pr.tipo_promo === 'personalizada') return `Precio especial: ${Q(pr.valor_promo)}`;
  if (pr.tipo_promo === 'quetzales') return `${Q(pr.valor_promo)} de descuento`;
  return `${Number(pr.valor_promo)}% de descuento`;
}

async function modalPromociones() {
  const promos = await api('/promociones');
  const ests = empresaInfo ? empresaInfo.establecimientos : [];
  const esAdmin = me.rol === 'admin';
  const listaPromos = promos.length ? promos.map(pr => `
    <div class="cart-line" style="justify-content:space-between">
      <span><b>🎁 ${pr.nombre}</b><br><small style="color:#6b7280">${descPromo(pr)} · ${pr.items.map(i => i.nombre).join(', ')} · ${new Date(pr.fecha_inicio).toLocaleDateString('es-GT')} → ${new Date(pr.fecha_fin).toLocaleDateString('es-GT')}${Number(pr.compra_minima) > 0 ? ' · Compra mínima: ' + Q(pr.compra_minima) : ''}${pr.establecimiento_id ? ' · Sucursal: ' + (ests.find(e => e.id === pr.establecimiento_id) || {}).codigo : ' · Todas las sucursales'}</small></span>
      ${esAdmin ? `<button data-delpromo="${pr.id}" style="background:#fee2e2;color:#b91c1c;border:none;border-radius:8px;padding:4px 10px;cursor:pointer">🗑️</button>` : ''}
    </div>`).join('') : '<p class="empty-hint">Aún no hay promociones registradas.</p>';

  const formAdmin = esAdmin ? `
    <hr style="margin:14px 0;border:none;border-top:1px solid #e5e7eb">
    <h4 style="margin-bottom:8px">Crear promoción</h4>
    <label>Nombre de la promoción *</label><input id="promo-nombre" placeholder="Ej: 2x1 en Camisas">
    <label>¿Qué tipo de promoción es? *</label>
    <select id="promo-tipo">
      <option value="porcentaje">📊 Descuento en porcentaje (%) sobre los artículos</option>
      <option value="quetzales">💵 Descuento fijo en quetzales (Q) sobre los artículos</option>
      <option value="combo">🎁 Combo N×1 (2x1, 3x1... el más barato del grupo sale gratis)</option>
      <option value="personalizada">⭐ Personalizada (los artículos se cobran a un precio fijo)</option>
    </select>
    <div id="promo-valor-wrap">
      <label id="lbl-promo-valor">Porcentaje de descuento (%) *</label>
      <input id="promo-valor" type="number" step="0.01" min="0" placeholder="Ej: 15">
    </div>
    <div id="promo-combo-wrap" hidden>
      <label>¿Qué combo es? *</label>
      <select id="promo-combo-n">
        <option value="2-1">2×1 · llevas 2, pagas 1</option>
        <option value="3-1">3×1 · llevas 3, pagas 1</option>
        <option value="4-1">4×1 · llevas 4, pagas 1</option>
        <option value="3-2">3×2 · llevas 3, pagas 2</option>
        <option value="4-2">4×2 · llevas 4, pagas 2</option>
        <option value="5-3">5×3 · llevas 5, pagas 3</option>
      </select>
    </div>
    <label>Elige los productos de la promoción *</label>
    <div style="display:flex;gap:8px;align-items:center;margin:6px 0">
      <select id="promo-cat" style="flex:1"><option value="">Elegir una categoría completa…</option>${[...new Set(productos.map(p2 => p2.categoria))].map(c => `<option value="${c}">${c} (${productos.filter(p2 => p2.categoria === c).length} productos)</option>`).join('')}</select>
      <button type="button" class="btn-green-outline" id="promo-add-cat" style="padding:9px 12px;white-space:nowrap">+ Agregar categoría</button>
    </div>
    <input id="promo-buscar" placeholder="🔍 Buscar producto por nombre o SKU para agregarlo...">
    <div id="promo-buscar-res" style="max-height:140px;overflow:auto;border:1px solid #d1d5db;border-radius:9px;padding:6px;margin:6px 0"></div>
    <div id="promo-elegidos" style="margin-top:6px"></div>
    <label>Fecha de inicio *</label><input id="promo-inicio" type="date">
    <label>Fecha de fin *</label><input id="promo-fin" type="date">
    <label>Sucursal donde aplica</label>
    <select id="promo-sucursal"><option value="">Todas las sucursales</option>${ests.map(e => `<option value="${e.id}">${e.codigo} — ${e.nombre_comercial}</option>`).join('')}</select>
    <label style="display:flex;gap:8px;align-items:center;font-weight:400;margin-top:10px">
      <input type="checkbox" id="promo-min-check" style="width:auto"> ¿Aplica a compra mínima?
    </label>
    <div id="promo-min-wrap" hidden>
      <label>Compra mínima de (Q) *</label><input id="promo-min" type="number" step="0.01" placeholder="Ej: 50.00">
    </div>` : '';

  abrirModal('🎁 Promociones', listaPromos + formAdmin,
    esAdmin ? async () => {
      const ids = promoElegidos.map(p => p.id);
      const tipoSel = $('#promo-tipo').value;
      let valorPromo = Number($('#promo-valor').value) || 0;
      let comboN = 2;
      if (tipoSel === 'combo') {
        const [lv, pg] = ($('#promo-combo-n').value || '2-1').split('-').map(Number);
        comboN = lv; valorPromo = pg; // valor_promo guarda cuántas PAGA en el combo
      }
      const body = {
        nombre: $('#promo-nombre').value,
        fecha_inicio: $('#promo-inicio').value,
        fecha_fin: $('#promo-fin').value,
        establecimiento_id: Number($('#promo-sucursal').value) || null,
        compra_minima_aplica: $('#promo-min-check').checked,
        compra_minima: Number($('#promo-min') ? $('#promo-min').value : 0) || 0,
        tipo_promo: tipoSel, valor_promo: valorPromo, combo_n: comboN,
        producto_ids: ids
      };
      if (!body.nombre) { alert('El nombre de la promoción es obligatorio'); return false; }
      if (tipoSel === 'porcentaje' && (valorPromo <= 0 || valorPromo > 100)) { alert('El porcentaje debe estar entre 1 y 100'); return false; }
      if (tipoSel === 'quetzales' && valorPromo <= 0) { alert('Indica los quetzales de descuento'); return false; }
      if (tipoSel === 'personalizada' && valorPromo <= 0) { alert('Indica el monto (Q) por el que se cobrará la promoción'); return false; }
      if (!ids.length) { alert('Agrega al menos un producto (por categoría o con el buscador)'); return false; }
      if (!body.fecha_inicio || !body.fecha_fin) { alert('Indica la fecha de inicio y fin'); return false; }
      if (body.fecha_fin < body.fecha_inicio) { alert('La fecha de fin no puede ser anterior a la de inicio'); return false; }
      if ($('#promo-min-check').checked && body.compra_minima <= 0) { alert('Indica el monto de la compra mínima'); return false; }
      await api('/promociones', { method: 'POST', body });
      alert('✅ Promoción creada');
      modalPromociones();
      return true;
    } : () => false);

  const chk = $('#promo-min-check');
  if (chk) chk.addEventListener('change', e => { $('#promo-min-wrap').hidden = !e.target.checked; });
  const selTipo = $('#promo-tipo');
  if (selTipo) selTipo.addEventListener('change', () => {
    const t = selTipo.value;
    $('#promo-combo-wrap').hidden = t !== 'combo';
    $('#promo-valor-wrap').hidden = t === 'combo';
    if (t === 'porcentaje') $('#lbl-promo-valor').textContent = 'Porcentaje de descuento (%) *';
    if (t === 'quetzales') $('#lbl-promo-valor').textContent = 'Descuento fijo (Q) *';
    if (t === 'personalizada') $('#lbl-promo-valor').textContent = 'Monto (Q) por el que se cobrará la promoción *';
  });

  // ---- Selector de productos: categoría completa o buscador (sin checkboxes) ----
  let promoElegidos = []; // {id, nombre}
  const pintarElegidos = () => {
    const w = $('#promo-elegidos');
    if (!w) return;
    w.innerHTML = promoElegidos.length
      ? '<small style="color:#6b7280">Productos en la promoción:</small><div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">' +
        promoElegidos.map((p, i) => `<span style="background:#f0fdf4;border:1px solid #16a34a;border-radius:999px;padding:4px 10px;font-size:12px;font-weight:600">
          ${p.nombre} <button type="button" data-qpromo="${i}" style="background:none;border:none;color:#b91c1c;cursor:pointer;font-weight:800">✕</button></span>`).join('') + '</div>'
      : '<small style="color:#9ca3af">Aún no has agregado productos (usa la categoría completa o el buscador).</small>';
    w.querySelectorAll('[data-qpromo]').forEach(b => b.addEventListener('click', () => {
      promoElegidos.splice(Number(b.dataset.qpromo), 1);
      pintarElegidos(); pintarBusqueda();
    }));
  };
  const pintarBusqueda = () => {
    const w = $('#promo-buscar-res');
    if (!w) return;
    const q = ($('#promo-buscar').value || '').trim().toLowerCase();
    if (!q) { w.innerHTML = '<small style="color:#9ca3af">Escribe para buscar productos y agregarlos con el botón +.</small>'; return; }
    const res = productos.filter(p2 =>
      (p2.nombre.toLowerCase().includes(q) || String(p2.sku || '').toLowerCase().includes(q))).slice(0, 30);
    w.innerHTML = res.map(p2 => `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid #f3f4f6">
      <span style="font-size:13px">${p2.nombre} <small style="color:#6b7280">· ${p2.categoria} · ${Q(p2.precio)}</small></span>
      <button type="button" data-addp="${p2.id}" ${promoElegidos.some(e => e.id === p2.id) ? 'disabled style="opacity:.4"' : ''} class="btn-green-outline" style="padding:3px 10px;font-size:12px">+ Agregar</button>
    </div>`).join('') || '<small style="color:#9ca3af">Sin resultados.</small>';
    w.querySelectorAll('[data-addp]').forEach(b => b.addEventListener('click', () => {
      const p2 = productos.find(x => x.id === Number(b.dataset.addp));
      if (p2 && !promoElegidos.some(e => e.id === p2.id)) { promoElegidos.push({ id: p2.id, nombre: p2.nombre }); pintarElegidos(); pintarBusqueda(); }
    }));
  };
  const btnAddCat = $('#promo-add-cat');
  if (btnAddCat) btnAddCat.addEventListener('click', () => {
    const cat = $('#promo-cat').value;
    if (!cat) { alert('Elige primero una categoría'); return; }
    let agregados = 0;
    productos.filter(p2 => p2.categoria === cat).forEach(p2 => {
      if (!promoElegidos.some(e => e.id === p2.id)) { promoElegidos.push({ id: p2.id, nombre: p2.nombre }); agregados++; }
    });
    pintarElegidos(); pintarBusqueda();
    alert(agregados ? `✅ Se agregaron ${agregados} producto(s) de la categoría "${cat}"` : 'Todos los productos de esa categoría ya estaban agregados');
  });
  const inBuscar = $('#promo-buscar');
  if (inBuscar) inBuscar.addEventListener('input', pintarBusqueda);
  pintarElegidos(); pintarBusqueda();
  document.querySelectorAll('[data-delpromo]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar esta promoción?')) return;
    await api('/promociones/' + b.dataset.delpromo, { method: 'DELETE' });
    modalPromociones();
  }));
}

// ---------- TRASLADOS DE INVENTARIO (cajeros y admin) ----------
let itemsTraslado = [];

async function renderTraslados() {
  productos = await api('/productos');
  const emp = empresaInfo || await api('/empresa');
  const traslados = await api('/traslados');
  const ests = emp.establecimientos || [];
  itemsTraslado = [];
  const nombreEst = id => { const e = ests.find(x => x.id === id); return e ? `${e.codigo} — ${e.nombre_comercial}` : '—'; };
  // Bodega de salida SIEMPRE fija a la sucursal del usuario (si tiene una asignada)
  const miSucursal = me.establecimiento_id ? ests.find(e => e.id === Number(me.establecimiento_id)) : null;
  $('#view').innerHTML = `
    <h2 style="margin-bottom:4px">Traslados de Inventario</h2>
    <p style="color:#6b7280;font-size:14px;margin-bottom:16px">Pide traslados entre bodegas/sucursales. Un traslado necesita la <b>confirmación del administrador</b> para mover el inventario.</p>
    ${ests.length > 1 ? `<div class="toolbar" style="margin-bottom:14px">
      <select id="tr-ver-sucursal">${ests.map(e => `<option value="${e.id}">${e.codigo} — ${e.nombre_comercial}</option>`).join('')}</select>
      <button class="btn-green-outline" id="btn-tr-ver">👁 Ver productos de otra sucursal</button>
    </div>` : ''}
    <div class="panel" style="margin-bottom:18px">
      <h3>Nuevo traslado</h3>
      ${miSucursal
        ? `<div class="field"><label>Bodega de salida (tu sucursal, no se puede cambiar)</label>
             <input value="🏬 ${miSucursal.codigo} — ${miSucursal.nombre_comercial}" readonly style="background:#f3f4f6;font-weight:600"></div>`
        : `<div class="field"><label>Bodega de salida *</label>
             <select id="tr-salida"><option value="">Selecciona…</option>${ests.map(e => `<option value="${e.id}">${e.codigo} — ${e.nombre_comercial}</option>`).join('')}</select>
           </div>`}
      <div class="field"><label>Bodega de ingreso *</label>
        <select id="tr-ingreso"><option value="">Selecciona…</option>${ests.filter(e => !miSucursal || e.id !== miSucursal.id).map(e => `<option value="${e.id}">${e.codigo} — ${e.nombre_comercial}</option>`).join('')}</select>
      </div>
      <div class="field"><label>Producto a trasladar *</label>
        <select id="tr-producto"><option value="">Selecciona…</option>${productos.map(p => `<option value="${p.id}">${p.nombre} (Stock: ${p.stock})</option>`).join('')}</select>
      </div>
      <div class="field"><label>Cantidad *</label><input id="tr-cantidad" type="number" min="1" value="1"></div>
      <button class="btn-green" id="btn-tr-add">+ Agregar al traslado</button>
      <div id="tr-items" style="margin-top:12px"></div>
      <button class="btn-dark btn-block" style="margin-top:14px" id="btn-tr-confirmar">📨 Pedir Confirmación de Traslado</button>
      <p class="login-error" id="tr-error"></p>
    </div>
    <table>
      <thead><tr><th>Id</th><th>Productos</th><th>Usuario</th><th>Fecha y hora</th><th>Estado</th><th>Decisión del admin</th></tr></thead>
      <tbody id="tr-body"></tbody>
    </table>`;
  const pintarTrItems = () => {
    $('#tr-items').innerHTML = itemsTraslado.length
      ? itemsTraslado.map((it, i) => `<div class="cart-line" style="justify-content:space-between">
          <span>${it.nombre} × ${it.cantidad}</span>
          <button data-rm="${i}" style="background:#fee2e2;color:#b91c1c;border:none;border-radius:8px;padding:4px 10px;cursor:pointer">✕</button>
        </div>`).join('')
      : '<p class="empty-hint">Agrega los productos que vas a trasladar.</p>';
    document.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => {
      itemsTraslado.splice(Number(b.dataset.rm), 1);
      pintarTrItems();
    }));
  };
  pintarTrItems();
  const btnVer = $('#btn-tr-ver');
  if (btnVer) btnVer.addEventListener('click', async () => {
    const idEst = Number($('#tr-ver-sucursal').value);
    try {
      const prods = await api('/traslados/stock/' + idEst);
      const conStock = prods.filter(p => p.stock > 0);
      alert('📦 Productos registrados en: ' + nombreEst(idEst) + '\n\n' +
        (conStock.length ? conStock.map(p => `• ${p.nombre} — Stock: ${p.stock}`).join('\n')
          : 'Esta sucursal no tiene productos ingresados aún (puedes enviarle un traslado).'));
    } catch (e) { alert(e.message); }
  });
  $('#btn-tr-add').addEventListener('click', () => {
    $('#tr-error').textContent = '';
    const pid = Number($('#tr-producto').value);
    const cant = Number($('#tr-cantidad').value) || 0;
    const p = productos.find(x => x.id === pid);
    if (!p) { $('#tr-error').textContent = 'Selecciona un producto'; return; }
    if (cant <= 0) { $('#tr-error').textContent = 'La cantidad debe ser mayor a cero'; return; }
    const ya = itemsTraslado.find(x => x.id === pid);
    const totalCant = (ya ? ya.cantidad : 0) + cant;
    if (totalCant > p.stock) { $('#tr-error').textContent = `Solo hay ${p.stock} unidades de ${p.nombre}`; return; }
    if (ya) ya.cantidad = totalCant;
    else itemsTraslado.push({ id: pid, nombre: p.nombre, cantidad: cant });
    pintarTrItems();
  });
  $('#btn-tr-confirmar').addEventListener('click', async () => {
    $('#tr-error').textContent = '';
    if (miSucursal) {
      // La salida es la sucursal del usuario, fija
      var salida = Number(me.establecimiento_id);
    } else {
      var salida = Number($('#tr-salida').value);
      if (!salida) { $('#tr-error').textContent = 'Selecciona la bodega de salida'; return; }
    }
    const ingreso = Number($('#tr-ingreso').value);
    if (!ingreso) { $('#tr-error').textContent = 'Selecciona la bodega de ingreso'; return; }
    if (salida === ingreso) { $('#tr-error').textContent = 'Las bodegas de salida e ingreso no pueden ser la misma'; return; }
    if (!itemsTraslado.length) { $('#tr-error').textContent = 'Agrega al menos un producto al traslado'; return; }
    if (!confirm(`¿Enviar la solicitud de traslado de ${itemsTraslado.length} producto(s) de "${nombreEst(salida)}" a "${nombreEst(ingreso)}"?\n\nEl traslado quedará PENDIENTE hasta que el administrador lo confirme, y le llegará una notificación por correo.`)) return;
    try {
      const r = await api('/traslados', { method: 'POST', body: {
        bodega_salida: salida, bodega_ingreso: ingreso,
        items: itemsTraslado.map(i => ({ id: i.id, cantidad: i.cantidad }))
      }});
      alert('📨 Solicitud de traslado No. ' + String(r.id).padStart(4, '0') + ' enviada.\n\nQueda PENDIENTE hasta que el administrador la confirme; el inventario se moverá solo cuando sea aprobada.');
      renderTraslados();
    } catch (e) { $('#tr-error').textContent = e.message; }
  });
  const BADGE_TR = { pendiente: '<span class="badge low">⏳ Pendiente de confirmación</span>', aprobado: '<span class="badge ok">✅ Aprobado</span>', rechazado: '<span class="badge out">❌ Rechazado</span>' };
  $('#tr-body').innerHTML = traslados.map(t => `<tr>
    <td><b>#${String(t.id).padStart(4, '0')}</b></td>
    <td><button class="btn-green-outline" data-ver="${t.id}" style="padding:6px 12px">📦 Ver productos (${t.items.length})</button></td>
    <td>${t.usuario_nombre || '—'}</td>
    <td>${new Date(t.fecha).toLocaleString('es-GT')}</td>
    <td>${BADGE_TR[t.estado || 'aprobado']}</td>
    <td>${(me.rol === 'admin' && t.estado === 'pendiente')
      ? `<button class="btn-green" data-aprobar="${t.id}" style="padding:6px 10px">✅ Aceptar</button> <button data-rechazar="${t.id}" style="padding:6px 10px;background:#fee2e2;color:#b91c1c;border:none;border-radius:9px;cursor:pointer">❌ Rechazar</button>`
      : (t.estado === 'pendiente' ? '<small style="color:#6b7280">Esperando al admin…</small>' : '—')}</td>
  </tr>`).join('') || '<tr><td colspan="6" class="empty-hint">Aún hay traslados registrados.</td></tr>';
  document.querySelectorAll('[data-aprobar]').forEach(b => b.addEventListener('click', async () => {
    const t = traslados.find(x => x.id === Number(b.dataset.aprobar));
    if (!confirm(`✅ ¿ACEPTAR el traslado #${String(t.id).padStart(4, '0')}?\nDe: ${nombreEst(t.bodega_salida_id)} → A: ${nombreEst(t.bodega_ingreso_id)}\n${t.items.map(i => '• ' + i.nombre + ' × ' + i.cantidad).join('\n')}\n\nEl inventario se moverá al aceptar.`)) return;
    try {
      await api('/traslados/' + t.id + '/decision', { method: 'POST', body: { decision: 'aprobado' } });
      alert('✅ Traslado aprobado: el inventario ya se movió.');
      renderTraslados();
    } catch (e) { alert(e.message); }
  }));
  document.querySelectorAll('[data-rechazar]').forEach(b => b.addEventListener('click', async () => {
    const t = traslados.find(x => x.id === Number(b.dataset.rechazar));
    if (!confirm(`❌ ¿RECHAZAR el traslado #${String(t.id).padStart(4, '0')} de ${t.usuario_nombre}? No se moverá ningún inventario.`)) return;
    try {
      await api('/traslados/' + t.id + '/decision', { method: 'POST', body: { decision: 'rechazado' } });
      alert('❌ Traslado rechazado. El inventario no se movió.');
      renderTraslados();
    } catch (e) { alert(e.message); }
  }));
  document.querySelectorAll('[data-ver]').forEach(b => b.addEventListener('click', () => {
    const t = traslados.find(x => x.id === Number(b.dataset.ver));
    alert('📦 Traslado #' + String(t.id).padStart(4, '0') +
      '\nDe: ' + nombreEst(t.bodega_salida_id) + '\nA: ' + nombreEst(t.bodega_ingreso_id) +
      '\n\nProductos:\n' + t.items.map(i => `• ${i.nombre} × ${i.cantidad}`).join('\n') +
      '\n\nRealizado por: ' + t.usuario_nombre + '\n' + new Date(t.fecha).toLocaleString('es-GT'));
  }));
}

// ---------- COMPRAS (solo admin) ----------
async function renderCompras() {
  const compras = await api('/compras');
  const totalCompras = compras.reduce((s, c) => s + Number(c.total), 0);
  $('#view').innerHTML = `
    <h2 style="margin-bottom:4px">Compras</h2>
    <p style="color:#6b7280;font-size:14px;margin-bottom:16px">Registra las compras de productos para tu inventario. Solo verás las compras de la sucursal donde tienes la sesión iniciada; el stock comprado entra a esa sucursal.</p>
    <div class="cards-row">
      <div class="stat-card"><div class="lbl">🧾 Compras registradas</div><div class="val">${compras.length}</div></div>
      <div class="stat-card"><div class="lbl">💰 Total invertido en compras</div><div class="val">${Q(totalCompras)}</div></div>
    </div>
    <div class="toolbar">
      <button class="btn-dark" id="btn-add-compra">+ Registrar compra</button>
      <button class="btn-dark" id="btn-upload-compra" style="background:#3b82f6">📥 Subir Excel</button>
      <a class="btn-green-outline" href="/api/compras/plantilla">📄 Plantilla Excel</a>
      <input type="file" id="compra-file" accept=".xlsx" hidden>
    </div>
    <table>
      <thead><tr><th>No. Factura</th><th>No. Compra</th><th>Nombre Excel</th><th>Proveedor</th><th>Sucursal</th><th>Fecha y hora</th><th>Total de la compra</th></tr></thead>
      <tbody id="compras-body"></tbody>
    </table>`;
  $('#compras-body').innerHTML = compras.map(c => `<tr>
    <td>${c.factura_no || '—'}</td>
    <td><b>#${String(c.id).padStart(3, '0')}</b></td>
    <td>${c.nombre_excel || '—'}</td>
    <td>${c.proveedor || '—'}</td>
    <td>${c.sucursal || '—'}</td>
    <td>${new Date(c.fecha).toLocaleString('es-GT')}</td>
    <td><b>${Q(c.total)}</b></td>
  </tr>`).join('') || '<tr><td colspan="7" class="empty-hint">Aún no hay compras registradas en tu sucursal.</td></tr>';
  $('#btn-add-compra').addEventListener('click', modalCompra);
  $('#btn-upload-compra').addEventListener('click', () => $('#compra-file').click());
  $('#compra-file').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    if (!f.name.toLowerCase().endsWith('.xlsx')) { alert('Solo se aceptan archivos Excel (.xlsx)'); return; }
    const reader = new FileReader();
    reader.onload = async ev => {
      const base64 = String(ev.target.result).split(',')[1];
      try {
        const r = await api('/compras/excel', { method: 'POST', body: { archivo: base64, nombre: f.name } });
        alert('✅ Compra registrada: ' + r.count + ' producto(s) agregados al inventario');
        renderCompras();
      } catch (err) { alert('❌ ' + err.message); }
    };
    reader.readAsDataURL(f);
    e.target.value = '';
  });
}

function modalCompra() {
  abrirModal('Registrar Compra', `
    <label>Numero de factura (de la compra)</label><input id="c-factura" placeholder="Ej: F001">
    <label>Proveedor (empresa que te vende)</label><input id="c-proveedor" placeholder="Ej: Distribuidora GT">
    <label>SKU / Código de barras (usa N/A si no tiene)</label><input id="c-sku" value="N/A">
    <label>Nombre del producto *</label><input id="c-nombre">
    <label>Categoría</label><input id="c-categoria" placeholder="general">
    <label>Precio (Q) — precio de venta</label><input id="c-precio" type="number" step="0.01" value="0">
    <label>Costo (Q) — lo que te costó</label><input id="c-costo" type="number" step="0.01" value="0">
    <label>Cantidad comprada (unidades que entran al stock)</label><input id="c-stock" type="number" value="0">
    <label>Fecha de vencimiento (opcional)</label><input id="c-vence" type="date">
    <label>Total de la compra (Q) — déjalo en 0 para calcularlo (costo × cantidad)</label><input id="c-total" type="number" step="0.01" value="0">`,
    async () => {
      const it = {
        sku: $('#c-sku').value.trim() || 'N/A',
        nombre: $('#c-nombre').value.trim(),
        categoria: $('#c-categoria').value.trim() || 'general',
        precio: Number($('#c-precio').value) || 0,
        costo: Number($('#c-costo').value) || 0,
        stock: Number($('#c-stock').value) || 0,
        fecha_vencimiento: $('#c-vence').value || ''
      };
      if (!it.nombre) { alert('El nombre del producto es obligatorio'); return false; }
      try {
        await api('/compras', { method: 'POST', body: {
          factura_no: $('#c-factura').value.trim(),
          proveedor: $('#c-proveedor').value.trim(),
          total: Number($('#c-total').value) || 0,
          items: [it]
        }});
        alert('✅ Compra registrada y agregada al inventario');
        renderCompras();
        return true;
      } catch (e) { alert(e.message); return false; }
    });
}

// ---------- REPORTES ----------
let reportesSeccion = null; // null = menú, 'ventas' = reportes de ventas, 'caja' = aperturas y cierres

async function renderReportes() {
  if (!reportesSeccion) return renderMenuReportes();
  if (reportesSeccion === 'caja') return renderReportesCaja();
  await renderReportesVentas();
}

function btnVolverReportes() {
  return `<button class="btn-green-outline" id="btn-rep-back">← Volver a Reportes</button>`;
}
function listenerVolverReportes() {
  const b = $('#btn-rep-back');
  if (b) b.addEventListener('click', () => { reportesSeccion = null; renderReportes(); });
}

// Menú del apartado Reportes: elegir entre ventas o caja
async function renderMenuReportes() {
  $('#view').innerHTML = `
    <h2 style="text-align:center;margin:10px 0 2px">📊 Reportes</h2>
    <p class="empty-hint" style="margin-bottom:24px">Elige qué reporte quieres ver</p>
    <div class="menu-inicio">
      <button class="btn-inicio" data-rep="ventas"><span class="mi-icono">💰</span><span>Reportes de Ventas</span></button>
      <button class="btn-inicio" data-rep="caja"><span class="mi-icono">🧾</span><span>Apertura y Cierre de Caja</span></button>
    </div>`;
  document.querySelectorAll('.btn-inicio').forEach(b => b.addEventListener('click', () => {
    reportesSeccion = b.dataset.rep;
    renderReportes();
  }));
}

// Reporte de caja: aperturas y cierres
async function renderReportesCaja() {
  const regs = await api('/caja/registros');
  const aperturas = regs.filter(r => r.tipo === 'apertura').length;
  const cierres = regs.filter(r => r.tipo === 'cierre').length;
  $('#view').innerHTML = `
    <div class="toolbar">
      ${btnVolverReportes()}
      <h2 style="flex:1">🧾 Reporte de Caja — Aperturas y Cierres</h2>
      <a class="btn-green-outline" href="/api/caja/excel">⬇️ Descargar Excel</a>
    </div>
    <div class="cards-row">
      <div class="stat-card"><div class="lbl">🔓 Aperturas registradas</div><div class="val">${aperturas}</div></div>
      <div class="stat-card"><div class="lbl">🔒 Cierres registrados</div><div class="val">${cierres}</div></div>
    </div>
    <table>
      <thead><tr><th>No.</th><th>Tipo</th><th>Fecha y hora</th><th>Vendedor</th><th>Realizado por</th><th>Sucursal</th><th>Ventas del periodo</th></tr></thead>
      <tbody id="caja-body"></tbody>
    </table>`;
  $('#caja-body').innerHTML = regs.map(r => `<tr>
    <td><b>#${String(r.id).padStart(3, '0')}</b></td>
    <td>${r.tipo === 'apertura' ? '<span class="badge ok">🔓 Apertura</span>' : '<span class="badge low">🔒 Cierre</span>'}</td>
    <td>${new Date(r.fecha).toLocaleString('es-GT')}</td>
    <td>${r.vendedor || '—'}</td>
    <td>${r.usuario_nombre || '—'}</td>
    <td>${r.sucursal || '—'}</td>
    <td>${r.tipo === 'cierre' ? '<b>' + Q(r.total_ventas) + '</b>' : '—'}</td>
  </tr>`).join('') || '<tr><td colspan="7" class="empty-hint">Aún no hay aperturas ni cierres de caja registrados.</td></tr>';
  listenerVolverReportes();
}

async function renderReportesVentas() {
  const d = await api('/reportes?rango=' + rango);
  const P = d.porPeriodo || [];
  const maxG = Math.max(...P.map(x => Number(x.ganancia)), 1);
  const fmtQ = n => n >= 100 ? Math.round(n) : Number(n).toFixed(2);
  const ejeY = [1, 0.75, 0.5, 0.25, 0].map(f => `<span>Q${fmtQ(maxG * f)}</span>`).join('');
  const etiqueta = b => {
    if (rango === 'dia') return b + 'h';
    if (rango === 'anual') return new Date(2026, Number(b) - 1, 1).toLocaleDateString('es-GT', { month: 'short' });
    if (rango === 'semana') return new Date(b).toLocaleDateString('es-GT', { weekday: 'short', day: 'numeric' });
    return new Date(b).toLocaleDateString('es-GT', { day: 'numeric', month: 'short' });
  };
  $('#view').innerHTML = `
    <div class="toolbar">
      ${btnVolverReportes()}
      <div class="filter-group">
        ${[['dia', 'Día'], ['semana', 'Semana'], ['mes', 'Mes'], ['trimestre', 'Trimestre'], ['anual', 'Anual'], ['todo', 'Todo']].map(([k, n]) =>
          `<button data-r="${k}" class="${rango === k ? 'active' : ''}">${n}</button>`).join('')}
      </div>
      <a class="btn-green-outline" href="/api/reportes/excel?rango=${rango}">📊 Excel Minimarket</a>
    </div>
    <div class="cards-row">
      <div class="stat-card"><div class="lbl">Ingresos</div><div class="val">${Q(d.cards.ingresos)}</div></div>
      <div class="stat-card"><div class="lbl">Ganancia</div><div class="val">${Q(d.cards.ganancia)}</div></div>
      <div class="stat-card"><div class="lbl">Margen</div><div class="val">${Number(d.cards.margen).toFixed(1)}%</div></div>
      <div class="stat-card"><div class="lbl">Ventas</div><div class="val">${d.cards.ventas}</div></div>
    </div>
    <div class="report-grid">
      <div class="panel">
        <h3>Ganancia por ${rango === 'dia' ? 'Hora' : rango === 'anual' ? 'Mes' : 'Día'}</h3>
        <div class="chart-box">
          <div class="chart-y">${ejeY}</div>
          <div class="chart-area">
            ${P.map(x => `<div class="bar-col" title="Ganancia: ${Q(x.ganancia)} · Ingresos: ${Q(x.ingresos)}">
              <div class="bar" style="height:${(Number(x.ganancia) / maxG * 100).toFixed(1)}%"></div>
              <div class="bar-label">${etiqueta(x.bucket)}</div>
            </div>`).join('') || '<p class="empty-hint">Sin ventas en este periodo.</p>'}
          </div>
        </div>
      </div>
      <div>
        <div class="panel">
          <h3>Top Productos por Ingresos</h3>
          <ul class="ranking-list">${d.top.map((t, i) => `<li><span>${i + 1}. ${t.nombre}</span><b>${Q(t.ingresos)}</b></li>`).join('') || '<li>Sin datos</li>'}</ul>
        </div>
        <div class="panel" style="margin-top:14px">
          <h3>Más Vendidos</h3>
          <ul class="ranking-list">${d.mas.map(t => `<li><span>${t.nombre}</span><b>${t.cant} u.</b></li>`).join('') || '<li>Sin datos</li>'}</ul>
        </div>
        <div class="panel" style="margin-top:14px">
          <h3>Menos Vendidos</h3>
          <ul class="ranking-list">${d.menos.map(t => `<li><span>${t.nombre}</span><b>${t.cant} u.</b></li>`).join('') || '<li>Sin datos</li>'}</ul>
        </div>
      </div>
    </div>`;
  document.querySelectorAll('.filter-group button').forEach(b => b.addEventListener('click', () => {
    rango = b.dataset.r;
    renderReportesVentas();
  }));
  listenerVolverReportes();
}

// ---------- CLIENTES ----------
async function renderClientes() {
  clientes = await api('/clientes');
  const compras = clientes.reduce((s, c) => s + Number(c.compras), 0);
  $('#view').innerHTML = `
    <div class="cards-row">
      <div class="stat-card"><div class="lbl">👥 Total Clientes</div><div class="val">${clientes.length}</div></div>
      <div class="stat-card"><div class="lbl">🛍️ Total Compras</div><div class="val">${compras}</div></div>
    </div>
    <div class="toolbar">
      <input type="text" id="cli-buscar" placeholder="Buscar por NIT o nombre...">
      <a class="btn-green-outline" href="/api/clientes/excel">⬇️ Descargar Excel</a>
    </div>
    <table>
      <thead><tr><th>Cliente</th><th>NIT</th><th>Compras</th><th>Total comprado</th><th>Última compra</th></tr></thead>
      <tbody id="cli-body"></tbody>
    </table>`;
  $('#cli-buscar').addEventListener('input', e => { busquedaCli = e.target.value; pintarClientes(); });
  pintarClientes();
}

function pintarClientes() {
  const f = clientes.filter(c => (c.cliente + ' ' + c.nit).toLowerCase().includes(busquedaCli.toLowerCase()));
  $('#cli-body').innerHTML = f.map(c => `<tr>
    <td><b>${c.cliente}</b></td><td>${c.nit}</td><td>${c.compras}</td><td>${Q(c.total_comprado)}</td>
    <td>${c.ultima ? new Date(c.ultima).toLocaleDateString('es-GT') : '—'}</td>
  </tr>`).join('') || '<tr><td colspan="5" class="empty-hint">Sin resultados.</td></tr>';
}

// ---------- USUARIOS (solo admin) ----------
let usuariosLista = [];
let userSel = null;

async function renderUsuarios() {
  usuariosLista = await api('/usuarios');
  userSel = null;
  $('#view').innerHTML = `
    <h2 style="margin-bottom:4px">Usuarios y roles</h2>
    <p style="color:#6b7280;font-size:14px;margin-bottom:16px">Solo el administrador puede crear usuarios y asignar roles. Los usuarios que agregues aparecerán en la pantalla de login.</p>
    <div class="toolbar">
      <button class="btn-dark" id="btn-agregar-user">+ Agregar usuario</button>
      <button class="btn-dark" id="btn-editar-user" style="background:#3b82f6">✏️ Editar usuario</button>
      <button class="btn-danger" id="btn-eliminar-user">🗑️ Eliminar usuario</button>
    </div>
    <p class="empty-hint" style="text-align:left;margin-bottom:10px">Haz clic en un usuario de la lista para seleccionarlo antes de Editar o Eliminar.</p>
    <div id="users-list">
      ${usuariosLista.map((u, i) => `<div class="user-row user-row-click" data-uid="${u.id}">
        <div class="user-avatar" style="background:${['#a7d7ff', '#d3a7ff', '#e0e0e0', '#ffd6a5', '#b2f2bb'][i % 5]};color:#1f2937;">${(u.nombre || u.username).charAt(0).toUpperCase()}</div>
        <div class="user-info">
          <div class="uname">${u.nombre || u.username}</div>
          <div class="uemail">${u.email || u.username} · ${locUsuario(u)}</div>
        </div>
        <select data-rol="${u.id}">
          <option value="admin" ${u.rol === 'admin' ? 'selected' : ''}>Administrador</option>
          <option value="cajero" ${u.rol === 'cajero' ? 'selected' : ''}>Cajero</option>
        </select>
      </div>`).join('')}
    </div>`;
  pintarSeleccionUser();
  document.querySelectorAll('.user-row-click').forEach(r => r.addEventListener('click', e => {
    if (e.target.tagName === 'SELECT' || e.target.tagName === 'OPTION') return;
    userSel = Number(r.dataset.uid);
    pintarSeleccionUser();
  }));
  document.querySelectorAll('[data-rol]').forEach(s => s.addEventListener('change', async () => {
    try { await api('/usuarios/' + s.dataset.rol, { method: 'PUT', body: { rol: s.value } }); }
    catch (e) { alert(e.message); renderUsuarios(); }
  }));
  $('#btn-agregar-user').addEventListener('click', () => modalUsuario());
  $('#btn-editar-user').addEventListener('click', () => {
    const u = usuariosLista.find(x => x.id === userSel);
    if (!u) { alert('Primero haz clic en un usuario de la lista para seleccionarlo'); return; }
    modalUsuario(u);
  });
  $('#btn-eliminar-user').addEventListener('click', async () => {
    const u = usuariosLista.find(x => x.id === userSel);
    if (!u) { alert('Primero haz clic en un usuario de la lista para seleccionarlo'); return; }
    if (u.id === me.id) { alert('No puedes eliminar tu propia cuenta aquí (usa Config)'); return; }
    if (!confirm('¿Eliminar al usuario "' + (u.nombre || u.username) + '"?')) return;
    await api('/usuarios/' + u.id, { method: 'DELETE' }).catch(e => alert(e.message));
    renderUsuarios();
  });
}

function pintarSeleccionUser() {
  document.querySelectorAll('.user-row-click').forEach(r => {
    r.style.outline = Number(r.dataset.uid) === userSel ? '3px solid #16a34a' : 'none';
    r.style.outlineOffset = '2px';
  });
}

function locUsuario(u) {
  const ests = (empresaInfo && empresaInfo.establecimientos) || [];
  const baz = (empresaInfo && empresaInfo.bazares) || [];
  if (u.establecimiento_id) { const e = ests.find(x => x.id === u.establecimiento_id); return e ? `🏬 ${e.codigo} — ${e.nombre_comercial}` : '🏬 Sucursal'; }
  if (u.bazar_id) { const z = baz.find(x => x.id === u.bazar_id); return z ? `🎪 ${z.nombre}` : '🎪 Bazar'; }
  return '🏠 Sin sucursal ni bazar';
}

function modalUsuario(u) {
  const esNuevo = !u;
  const ests = (empresaInfo && empresaInfo.establecimientos) || [];
  const baz = (empresaInfo && empresaInfo.bazares) || [];
  const valActual = u ? (u.establecimiento_id ? 'est:' + u.establecimiento_id : (u.bazar_id ? 'bazar:' + u.bazar_id : '')) : '';
  abrirModal(`${esNuevo ? 'Agregar' : 'Editar'} Usuario`, `
    <label>Escribe su nombre *</label>
    <input id="m-user-nombre" placeholder="Ej: María" value="${u ? (u.nombre || u.username) : ''}">
    <label>Contraseña (números, con la que ingresará desde login) *</label>
    <input id="m-user-pin" inputmode="numeric" placeholder="Ej: 4567" value="">
    <label>Sucursal o bazar donde estará *</label>
    <select id="m-user-loc">
      <option value="">Sin sucursal ni bazar (solo 1 usuario puede quedar así)</option>
      ${ests.map(e => `<option value="est:${e.id}" ${valActual === 'est:' + e.id ? 'selected' : ''}>🏬 ${e.codigo} — ${e.nombre_comercial}</option>`).join('')}
      ${baz.map(z => `<option value="bazar:${z.id}" ${valActual === 'bazar:' + z.id ? 'selected' : ''}>🎪 ${z.nombre}</option>`).join('')}
    </select>`,
    async () => {
      const nombre = $('#m-user-nombre').value.trim();
      const pinNuevo = $('#m-user-pin').value.trim();
      const loc = $('#m-user-loc').value;
      if (!nombre) { alert('El nombre no puede quedar en blanco'); return false; }
      if (!pinNuevo || !/^\d{4,8}$/.test(pinNuevo)) { alert('La contraseña debe tener de 4 a 8 números'); return false; }
      const establecimiento_id = loc.startsWith('est:') ? Number(loc.slice(4)) : null;
      const bazar_id = loc.startsWith('bazar:') ? Number(loc.slice(6)) : null;
      try {
        if (esNuevo) {
          await api('/usuarios', { method: 'POST', body: {
            username: nombre, nombre: nombre, email: '', pin: pinNuevo, rol: 'cajero', establecimiento_id, bazar_id
          }});
        } else {
          await api('/usuarios/' + u.id, { method: 'PUT', body: {
            nombre: nombre, username: nombre, pin: pinNuevo, establecimiento_id, bazar_id
          }});
        }
        renderUsuarios();
        return true;
      } catch (e) { alert(e.message); return false; }
    });
}

// ---------- VENDEDORES (solo admin) ----------
async function renderVendedores() {
  const vend = await api('/vendedores');
  const txtComision = v => v.tipo_comision === 'quetzales'
    ? `Comisión fija: ${Q(v.comision)} por venta`
    : `Comisión: ${Number(v.comision)}% por venta`;
  $('#view').innerHTML = `
    <h2 style="margin-bottom:4px">Vendedores</h2>
    <p style="color:#6b7280;font-size:14px;margin-bottom:16px">Registra a las personas que atienden el punto de venta, su forma de comisión y si están activos. Los vendedores inactivos no aparecerán al hacer ventas.</p>
    <div class="toolbar">
      <button class="btn-dark" id="btn-add-vend">+ Agregar vendedor</button>
    </div>
    <div id="vend-list">
      ${vend.length ? vend.map(v => `<div class="cart-line" style="justify-content:space-between">
        <span><b>🧑‍💼 ${v.nombre}</b> ${v.activo ? '<span class="badge ok">Activo</span>' : '<span class="badge out">Inactivo</span>'}<br>
        <small style="color:#6b7280">${txtComision(v)}</small></span>
        <span>
          <button class="btn-green-outline" data-edit-vend="${v.id}" style="padding:6px 12px">✏️ Editar</button>
          <button data-del-vend="${v.id}" style="padding:6px 12px;background:#fee2e2;color:#b91c1c;border:none;border-radius:9px;cursor:pointer">🗑️ Eliminar</button>
        </span>
      </div>`).join('') : '<p class="empty-hint">Aún no hay vendedores registrados.</p>'}
    </div>`;
  $('#btn-add-vend').addEventListener('click', () => modalVendedor(null));
  document.querySelectorAll('[data-edit-vend]').forEach(b => b.addEventListener('click', () =>
    modalVendedor(vend.find(v => v.id === Number(b.dataset.editVend)))));
  document.querySelectorAll('[data-del-vend]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este vendedor?')) return;
    try { await api('/vendedores/' + b.dataset.delVend, { method: 'DELETE' }); renderVendedores(); }
    catch (e) { alert(e.message); }
  }));
}

function modalVendedor(v) {
  const esNuevo = !v;
  const tipo = v ? v.tipo_comision : 'porcentaje';
  abrirModal(`${esNuevo ? 'Agregar' : 'Editar'} Vendedor`, `
    <label>Nombre del vendedor *</label>
    <input id="m-vend-nombre" placeholder="Ej: Juan Pérez" value="${v ? v.nombre : ''}">
    <label>¿Cómo ganará su comisión? *</label>
    <select id="m-vend-tipo">
      <option value="porcentaje" ${tipo === 'porcentaje' ? 'selected' : ''}>📊 Por porcentaje de cada venta</option>
      <option value="quetzales" ${tipo === 'quetzales' ? 'selected' : ''}>💵 En quetzales por cada venta</option>
    </select>
    <label id="lbl-vend-comision">${tipo === 'quetzales' ? 'Cantidad de quetzales por venta (Q) *' : 'Porcentaje de comisión *'}</label>
    <input id="m-vend-comision" type="number" step="0.01" min="0" value="${v ? Number(v.comision) : 0}" placeholder="Ej: ${tipo === 'quetzales' ? '5.00' : '10'}">
    <label style="display:flex;gap:8px;align-items:center;font-weight:400;margin-top:10px">
      <input type="checkbox" id="m-vend-activo" style="width:auto" ${v ? (v.activo ? 'checked' : '') : 'checked'}>
      Vendedor activo (si se desmarca, no aparecerá en el apartado de ventas)
    </label>`,
    async () => {
      const nombre = $('#m-vend-nombre').value.trim();
      const tipoSel = $('#m-vend-tipo').value;
      const comision = Number($('#m-vend-comision').value) || 0;
      const activo = $('#m-vend-activo').checked;
      if (!nombre) { alert('El nombre del vendedor es obligatorio'); return false; }
      if (comision < 0) { alert('La comisión no puede ser negativa'); return false; }
      if (tipoSel === 'porcentaje' && comision > 100) { alert('El porcentaje de comisión no puede ser mayor a 100'); return false; }
      try {
        const body = { nombre, tipo_comision: tipoSel, comision, activo };
        if (esNuevo) await api('/vendedores', { method: 'POST', body });
        else await api('/vendedores/' + v.id, { method: 'PUT', body });
        renderVendedores();
        return true;
      } catch (e) { alert(e.message); return false; }
    });
  // Cambia la etiqueta del campo según el tipo de comisión elegido
  $('#m-vend-tipo').addEventListener('change', e => {
    $('#lbl-vend-comision').textContent = e.target.value === 'quetzales'
      ? 'Cantidad de quetzales por venta (Q) *' : 'Porcentaje de comisión *';
  });
}

// ---------- CONFIG (solo admin) ----------
let logoData = null;
let cfgTab = 'info';

async function renderConfig() {
  logoData = null;
  $('#view').innerHTML = `
    <h2 style="margin-bottom:16px">Configuración</h2>
    <div class="tabs" style="border:none;padding:0 0 12px;margin-bottom:6px">
      <button class="tab${cfgTab === 'info' ? ' active' : ''}" data-cfg="info">🏢 Información de Empresa</button>
      <button class="tab${cfgTab === 'suc' ? ' active' : ''}" data-cfg="suc">🏬 Sucursales / Establecimientos (SAT)</button>
      <button class="tab${cfgTab === 'bazar' ? ' active' : ''}" data-cfg="bazar">🎪 Bazar</button>
    </div>
    <div id="cfg-panel"></div>`;
  document.querySelectorAll('[data-cfg]').forEach(b => b.addEventListener('click', () => {
    cfgTab = b.dataset.cfg;
    renderConfig();
  }));
  if (cfgTab === 'info') await renderCfgInfo();
  else if (cfgTab === 'suc') await renderCfgSucursales();
  else await renderCfgBazar();
}

// ----- Pestaña: Información de Empresa -----
async function renderCfgInfo() {
  const c = await api('/config');
  $('#cfg-panel').innerHTML = `
    <div class="config-card">
      <h3>Información de la Empresa</h3>
      <div class="logo-upload" id="logo-upload">
        ${c.logo ? `<img src="${c.logo}" style="max-height:80px;max-width:180px;border-radius:8px">` : 'Haz clic para subir logo<br><small>PNG, JPG hasta 5MB</small>'}
        <input type="file" id="c-logo-file" accept="image/png,image/jpeg" hidden>
      </div>
      <p class="empty-hint" style="text-align:left;margin-bottom:10px" id="logo-hint"></p>
      <div class="field"><label>Nombre de la Empresa *</label><input id="c-nombre" value="${c.nombre_empresa || ''}"></div>
      <div class="field"><label>NIT de la Empresa</label><input id="c-nit" placeholder="Ej: 1234567-8" value="${c.nit_empresa || ''}"></div>
      <div class="field"><label>📧 Correo para notificaciones de traslados</label><input id="c-email-notificaciones" placeholder="admin@tuempresa.com" value="${c.email_notificaciones || ''}"><small style="color:#6b7280">Aquí llegarán los correos para confirmar o rechazar traslados pendientes.</small></div>
      <div class="field"><label>Serie de Factura</label><input id="c-serie" value="${c.serie_factura || 'A'}"></div>
      <div class="field"><label>Próxima Factura No.</label><input id="c-factura" type="number" value="${c.proxima_factura || 1}"></div>
      <button class="btn-dark" style="margin-top:16px" id="btn-guardar-cfg">Guardar Cambios</button>
    </div>
    <div class="config-card danger-zone">
      <h3>⚠️ Eliminar Cuenta</h3>
      <p>Esta acción no se puede deshacer. Se eliminará tu perfil de usuario (rol y configuración asociada) y se cerrará tu sesión. Asegúrate de tener una copia de tus datos antes de continuar.</p>
      <button class="btn-danger" id="btn-eliminar-cuenta">Eliminar Cuenta</button>
    </div>`;
  $('#logo-upload').addEventListener('click', () => $('#c-logo-file').click());
  $('#c-logo-file').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    if (!['image/png', 'image/jpeg'].includes(f.type)) { alert('Solo se aceptan imágenes PNG o JPG'); return; }
    if (f.size > 5 * 1024 * 1024) { alert('La imagen supera los 5MB'); return; }
    const reader = new FileReader();
    reader.onload = ev => {
      logoData = ev.target.result;
      $('#logo-upload').innerHTML = `<img src="${logoData}" style="max-height:80px;max-width:180px;border-radius:8px"><br><small>Logo listo para guardar</small>`;
    };
    reader.readAsDataURL(f);
  });
  $('#btn-guardar-cfg').addEventListener('click', async () => {
    const nitEmp = $('#c-nit').value.trim().toUpperCase();
    if (nitEmp && !validarNITSAT(nitEmp)) { alert('❌ El NIT de la empresa no es válido según el algoritmo de la SAT. Revísalo (formato: 1234567-8, con su dígito verificador).'); return; }
    if (!$('#c-nombre').value.trim()) { alert('El nombre de la empresa es obligatorio'); return; }
    const body = {
      nombre_empresa: $('#c-nombre').value,
      nit_empresa: nitEmp,
      serie_factura: $('#c-serie').value,
      proxima_factura: Number($('#c-factura').value) || 1,
      email_notificaciones: $('#c-email-notificaciones').value.trim()
    };
    if (logoData) body.logo = logoData;
    await api('/config', { method: 'PUT', body });
    alert('✅ Configuración guardada');
    renderCfgInfo();
  });
  $('#btn-eliminar-cuenta').addEventListener('click', async () => {
    if (!confirm('¿Seguro que quieres eliminar tu cuenta? Esta acción no se puede deshacer.')) return;
    await api('/cuenta/eliminar', { method: 'POST' });
    location.reload();
  });
}

// ----- Pestaña: Sucursales / Establecimientos (SAT) -----
async function renderCfgSucursales() {
  const emp = await api('/empresa').catch(() => empresaInfo);
  const ests = (emp && emp.establecimientos) || [];
  $('#cfg-panel').innerHTML = `
    <div class="config-card">
      <h3>🏬 Sucursales / Establecimientos (SAT)</h3>
      <p style="color:#6b7280;font-size:13px;margin:6px 0 12px">Cada sucursal tiene su código de establecimiento ante la SAT. La app valida el formato legal y que el código sea único dentro de tu empresa. <br><small>Nota: la SAT no ofrece un servicio en línea público para consultar códigos de establecimientos, así que la verificación es de formato y unicidad; los datos legales los confirmas con tus documentos de inscripción SAT.</small></p>
      <div id="suc-lista"></div>
      <button class="btn-dark" style="margin-top:12px" id="btn-add-sucursal">+ Agregar Sucursal</button>
    </div>`;
  const pintar = () => {
    $('#suc-lista').innerHTML = ests.map(e => `
      <div class="cart-line" style="justify-content:space-between;align-items:flex-start">
        <span><b>Código SAT ${e.codigo} · ${e.nombre_comercial}</b><br>
        <small style="color:#6b7280">${e.direccion_fiscal} · C.P. ${e.codigo_postal} · ${e.municipio}, ${e.departamento}</small></span>
        <span>
          <button class="btn-green-outline" data-edit-suc="${e.id}" style="padding:6px 12px">✏️ Editar</button>
          <button class="btn-danger-outline" data-del-suc="${e.id}" style="padding:6px 12px;background:#fee2e2;color:#b91c1c;border:none;border-radius:9px;cursor:pointer">🗑️ Eliminar</button>
        </span>
      </div>`).join('') || '<p class="empty-hint">Aún no hay sucursales registradas.</p>';
    document.querySelectorAll('[data-edit-suc]').forEach(b => b.addEventListener('click', () =>
      modalSucursal(ests.find(x => x.id === Number(b.dataset.editSuc)))));
    document.querySelectorAll('[data-del-suc]').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('¿Eliminar esta sucursal? Los traslados ya registrados se conservan en el historial.')) return;
      try {
        await api('/sucursales/' + b.dataset.delSuc, { method: 'DELETE' });
        empresaInfo = await api('/empresa').catch(() => empresaInfo);
        renderCfgSucursales();
      } catch (e) { alert(e.message); }
    }));
  };
  pintar();
  $('#btn-add-sucursal').addEventListener('click', () => modalSucursal(null));
}

function modalSucursal(e) {
  const esNuevo = !e;
  abrirModal(`${esNuevo ? 'Agregar' : 'Editar'} Sucursal (datos legales SAT)`, `
    <label>Código de establecimiento SAT * (numérico, ej: 1, 2, 10)</label><input id="s-codigo" value="${e ? e.codigo : ''}" placeholder="Ej: 2">
    <label>Nombre comercial *</label><input id="s-nombre" value="${e ? e.nombre_comercial : ''}" placeholder="Ej: Sucursal Zona 10">
    <label>Dirección fiscal *</label><input id="s-direccion" value="${e ? e.direccion_fiscal : ''}" placeholder="Calle, zona, número">
    <label>Código postal * (5 dígitos)</label><input id="s-postal" value="${e ? e.codigo_postal : ''}" placeholder="Ej: 01010">
    <label>Departamento *</label><input id="s-depto" value="${e ? e.departamento : ''}" placeholder="Ej: Guatemala">
    <label>Municipio *</label><input id="s-muni" value="${e ? e.municipio : ''}" placeholder="Ej: Guatemala">`,
    async () => {
      const body = {
        codigo: $('#s-codigo').value.trim(),
        nombre_comercial: $('#s-nombre').value.trim(),
        direccion_fiscal: $('#s-direccion').value.trim(),
        codigo_postal: $('#s-postal').value.trim(),
        departamento: $('#s-depto').value.trim(),
        municipio: $('#s-muni').value.trim()
      };
      if (!/^[0-9]{1,4}$/.test(body.codigo)) { alert('❌ El código de establecimiento SAT es numérico (1 a 4 dígitos)'); return false; }
      if (!body.nombre_comercial) { alert('El nombre comercial es obligatorio'); return false; }
      if (!body.direccion_fiscal) { alert('La dirección fiscal es obligatoria'); return false; }
      if (!/^[0-9]{5}$/.test(body.codigo_postal)) { alert('❌ El código postal de Guatemala son 5 dígitos (ej: 01010)'); return false; }
      if (!body.departamento) { alert('El departamento es obligatorio'); return false; }
      if (!body.municipio) { alert('El municipio es obligatorio'); return false; }
      try {
        if (esNuevo) await api('/sucursales', { method: 'POST', body });
        else await api('/sucursales/' + e.id, { method: 'PUT', body });
        alert(esNuevo ? '✅ Sucursal agregada' : '✅ Sucursal actualizada');
        empresaInfo = await api('/empresa').catch(() => empresaInfo);
        renderCfgSucursales();
        return true;
      } catch (err) { alert(err.message); return false; }
    });
}

// ----- Pestaña: Bazar -----
async function renderCfgBazar() {
  const emp = await api('/empresa').catch(() => empresaInfo);
  const baz = (emp && emp.bazares) || [];
  $('#cfg-panel').innerHTML = `
    <div class="config-card">
      <h3>🎪 Bazar</h3>
      <p style="color:#6b7280;font-size:13px;margin:6px 0 12px">Registra los puestos que tu empresa tendrá en bazares o eventos temporales. Los bazares cuya fecha de final ya venció se eliminan automáticamente, pero quedan registrados en el Excel.</p>
      <div id="bazar-lista"></div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
        <button class="btn-dark" id="btn-add-bazar">+ Agregar Bazar</button>
        <button class="btn-green" id="btn-excel-bazares">📥 Descargar Excel</button>
      </div>
    </div>`;
  const pintar = () => {
    $('#bazar-lista').innerHTML = baz.map(z => `
      <div class="cart-line" style="justify-content:space-between;align-items:flex-start">
        <span><b>🎪 ${z.nombre}</b><br>
        <small style="color:#6b7280">${z.lugar} · ${new Date(z.fecha_inicio).toLocaleDateString('es-GT')} → ${new Date(z.fecha_fin).toLocaleDateString('es-GT')}</small></span>
        <span>
          <button class="btn-green-outline" data-edit-bazar="${z.id}" style="padding:6px 12px">✏️ Editar</button>
          <button data-del-bazar="${z.id}" style="padding:6px 12px;background:#fee2e2;color:#b91c1c;border:none;border-radius:9px;cursor:pointer">🗑️ Eliminar</button>
        </span>
      </div>`).join('') || '<p class="empty-hint">Tu empresa no tiene puestos de bazar registrados.</p>';
    document.querySelectorAll('[data-edit-bazar]').forEach(b => b.addEventListener('click', () =>
      modalBazar(baz.find(x => x.id === Number(b.dataset.editBazar)))));
    document.querySelectorAll('[data-del-bazar]').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('¿Eliminar este puesto de bazar?')) return;
      try {
        await api('/bazares/' + b.dataset.delBazar, { method: 'DELETE' });
        renderCfgBazar();
      } catch (e) { alert(e.message); }
    }));
  };
  pintar();
  $('#btn-add-bazar').addEventListener('click', () => modalBazar(null));
  $('#btn-excel-bazares').addEventListener('click', () => { window.location.href = '/api/bazares/excel'; });
}

function modalBazar(z) {
  const esNuevo = !z;
  const fi = z && z.fecha_inicio ? new Date(z.fecha_inicio).toISOString().slice(0, 10) : '';
  const ff = z && z.fecha_fin ? new Date(z.fecha_fin).toISOString().slice(0, 10) : '';
  abrirModal(`${esNuevo ? 'Agregar' : 'Editar'} Bazar`, `
    <label>Nombre del Bazar *</label><input id="b-nombre" value="${z ? z.nombre : ''}" placeholder="Ej: Bazar Navideño">
    <label>Lugar *</label><input id="b-lugar" value="${z ? z.lugar : ''}" placeholder="Ej: Parque Central, Totonicapán">
    <label>Fecha de inicio *</label><input id="b-inicio" type="date" value="${fi}">
    <label>Fecha de final *</label><input id="b-fin" type="date" value="${ff}">`,
    async () => {
      const body = {
        nombre: $('#b-nombre').value.trim(),
        lugar: $('#b-lugar').value.trim(),
        fecha_inicio: $('#b-inicio').value,
        fecha_fin: $('#b-fin').value
      };
      if (!body.nombre) { alert('El nombre del bazar es obligatorio'); return false; }
      if (!body.lugar) { alert('El lugar es obligatorio'); return false; }
      if (!body.fecha_inicio) { alert('La fecha de inicio es obligatoria'); return false; }
      if (!body.fecha_fin) { alert('La fecha de final es obligatoria'); return false; }
      if (body.fecha_fin < body.fecha_inicio) { alert('La fecha de final no puede ser anterior a la de inicio'); return false; }
      try {
        if (esNuevo) await api('/bazares', { method: 'POST', body });
        else await api('/bazares/' + z.id, { method: 'PUT', body });
        alert(esNuevo ? '✅ Bazar agregado' : '✅ Bazar actualizado');
        renderCfgBazar();
        return true;
      } catch (e) { alert(e.message); return false; }
    });
}

// ---------- Modal genérico ----------
function abrirModal(titulo, campos, onGuardar) {
  $('#modal').innerHTML = `<h3>${titulo}</h3>${campos}
    <div class="modal-actions">
      <button class="btn-dark" id="m-save">Guardar</button>
      <button id="m-cancel" style="background:#6b7280;color:#fff;border:none;border-radius:9px;padding:10px 16px;font-weight:600;cursor:pointer">Cancelar</button>
    </div>`;
  $('#modal-overlay').hidden = false;
  $('#m-cancel').addEventListener('click', cerrarModal);
  $('#m-save').addEventListener('click', async () => {
    if (await onGuardar() !== false) cerrarModal();
  });
}
function cerrarModal() { $('#modal-overlay').hidden = true; }
$('#modal-overlay').addEventListener('click', e => { if (e.target.id === 'modal-overlay') cerrarModal(); });

// ---------- Inicio: restaurar sesión si existe ----------
(async () => {
  pintarPin();
  try {
    me = await api('/me');
    entrarApp();
  } catch (e) { /* se queda en el login esperando el CUE */ }
})();