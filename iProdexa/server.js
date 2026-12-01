const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const nodemailer = require('nodemailer');

// ✉️ CONFIGURA AQUÍ EL CORREO ACTUAL ✉️ — CONFIGURACIÓN PARA LAS NOTIFICACIONES DE TRASLADOS —
// Con Gmail: pasa el correo y una "contraseña de aplicación" (no la normal):
// Google → https://myaccount.google.com/apppasswords
const SMTP = {
  user: 'TU_CORREO@gmail.com',      // <-- PON AQUÍ TU CORREO (selección del panel de iProdexa)
  pass: 'TU_CONTRASENA_DE_APLICACION' // <-- PON AQUÍ TU CONTRASEÑA DE APLICACIÓN
};
let transporter = null;
function enviarCorreoPara(destinatario, asunto, html) {
  try {
    if (!SMTP.user || SMTP.user.includes('TU_CORREO')) return; // sin configurar: solo se nota en la app
    if (!destinatario) return;
    if (!transporter) transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: SMTP.user, pass: SMTP.pass }
    });
    transporter.sendMail({ from: `"iProdexa" <${SMTP.user}>`, to: destinatario, subject: asunto, html })
      .then(() => console.log('✉️ Correo enviado a ' + destinatario))
      .catch(err => console.error('❌ No se pudo enviar el correo:', err.message));
  } catch (e) { console.error('❌ Error preparando correo:', e.message); }
}
const ExcelJS = require('exceljs');
const { pool, DB } = require('./db');

const app = express();
app.use(express.json({ limit: '12mb' }));
app.use(express.static('public'));
app.use(session({
  secret: 'prodexa-cambia-esta-clave-privada',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 12 * 60 * 60 * 1000 }
}));

// ---------- Middleware de roles ----------
function auth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'No autenticado' });
  next();
}
function soloAdmin(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'No autenticado' });
  if (req.session.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede hacer esto' });
  next();
}

// ---------- Multi-empresa (CUE: Código Único Empresarial) ----------
const poolsEmpresas = new Map();

function generarCUE() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return 'PX-' + code;
}

async function empresaPorCue(cue) {
  const [rows] = await pool.query('SELECT * FROM empresas WHERE cue = ?', [String(cue || '').trim().toUpperCase()]);
  return rows[0] || null;
}

// Cada empresa tiene SU PROPIA base de datos (aislamiento total de datos)
async function getEmpresaPool(empresa) {
  if (poolsEmpresas.has(empresa.id)) return poolsEmpresas.get(empresa.id);
  const p = mysql.createPool({ host: DB.host, user: DB.user, password: DB.password, database: empresa.db_name });
  await initEmpresaDB(p);
  poolsEmpresas.set(empresa.id, p);
  return p;
}

// Middleware: todas las rutas /api (excepto registro y verificación de CUE) operan sobre la BD de la empresa de la sesión
app.use('/api', async (req, res, next) => {
  if (req.path === '/registro' || req.path === '/empresa/cue' || req.path === '/logout') return next();
  try {
    if (!req.session.cue) return res.status(401).json({ error: 'Primero ingresa el CUE de tu empresa' });
    const emp = await empresaPorCue(req.session.cue);
    if (!emp) return res.status(401).json({ error: 'El CUE no corresponde a ninguna empresa registrada' });
    // Control de acceso por estado de la empresa (manejado por el panel del dueño de iProdexa)
    const estadoEmpresa = emp.estado || 'activo';
    if (estadoEmpresa === 'desactivado')
      return res.status(403).json({ error: '⛔ Tu empresa está DESACTIVADA. Contacta al administrador de iProdexa.' });
    if (estadoEmpresa === 'pendiente_pago')
      return res.status(403).json({ error: '💳 Tu empresa está PENDIENTE DE PAGO. Contacta al administrador de iProdexa para poder usar el sistema.' });
    req.emp = emp;
    req.ep = await getEmpresaPool(emp);
    next();
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Autenticación ----------
// Paso 1 del login: verificar el CUE y abrir la sesión de la empresa
app.post('/api/empresa/cue', async (req, res) => {
  try {
    const cue = String((req.body || {}).cue || '').trim().toUpperCase();
    if (!cue) return res.status(400).json({ error: 'Escribe el CUE de tu empresa' });
    const emp = await empresaPorCue(cue);
    if (!emp) return res.status(401).json({ error: 'Ese CUE no corresponde a ninguna empresa registrada' });
    req.session.cue = emp.cue;
    res.json({ cue: emp.cue, nombre_comercial: emp.nombre_comercial, razon_social: emp.razon_social });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, pin } = req.body || {};
    if (!username || !pin) return res.status(400).json({ error: 'Selecciona un usuario e ingresa tu PIN' });
    const [rows] = await req.ep.query('SELECT * FROM usuarios WHERE username = ?', [String(username).trim()]);
    const u = rows[0];
    if (!u || !bcrypt.compareSync(String(pin), u.pin_hash))
      return res.status(401).json({ error: 'Usuario o PIN incorrecto' });
    req.session.user = { id: u.id, username: u.username, nombre: u.nombre || u.username, email: u.email, rol: u.rol,
      establecimiento_id: u.establecimiento_id || null, bazar_id: u.bazar_id || null };
    // Nombre de la sucursal donde trabaja el usuario (para ventas, compras e inventario por sucursal)
    if (u.establecimiento_id) {
      const [e] = await pool.query('SELECT codigo, nombre_comercial FROM establecimientos WHERE id = ?', [u.establecimiento_id]);
      if (e.length) req.session.user.sucursal = { id: u.establecimiento_id, codigo: e[0].codigo, nombre: e[0].nombre_comercial };
    }
    res.json(req.session.user);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get('/api/me', auth, (req, res) => res.json(req.session.user));

// Datos de la empresa actual: tipo (comercial/servicios), giro, establecimientos (bodegas/sucursales) y bazares
app.get('/api/empresa', auth, async (req, res) => {
  try {
    await limpiarBazaresExpirados(req.emp.id, req.ep); // auto-elimina bazares vencidos (deja registro en el historial)
    const [ests] = await pool.query('SELECT id, codigo, nombre_comercial, direccion_fiscal, codigo_postal, departamento, municipio FROM establecimientos WHERE empresa_id = ? ORDER BY id', [req.emp.id]);
    const [baz] = await pool.query('SELECT id, nombre, lugar, fecha_inicio, fecha_fin FROM bazares WHERE empresa_id = ? ORDER BY id', [req.emp.id]);
    res.json({
      nombre_comercial: req.emp.nombre_comercial,
      razon_social: req.emp.razon_social,
      tipo_empresa: req.emp.tipo_empresa || 'comercial',
      giro: req.emp.giro || '',
      establecimientos: ests,
      bazares: baz
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Bodegas/sucursales de la empresa (para traslados)
app.get('/api/establecimientos', auth, async (req, res) => {
  const [ests] = await pool.query('SELECT id, codigo, nombre_comercial, departamento, municipio FROM establecimientos WHERE empresa_id = ? ORDER BY id', [req.emp.id]);
  res.json(ests);
});

// Usuarios de la empresa del CUE ingresado (sin datos sensibles)
app.get('/api/usuarios/nombres', async (req, res) => {
  let [rows] = await req.ep.query('SELECT id, username, nombre, rol FROM usuarios ORDER BY id');
  // Auto-curación: si la base de datos de la empresa quedó sin usuarios, se crea el usuario inicial
  // (solo para bases de datos de prueba creadas manualmente; las empresas registradas siempre tienen su usuario maestro)
  if (!rows.length) {
    await req.ep.query('INSERT INTO usuarios (username, nombre, email, pin_hash, rol) VALUES (?,?,?,?,?)',
      ['Jair', 'Jair', '', bcrypt.hashSync('1234', 10), 'admin']);
    [rows] = await req.ep.query('SELECT id, username, nombre, rol FROM usuarios ORDER BY id');
  }
  res.json(rows);
});

// ---------- Productos ----------
// Campos adicionales según el tipo de empresa (comercial: ropa u otros · servicios)
function camposProducto(b) {
  const s = v => String(v == null ? '' : v).trim();
  return {
    nombre: s(b.nombre),
    sku: s(b.sku) || 'N/A',
    categoria: s(b.categoria) || 'general',
    precio: Number(b.precio) || 0,
    costo: Number(b.costo) || 0,
    stock: Number(b.stock) || 0,
    fecha_vencimiento: s(b.fecha_vencimiento) || null,
    descripcion: s(b.descripcion),
    observaciones: s(b.observaciones),
    talla: s(b.talla),
    color: s(b.color),
    unidad_medida: s(b.unidad_medida),
    tipo_servicio: s(b.tipo_servicio),
    duracion: s(b.duracion)
  };
}

app.get('/api/productos', auth, async (req, res) => {
  // El stock que ve cada usuario es el de SU sucursal (si tiene una asignada)
  const est = req.session.user.establecimiento_id || null;
  const [rows] = est
    ? await req.ep.query(`SELECT p.*, COALESCE(bs.cantidad, p.stock) AS stock_sucursal
        FROM productos p LEFT JOIN bodega_stock bs ON bs.producto_id = p.id AND bs.establecimiento_id = ?
        ORDER BY p.nombre`, [est])
    : await req.ep.query('SELECT p.*, p.stock AS stock_sucursal FROM productos p ORDER BY p.nombre');
  res.json(rows);
});

app.post('/api/productos', soloAdmin, async (req, res) => {
  const c = camposProducto(req.body || {});
  if (!c.nombre) return res.status(400).json({ error: 'El nombre es obligatorio' });
  const [r] = await req.ep.query(
    `INSERT INTO productos (nombre, sku, categoria, precio, costo, stock, fecha_vencimiento, descripcion, observaciones, talla, color, unidad_medida, tipo_servicio, duracion)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [c.nombre, c.sku, c.categoria, c.precio, c.costo, c.stock, c.fecha_vencimiento, c.descripcion, c.observaciones, c.talla, c.color, c.unidad_medida, c.tipo_servicio, c.duracion]
  );
  // El stock inicial entra a la bodega de la sucursal del usuario que lo registra
  const est = req.session.user.establecimiento_id || null;
  if (est) await req.ep.query(
    'INSERT INTO bodega_stock (establecimiento_id, producto_id, cantidad) VALUES (?,?,?) ON DUPLICATE KEY UPDATE cantidad = cantidad + VALUES(cantidad)',
    [est, r.insertId, c.stock || 0]);
  res.json({ id: r.insertId });
});

app.put('/api/productos/:id', soloAdmin, async (req, res) => {
  const c = camposProducto(req.body || {});
  if (!c.nombre) return res.status(400).json({ error: 'El nombre es obligatorio' });
  await req.ep.query(
    `UPDATE productos SET nombre=?, sku=?, categoria=?, precio=?, costo=?, stock=?, fecha_vencimiento=?, descripcion=?, observaciones=?, talla=?, color=?, unidad_medida=?, tipo_servicio=?, duracion=? WHERE id=?`,
    [c.nombre, c.sku, c.categoria, c.precio, c.costo, c.stock, c.fecha_vencimiento, c.descripcion, c.observaciones, c.talla, c.color, c.unidad_medida, c.tipo_servicio, c.duracion, req.params.id]
  );
  // Al editar el stock, se sincroniza la bodega de la sucursal del usuario que edita
  const est = req.session.user.establecimiento_id || null;
  if (est) await req.ep.query(
    'INSERT INTO bodega_stock (establecimiento_id, producto_id, cantidad) VALUES (?,?,?) ON DUPLICATE KEY UPDATE cantidad = VALUES(cantidad)',
    [est, req.params.id, c.stock || 0]);
  res.json({ ok: true });
});

app.delete('/api/productos/:id', soloAdmin, async (req, res) => {
  await req.ep.query('DELETE FROM productos WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});

// ---------- Compras ----------
app.get('/api/compras', soloAdmin, async (req, res) => {
  // Cada usuario solo ve las compras de la sucursal donde tiene la sesión iniciada
  const est = req.session.user.establecimiento_id || null;
  const [rows] = await req.ep.query(
    est ? 'SELECT * FROM compras WHERE establecimiento_id = ? ORDER BY id DESC' : 'SELECT * FROM compras ORDER BY id DESC',
    est ? [est] : []);
  const [ests] = await pool.query('SELECT id, codigo, nombre_comercial FROM establecimientos WHERE empresa_id = ? ORDER BY id', [req.emp.id]);
  const nom = {}; ests.forEach(e => nom[e.id] = `${e.codigo} — ${e.nombre_comercial}`);
  rows.forEach(c => { c.sucursal = c.establecimiento_id ? (nom[c.establecimiento_id] || '—') : 'Global'; });
  res.json(rows);
});

app.post('/api/compras', soloAdmin, async (req, res) => {
  const { items, factura_no, proveedor, total } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'No hay productos en la compra' });
  const est = req.session.user.establecimiento_id || null; // la compra entra a la sucursal del usuario
  const conn = await req.ep.getConnection();
  await conn.beginTransaction();
  try {
    let totalCompra = Number(total) || 0;
    for (const it of items) {
      if (!it.nombre || !it.sku) throw new Error('Cada producto necesita SKU y nombre');
      const [ex] = await conn.query('SELECT id FROM productos WHERE sku = ?', [it.sku]);
      let pid;
      if (ex.length) {
        // El producto ya existe: se suman las unidades compradas al stock
        if (it.fecha_vencimiento) {
          await conn.query('UPDATE productos SET nombre=?, categoria=?, precio=?, costo=?, stock=stock+?, fecha_vencimiento=? WHERE id=?',
            [it.nombre, it.categoria || 'general', it.precio || 0, it.costo || 0, it.stock || 0, it.fecha_vencimiento, ex[0].id]);
        } else {
          await conn.query('UPDATE productos SET nombre=?, categoria=?, precio=?, costo=?, stock=stock+? WHERE id=?',
            [it.nombre, it.categoria || 'general', it.precio || 0, it.costo || 0, it.stock || 0, ex[0].id]);
        }
        pid = ex[0].id;
      } else {
        const [r] = await conn.query('INSERT INTO productos (sku, nombre, categoria, precio, costo, stock, fecha_vencimiento) VALUES (?,?,?,?,?,?,?)',
          [it.sku, it.nombre, it.categoria || 'general', it.precio || 0, it.costo || 0, it.stock || 0, it.fecha_vencimiento || null]);
        pid = r.insertId;
      }
      // El stock comprado entra a la bodega de la sucursal del usuario
      if (est && (it.stock || 0) > 0)
        await conn.query('INSERT INTO bodega_stock (establecimiento_id, producto_id, cantidad) VALUES (?,?,?) ON DUPLICATE KEY UPDATE cantidad = cantidad + VALUES(cantidad)',
          [est, pid, it.stock || 0]);
      if (!totalCompra) totalCompra += (Number(it.costo) || 0) * (Number(it.stock) || 0);
    }
    await conn.query('INSERT INTO compras (factura_no, proveedor, nombre_excel, total, establecimiento_id) VALUES (?,?,?,?,?)',
      [factura_no || '', proveedor || '', 'Registro manual', totalCompra, est]);
    await conn.commit();
    res.json({ ok: true, count: items.length });
  } catch (e) {
    await conn.rollback();
    res.status(400).json({ error: e.message });
  } finally { conn.release(); }
});

// Plantilla Excel para cargar compras (con fórmulas automáticas)
app.get('/api/compras/plantilla', soloAdmin, async (req, res) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Compras');
  ws.columns = [
    { header: 'SKU', width: 16 }, { header: 'Nombre', width: 24 }, { header: 'Categoría', width: 14 },
    { header: 'Precio', width: 10 }, { header: 'Costo', width: 10 }, { header: 'Stock', width: 9 },
    { header: 'Fecha de vencimiento', width: 18 }, { header: 'Numero de Factura', width: 16 },
    { header: 'Proveedor', width: 22 }, { header: 'Total', width: 12 }
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } };

  // Fila de ejemplo con fórmula Total = Costo × Stock
  const fila = ws.addRow(['7759863100012', 'Pepsi 600ml', 'bebidas', 7.00, 3.00, 24, '', 'F001', 'Distribuidora GT', '']);
  fila.getCell('J').value = { formula: 'E2*F2' };

  // Columna "Total de compra" (L), separada de "Total" (J) por una columna vacía (K)
  const filaH = ws.getRow(1);
  filaH.getCell('K').value = '';
  filaH.getCell('L').value = 'Total de compra';
  filaH.getCell('L').font = { bold: true, color: { argb: 'FFFFFFFF' } };
  filaH.getCell('L').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } };
  ws.getColumn('K').width = 4;
  ws.getColumn('L').width = 18;
  ws.getCell('L2').value = { formula: 'SUM($J$2:$J$1000)' };
  ws.getCell('L2').font = { bold: true };

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="Plantilla-Compras.xlsx"');
  await wb.xlsx.write(res);
  res.end();
});

// Subida de Excel de compras
app.post('/api/compras/excel', soloAdmin, async (req, res) => {
  try {
    if (!req.body || !req.body.archivo) return res.status(400).json({ error: 'No se recibió el archivo' });
    const base64 = String(req.body.archivo);
    if (!/^[A-Za-z0-9+/=]+$/.test(base64.slice(0, 100))) return res.status(400).json({ error: 'El archivo llegó corrupto. Intenta de nuevo.' });
    const buf = Buffer.from(base64, 'base64');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: 'El archivo no tiene hojas' });

    // Convierte cualquier tipo de celda de Excel a texto seguro
    const celda = v => {
      try {
        if (v === undefined || v === null) return '';
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
        if (typeof v === 'string') return v.trim();
        if (typeof v === 'object') {
          if (v.text !== undefined) return String(v.text).trim();
          if (Array.isArray(v.richText)) return v.richText.map(t => t.text || '').join('').trim();
          if (v.result !== undefined) return String(v.result).trim();
          if (v.sharedFormula) return '';
          return '';
        }
        return '';
      } catch (e) { return ''; }
    };

    // Extrae una fila completa como arreglo denso de textos
    const fila = row => {
      const vals = row.values || [];
      const out = [];
      for (let i = 0; i <= ws.columnCount + 1; i++) out.push(celda(vals[i]));
      return out;
    };

    // Buscar fila de encabezados (la que contiene "SKU")
    let headerRow = -1;
    ws.eachRow((row, n) => {
      if (headerRow > -1) return;
      if (fila(row).some(v => String(v || '').toLowerCase() === 'sku')) headerRow = n;
    });
    if (headerRow === -1) return res.status(400).json({ error: 'No se encontró la columna "SKU" en el archivo. Usa la plantilla Excel del botón verde.' });

    const headers = fila(ws.getRow(headerRow)).map(h => String(h || '').toLowerCase());
    const idx = nombreCol => headers.findIndex(h => h.includes(nombreCol));
    const iSku = idx('sku'), iNom = idx('nombre'), iCat = idx('categor'),
      iPre = idx('precio'), iCos = idx('costo'), iSto = idx('stock'),
      iVen = idx('vencimiento'), iFac = idx('factura'), iProv = idx('proveedor'), iTot = idx('total');
    if (iSku === -1 || iNom === -1) return res.status(400).json({ error: 'El archivo debe tener al menos las columnas SKU y Nombre' });

    // Buscar la columna "Total de compra" (a la derecha de Total, separada por una columna vacía)
    const iTotCompra = headers.findIndex(h => h.includes('total de compra'));
    let totalDeCompra = 0;
    if (iTotCompra > -1) {
      for (let n = headerRow + 1; n <= ws.rowCount && !totalDeCompra; n++) {
        const tv = fila(ws.getRow(n));
        const val = tv[iTotCompra];
        if (val) {
          const num = Number(String(val).replace(/[Q,\s]/g, ''));
          if (!isNaN(num) && num > 0) totalDeCompra = num;
        }
      }
    }

    const items = [];
    let factura = '', proveedor = '';
    for (let n = headerRow + 1; n <= ws.rowCount; n++) {
      const v = fila(ws.getRow(n));
      const g = i => (i > -1 && v[i] ? String(v[i]) : '');
      if (!g(iSku) && !g(iNom)) continue;
      items.push({
        sku: g(iSku) || 'N/A',
        nombre: g(iNom),
        categoria: g(iCat) || 'general',
        precio: Number(g(iPre)) || 0,
        costo: Number(g(iCos)) || 0,
        stock: Number(g(iSto)) || 0,
        fecha_vencimiento: g(iVen) || '',
        total: Number(g(iTot)) || 0
      });
      if (g(iFac)) factura = g(iFac);
      if (g(iProv)) proveedor = g(iProv);
    }
    if (!items.length) return res.status(400).json({ error: 'El archivo no tiene filas de productos debajo del encabezado' });
    if (!totalDeCompra) totalDeCompra = items.reduce((s, it) => s + (it.costo * it.stock), 0);

    // Registrar la compra: productos al inventario + un registro de compra
    const est = req.session.user.establecimiento_id || null; // la compra entra a la sucursal del usuario
    const conn = await req.ep.getConnection();
    await conn.beginTransaction();
    try {
      for (const it of items) {
        const [ex] = await conn.query('SELECT id FROM productos WHERE sku = ?', [it.sku]);
        let pid;
        if (ex.length) {
          if (it.fecha_vencimiento) {
            await conn.query('UPDATE productos SET nombre=?, categoria=?, precio=?, costo=?, stock=stock+?, fecha_vencimiento=? WHERE id=?',
              [it.nombre, it.categoria, it.precio, it.costo, it.stock, it.fecha_vencimiento, ex[0].id]);
          } else {
            await conn.query('UPDATE productos SET nombre=?, categoria=?, precio=?, costo=?, stock=stock+? WHERE id=?',
              [it.nombre, it.categoria, it.precio, it.costo, it.stock, ex[0].id]);
          }
          pid = ex[0].id;
        } else {
          const [r] = await conn.query('INSERT INTO productos (sku, nombre, categoria, precio, costo, stock, fecha_vencimiento) VALUES (?,?,?,?,?,?,?)',
            [it.sku, it.nombre, it.categoria, it.precio, it.costo, it.stock, it.fecha_vencimiento || null]);
          pid = r.insertId;
        }
        if (est && (it.stock || 0) > 0)
          await conn.query('INSERT INTO bodega_stock (establecimiento_id, producto_id, cantidad) VALUES (?,?,?) ON DUPLICATE KEY UPDATE cantidad = cantidad + VALUES(cantidad)',
            [est, pid, it.stock || 0]);
      }
      await conn.query('INSERT INTO compras (factura_no, proveedor, nombre_excel, total, establecimiento_id) VALUES (?,?,?,?,?)',
        [factura, proveedor, req.body.nombre || 'Archivo Excel', totalDeCompra, est]);
      await conn.commit();
      res.json({ ok: true, count: items.length });
    } catch (e) {
      await conn.rollback();
      res.status(400).json({ error: e.message });
    } finally { conn.release(); }
  } catch (e) {
    res.status(400).json({ error: 'No se pudo leer el archivo Excel: ' + e.message });
  }
});

// ---------- Ventas ----------
app.post('/api/ventas', auth, async (req, res) => {
  const conn = await req.ep.getConnection();
  await conn.beginTransaction();
  try {
    const { items, cliente_nit, cliente_nombre, metodo_pago } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) throw new Error('El carrito está vacío');
    const nit = (cliente_nit || 'CF').trim() || 'CF';
    const nom = (cliente_nombre || 'Consumidor Final').trim() || 'Consumidor Final';
    const metodo = ['efectivo', 'tarjeta', 'mixto'].includes(metodo_pago) ? metodo_pago : 'efectivo';

    // Vendedor que realiza la venta (registrado en el apartado Vendedores)
    const vendedorId = Number((req.body || {}).vendedor_id) || 0;
    if (!vendedorId) throw new Error('Selecciona el vendedor que realiza la venta');
    const [vend] = await conn.query('SELECT nombre, activo FROM vendedores WHERE id = ?', [vendedorId]);
    if (!vend.length) throw new Error('El vendedor seleccionado no existe');
    if (!vend[0].activo) throw new Error('El vendedor seleccionado está inactivo y no puede realizar ventas');
    const vendedorNombre = vend[0].nombre;

    // Sucursal del usuario con la sesión iniciada: solo se cobra su propio inventario
    const estId = req.session.user.establecimiento_id || null;
    const sucursalNombre = req.session.user.sucursal
      ? `${req.session.user.sucursal.codigo} — ${req.session.user.sucursal.nombre}` : '';

    const resueltos = [];
    let total = 0, ganancia = 0;
    for (const it of items) {
      const [p] = await conn.query('SELECT * FROM productos WHERE id=? FOR UPDATE', [it.id]);
      const prod = p[0];
      if (!prod) throw new Error('Producto no encontrado');
      let disponible;
      if (estId) {
        // Asegura que exista la fila de bodega de esta sucursal (para productos viejos usa el stock global)
        await conn.query('INSERT INTO bodega_stock (establecimiento_id, producto_id, cantidad) SELECT ?, id, stock FROM productos WHERE id=? ON DUPLICATE KEY UPDATE cantidad = cantidad',
          [estId, it.id]);
        const [bs] = await conn.query('SELECT cantidad FROM bodega_stock WHERE establecimiento_id=? AND producto_id=?', [estId, it.id]);
        disponible = bs[0].cantidad;
      } else {
        disponible = prod.stock;
      }
      if (disponible < it.cantidad)
        throw new Error(estId
          ? `Stock insuficiente de ${prod.nombre} en tu sucursal (disponible: ${disponible})`
          : 'Stock insuficiente de ' + prod.nombre);
      total += Number(prod.precio) * it.cantidad;
      ganancia += (Number(prod.precio) - Number(prod.costo)) * it.cantidad;
      resueltos.push({ prod, cantidad: it.cantidad });
      await conn.query('UPDATE productos SET stock = stock - ? WHERE id=?', [it.cantidad, it.id]);
      if (estId) await conn.query('UPDATE bodega_stock SET cantidad = cantidad - ? WHERE establecimiento_id=? AND producto_id=?', [it.cantidad, estId, it.id]);
    }

    // ---------- PROMOCIONES ACTIVAS: se detectan y aplican automáticamente ----------
    let promoDescuento = 0;
    const promosAplicadas = [];
    // Si el usuario eligió una promoción específica en el POS, solo esa aplica; si no, se detectan todas
    const promoElegida = Number((req.body || {}).promo_id) || 0;
    const [promosAct] = await conn.query(
      promoElegida
        ? 'SELECT * FROM promociones WHERE id = ? AND fecha_inicio <= CURDATE() AND fecha_fin >= CURDATE() AND (establecimiento_id IS NULL OR establecimiento_id <=> ?)'
        : 'SELECT * FROM promociones WHERE fecha_inicio <= CURDATE() AND fecha_fin >= CURDATE() AND (establecimiento_id IS NULL OR establecimiento_id <=> ?)',
      promoElegida ? [promoElegida, estId] : [estId]);
    for (const promo of promosAct) {
      const [pitems] = await conn.query('SELECT producto_id FROM promocion_items WHERE promocion_id = ?', [promo.id]);
      const enPromo = new Set(pitems.map(x => x.producto_id));
      const lineas = resueltos.filter(x => enPromo.has(x.prod.id));
      if (!lineas.length) continue;
      // Si la promo exige compra mínima, se verifica sobre los artículos de la promoción
      const subtotalPromo = lineas.reduce((s, x) => s + Number(x.prod.precio) * x.cantidad, 0);
      if (Number(promo.compra_minima) > 0 && subtotalPromo < Number(promo.compra_minima)) continue;
      let desc = 0;
      if (promo.tipo_promo === 'porcentaje') {
        desc = subtotalPromo * (Number(promo.valor_promo) / 100);
      } else if (promo.tipo_promo === 'quetzales') {
        desc = Math.min(Number(promo.valor_promo), subtotalPromo);
      } else if (promo.tipo_promo === 'combo') {
        // Combo "llevas N, pagas M": por cada grupo de N unidades, M-N salen gratis
        const llevas = Math.max(2, Number(promo.combo_n) || 2);
        const pagas = Math.min(llevas - 1, Math.max(1, Number(promo.valor_promo) || (llevas - 1)));
        for (const x of lineas) desc += Math.floor(x.cantidad / llevas) * (llevas - pagas) * Number(x.prod.precio);
      } else if (promo.tipo_promo === 'personalizada') {
        // Personalizada: el conjunto de artículos de la promo se cobra a un precio fijo
        desc = Math.max(subtotalPromo - Number(promo.valor_promo), 0);
      }
      desc = Math.round(desc * 100) / 100;
      if (desc > 0) {
        promoDescuento += desc;
        promosAplicadas.push({ nombre: promo.nombre, tipo: promo.tipo_promo, detalle:
          promo.tipo_promo === 'combo' ? `Combo ${promo.combo_n}×${Number(promo.valor_promo)}` :
          promo.tipo_promo === 'personalizada' ? `Precio especial ${Q(promo.valor_promo)}` :
          promo.tipo_promo === 'porcentaje' ? `${Number(promo.valor_promo)}% de descuento` : `${Q(promo.valor_promo)} de descuento`, descuento: desc });
      }
    }
    // Cap: la promoción nunca puede dejar la venta en 0 o negativa
    promoDescuento = Math.min(promoDescuento, total - 0.01);

    // Descuento opcional manual: si viene vacío o en 0, la venta se hace sin descuento extra
    let descuento = Number((req.body || {}).descuento) || 0;
    if (descuento < 0) throw new Error('El descuento no puede ser negativo');
    if (descuento + promoDescuento >= total) throw new Error(promosAplicadas.length
      ? 'El descuento manual no puede dejar la venta en cero (ya hay promoción aplicada)'
      : 'El descuento no puede ser igual o mayor al total de la venta');
    descuento += promoDescuento; // el descuento total incluye las promociones automáticas
    total -= descuento;
    ganancia = Math.max(ganancia - descuento, 0);

    const [cfg] = await conn.query('SELECT * FROM config WHERE id=1');
    const factura = (cfg[0] && cfg[0].proxima_factura) || 1;

    const [r] = await conn.query(
      'INSERT INTO ventas (cliente_nit, cliente_nombre, metodo_pago, usuario_id, usuario_nombre, total, ganancia, factura_no, descuento, vendedor_id, vendedor_nombre, sucursal_nombre) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [nit, nom, metodo, req.session.user.id, req.session.user.nombre || req.session.user.username, total, ganancia, factura, descuento, vendedorId, vendedorNombre, sucursalNombre]
    );
    for (const r2 of resueltos) {
      await conn.query(
        'INSERT INTO venta_items (venta_id, producto_id, nombre, cantidad, precio, costo) VALUES (?,?,?,?,?,?)',
        [r.insertId, r2.prod.id, r2.prod.nombre, r2.cantidad, r2.prod.precio, r2.prod.costo]
      );
    }
    await conn.query('INSERT INTO clientes (nit, nombre) VALUES (?,?) ON DUPLICATE KEY UPDATE nombre=VALUES(nombre)', [nit, nom]);
    await conn.query('UPDATE config SET proxima_factura = proxima_factura + 1 WHERE id=1');

    await conn.commit();
    // Se devuelven todos los datos de la venta para imprimir voucher y factura
    res.json({ ok: true, venta_id: r.insertId, total, factura, descuento, promo_descuento: promoDescuento, promos: promosAplicadas, metodo,
      vendedor: vendedorNombre, sucursal: sucursalNombre || 'Global',
      cliente: { nit, nombre: nom },
      items: resueltos.map(x => ({ nombre: x.prod.nombre, cantidad: x.cantidad, precio: Number(x.prod.precio) })) });
  } catch (e) {
    await conn.rollback();
    res.status(400).json({ error: e.message });
  } finally { conn.release(); }
});

// ---------- Caja: apertura y cierre de caja ----------
// Estado de la caja de la sucursal del usuario (o global si no tiene sucursal)
async function estadoCaja(req) {
  const est = req.session.user.establecimiento_id || null;
  const [rows] = await req.ep.query('SELECT * FROM caja WHERE establecimiento_id <=> ? ORDER BY id DESC LIMIT 1', [est]);
  const last = rows[0];
  return { abierta: !!(last && last.tipo === 'apertura'), ultimo: last || null };
}

app.get('/api/caja/estado', auth, async (req, res) => {
  try { res.json(await estadoCaja(req)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/caja/apertura', auth, async (req, res) => {
  try {
    const est = await estadoCaja(req);
    if (est.abierta) return res.status(400).json({ error: 'La caja ya está abierta; primero debes hacer el cierre' });
    const vendedorId = Number((req.body || {}).vendedor_id) || 0;
    if (!vendedorId) return res.status(400).json({ error: 'Selecciona el vendedor que realiza la apertura' });
    const [v] = await req.ep.query('SELECT nombre, activo FROM vendedores WHERE id = ?', [vendedorId]);
    if (!v.length) return res.status(400).json({ error: 'El vendedor seleccionado no existe' });
    if (!v[0].activo) return res.status(400).json({ error: 'El vendedor seleccionado está inactivo' });
    // Establecimiento SIEMPRE como número válido o NULL (evita que se mande NaN a MySQL)
    const estId = req.session.user.establecimiento_id == null ? null : (Number(req.session.user.establecimiento_id) || null);
    const [r] = await req.ep.query(
      'INSERT INTO caja (establecimiento_id, tipo, vendedor, usuario_nombre) VALUES (?,?,?,?)',
      [estId, 'apertura', v[0].nombre, req.session.user.nombre || req.session.user.username]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { console.error('❌ Apertura de caja:', e); res.status(500).json({ error: e.message }); }
});

app.post('/api/caja/cierre', auth, async (req, res) => {
  try {
    const est = await estadoCaja(req);
    if (!est.abierta) return res.status(400).json({ error: 'La caja no está abierta; abre la caja antes de cerrarla' });
    const vendedorId = Number((req.body || {}).vendedor_id) || 0;
    if (!vendedorId) return res.status(400).json({ error: 'Selecciona el vendedor que realiza el cierre' });
    const [v] = await req.ep.query('SELECT nombre, activo FROM vendedores WHERE id = ?', [vendedorId]);
    if (!v.length) return res.status(400).json({ error: 'El vendedor seleccionado no existe' });
    // Total de ventas desde la apertura de esta caja (por sucursal, o global si el usuario no tiene sucursal)
    const ap = est.ultimo;
    const nomSuc = req.session.user.sucursal ? `${req.session.user.sucursal.codigo} — ${req.session.user.sucursal.nombre}` : '';
    const [tRows] = await req.ep.query('SELECT COALESCE(SUM(total),0) AS total, COUNT(*) AS n FROM ventas WHERE fecha >= ? AND sucursal_nombre <=> ?',
      [new Date(ap.fecha), nomSuc]);
    // Montos SIEMPRE como números válidos (evita que se mande NaN a MySQL)
    const totalVentas = Number(tRows[0] && tRows[0].total) || 0;
    const nVentas = Number(tRows[0] && tRows[0].n) || 0;
    const estId = req.session.user.establecimiento_id == null ? null : (Number(req.session.user.establecimiento_id) || null);
    const [r] = await req.ep.query(
      'INSERT INTO caja (establecimiento_id, tipo, vendedor, usuario_nombre, total_ventas) VALUES (?,?,?,?,?)',
      [estId, 'cierre', v[0].nombre, req.session.user.nombre || req.session.user.username, totalVentas]);
    res.json({ ok: true, id: r.insertId, total: totalVentas, ventas: nVentas });
  } catch (e) { console.error('❌ Cierre de caja:', e); res.status(500).json({ error: e.message }); }
});

// Historial de aperturas y cierres para reportes
app.get('/api/caja/registros', auth, async (req, res) => {
  try {
    const [rows] = await req.ep.query('SELECT * FROM caja ORDER BY id DESC LIMIT 300');
    const [ests] = await pool.query('SELECT id, codigo, nombre_comercial FROM establecimientos WHERE empresa_id = ? ORDER BY id', [req.emp.id]);
    const nom = {}; ests.forEach(e => nom[e.id] = `${e.codigo} — ${e.nombre_comercial}`);
    rows.forEach(c => { c.sucursal = c.establecimiento_id ? (nom[c.establecimiento_id] || '—') : 'Global'; });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Excel del reporte de caja (aperturas y cierres)
app.get('/api/caja/excel', auth, async (req, res) => {
  try {
    const [rows] = await req.ep.query('SELECT * FROM caja ORDER BY id ASC');
    const [ests] = await pool.query('SELECT id, codigo, nombre_comercial FROM establecimientos WHERE empresa_id = ? ORDER BY id', [req.emp.id]);
    const nom = {}; ests.forEach(e => nom[e.id] = `${e.codigo} — ${e.nombre_comercial}`);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Caja');
    ws.columns = [
      { header: 'No.', key: 'id', width: 8 },
      { header: 'Tipo', key: 'tipo', width: 14 },
      { header: 'Fecha y hora', key: 'fecha', width: 22 },
      { header: 'Vendedor', key: 'vendedor', width: 22 },
      { header: 'Realizado por (usuario)', key: 'usuario_nombre', width: 24 },
      { header: 'Sucursal', key: 'sucursal', width: 24 },
      { header: 'Ventas del periodo', key: 'total_ventas', width: 20 }
    ];
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } };
    for (const r of rows) {
      ws.addRow({ id: r.id, tipo: r.tipo === 'apertura' ? 'Apertura' : 'Cierre',
        fecha: new Date(r.fecha).toLocaleString('es-GT'), vendedor: r.vendedor || '—',
        usuario_nombre: r.usuario_nombre || '—',
        sucursal: r.establecimiento_id ? (nom[r.establecimiento_id] || '—') : 'Global',
        total_ventas: r.tipo === 'cierre' ? Number(r.total_ventas) : '' });
    }
    ws.getColumn(7).numFmt = '"Q"#,##0.00';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Reporte-Caja-Aperturas-Cierres.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Alertas de inventario ----------
app.get('/api/alertas', auth, async (req, res) => {
  const [bajo] = await req.ep.query('SELECT nombre, stock FROM productos WHERE stock > 0 AND stock <= 10 ORDER BY stock ASC');
  const [sin] = await req.ep.query('SELECT nombre FROM productos WHERE stock <= 0');
  const [vence] = await req.ep.query(`SELECT nombre, fecha_vencimiento FROM productos
    WHERE fecha_vencimiento IS NOT NULL AND fecha_vencimiento >= CURDATE()
    AND fecha_vencimiento <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)`);
  const [vencidos] = await req.ep.query(`SELECT nombre, fecha_vencimiento FROM productos
    WHERE fecha_vencimiento IS NOT NULL AND fecha_vencimiento < CURDATE()`);
  res.json({ bajo, sin, vence, vencidos });
});

// ---------- Clientes ----------
app.get('/api/clientes/por-nit/:nit', auth, async (req, res) => {
  const [rows] = await req.ep.query('SELECT nit, nombre FROM clientes WHERE nit = ?', [req.params.nit]);
  res.json(rows[0] || null);
});
app.get('/api/clientes', auth, async (req, res) => {
  const [rows] = await req.ep.query(`
    SELECT v.cliente_nit AS nit, MAX(v.cliente_nombre) AS cliente, COUNT(*) AS compras,
           SUM(v.total) AS total_comprado, MAX(v.fecha) AS ultima
    FROM ventas v GROUP BY v.cliente_nit ORDER BY ultima DESC`);
  res.json(rows);
});

app.get('/api/clientes/excel', auth, async (req, res) => {
  const [rows] = await req.ep.query(`
    SELECT v.cliente_nit AS nit, MAX(v.cliente_nombre) AS cliente, COUNT(*) AS compras,
           SUM(v.total) AS total_comprado, MAX(v.fecha) AS ultima
    FROM ventas v
    WHERE v.cliente_nit <> 'CF'
    GROUP BY v.cliente_nit ORDER BY ultima DESC`);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Clientes');
  ws.columns = [
    { header: 'Cliente', key: 'cliente', width: 28 },
    { header: 'NIT', key: 'nit', width: 18 },
    { header: 'No. Compras', key: 'compras', width: 13 },
    { header: 'Total comprado', key: 'total', width: 16 },
    { header: 'Última compra', key: 'ultima', width: 20 }
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } };
  for (const r of rows) {
    ws.addRow({
      cliente: r.cliente,
      nit: r.nit,
      compras: r.compras,
      total: Number(r.total_comprado),
      ultima: new Date(r.ultima).toLocaleString('es-GT')
    });
  }
  ws.getColumn(4).numFmt = '"Q"#,##0.00';

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="Clientes-Minimarket.xlsx"');
  await wb.xlsx.write(res);
  res.end();
});

// ---------- Reportes ----------
function whereRango(rango) {
  if (rango === 'dia') return "DATE(v.fecha) = CURDATE()";
  if (rango === 'semana') return "v.fecha >= DATE_SUB(NOW(), INTERVAL 7 DAY)";
  if (rango === 'mes') return "YEAR(v.fecha) = YEAR(NOW()) AND MONTH(v.fecha) = MONTH(NOW())";
  if (rango === 'trimestre') return "v.fecha >= DATE_SUB(NOW(), INTERVAL 90 DAY)";
  if (rango === 'anual') return "YEAR(v.fecha) = YEAR(NOW())";
  return '1=1';
}
const NOMBRES_RANGO = {
  dia: 'Día', semana: 'Semana', mes: 'Mes', trimestre: 'Trimestre',
  anual: 'Anual', todo: 'Historial completo'
};

app.get('/api/reportes', auth, async (req, res) => {
  const rango = req.query.rango || 'mes';
  const w = whereRango(rango);
  const [[c]] = await req.ep.query(`SELECT COALESCE(SUM(v.total),0) ingresos, COALESCE(SUM(v.ganancia),0) ganancia, COUNT(*) ventas FROM ventas v WHERE ${w}`);
  const margen = Number(c.ingresos) > 0 ? (Number(c.ganancia) / Number(c.ingresos)) * 100 : 0;
  let bucket = 'DATE(v.fecha)';
  if (rango === 'dia') bucket = 'HOUR(v.fecha)';
  else if (rango === 'anual') bucket = 'MONTH(v.fecha)';
  const [porPeriodo] = await req.ep.query(`SELECT ${bucket} bucket, SUM(v.total) ingresos, SUM(v.ganancia) ganancia FROM ventas v WHERE ${w} GROUP BY ${bucket} ORDER BY bucket`);
  const [top] = await req.ep.query(`SELECT vi.nombre, SUM(vi.cantidad*vi.precio) ingresos FROM venta_items vi JOIN ventas v ON v.id=vi.venta_id WHERE ${w} GROUP BY vi.nombre ORDER BY ingresos DESC LIMIT 5`);
  const [mas] = await req.ep.query(`SELECT vi.nombre, SUM(vi.cantidad) cant FROM venta_items vi JOIN ventas v ON v.id=vi.venta_id WHERE ${w} GROUP BY vi.nombre ORDER BY cant DESC LIMIT 5`);
  const [menos] = await req.ep.query(`
    SELECT p.nombre, COALESCE(SUM(vi.cantidad), 0) cant
    FROM productos p
    LEFT JOIN venta_items vi ON vi.producto_id = p.id
    LEFT JOIN ventas v ON v.id = vi.venta_id AND ${w}
    GROUP BY p.id, p.nombre
    ORDER BY cant ASC LIMIT 5`);
  res.json({ cards: { ...c, margen }, porPeriodo, top, mas, menos });
});

app.get('/api/reportes/excel', auth, async (req, res) => {
  const w = whereRango(req.query.rango);
  const [rows] = await req.ep.query(`
    SELECT v.id, v.factura_no, v.cliente_nit, v.cliente_nombre, v.metodo_pago, v.total, v.ganancia,
           v.usuario_nombre, v.sucursal_nombre, v.vendedor_nombre, v.fecha, vi.nombre AS producto, vi.cantidad, p.sku AS sku
    FROM ventas v
    JOIN venta_items vi ON vi.venta_id = v.id
    LEFT JOIN productos p ON p.id = vi.producto_id
    WHERE ${w} ORDER BY v.fecha ASC`);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Minimarket');
  ws.columns = [
    { header: 'ID', key: 'id', width: 8 },
    { header: 'SKU', key: 'sku', width: 16 },
    { header: 'Producto', key: 'producto', width: 26 },
    { header: 'Cantidad', key: 'cantidad', width: 11 },
    { header: 'Método de pago', key: 'metodo', width: 16 },
    { header: 'Cliente', key: 'cliente', width: 22 },
    { header: 'Sucursal', key: 'sucursal', width: 24 },
    { header: 'Vendedor', key: 'vendedor', width: 20 },
    { header: 'No. Factura', key: 'factura', width: 13 },
    { header: 'Fecha y Hora', key: 'fecha', width: 20 },
    { header: 'Total', key: 'total', width: 12 }
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } };
  ws.getRow(1).alignment = { vertical: 'middle' };

  const ventasVistas = new Map();
  let totalGanancias = 0;
  for (const r of rows) {
    if (!ventasVistas.has(r.id)) {
      ventasVistas.set(r.id, r);
      totalGanancias += Number(r.ganancia);
    }
    ws.addRow({
      id: r.id,
      sku: r.sku || '',
      producto: r.producto,
      cantidad: r.cantidad,
      metodo: r.metodo_pago,
      cliente: r.cliente_nit === 'CF' ? 'CF' : r.cliente_nombre,
      sucursal: r.sucursal_nombre || r.usuario_nombre || '—',
      vendedor: r.vendedor_nombre || '—',
      factura: r.factura_no,
      fecha: new Date(r.fecha).toLocaleString('es-GT'),
      total: Number(r.total)
    });
  }
  ws.getColumn(11).numFmt = '"Q"#,##0.00';

  // Encabezado profesional de la empresa
  const [cfg] = await req.ep.query('SELECT * FROM config WHERE id=1');
  const emp = cfg[0] || {};
  ws.spliceRows(1, 0,
    [emp.nombre_empresa || 'iProdexa'],
    [`NIT: ${emp.nit_empresa || 'No configurado'}`],
    [`Reporte de ventas · ${NOMBRES_RANGO[req.query.rango] || 'Historial completo'} · Generado: ${new Date().toLocaleString('es-GT')}`],
    []
  );
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').font = { size: 11 };

  const filaTotal = ws.addRow({ factura: 'TOTAL DE GANANCIAS', total: totalGanancias });
  filaTotal.font = { bold: true };
  ws.mergeCells(`I${filaTotal.number}:J${filaTotal.number}`);

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Reporte-Minimarket-${(NOMBRES_RANGO[req.query.rango] || 'Historial').replace(/ /g, '-')}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

// ---------- Usuarios (solo administrador) ----------
// Regla: cada usuario pertenece a una sucursal o a un bazar; solo UNO puede quedar sin seleccionar
async function validarLocUsuario(ep, estId, bazId, excluidoId) {
  if (estId || bazId) return null;
  const sql = excluidoId
    ? 'SELECT COUNT(*) n FROM usuarios WHERE establecimiento_id IS NULL AND bazar_id IS NULL AND id <> ?'
    : 'SELECT COUNT(*) n FROM usuarios WHERE establecimiento_id IS NULL AND bazar_id IS NULL';
  const [r] = await ep.query(sql, excluidoId ? [excluidoId] : []);
  if (r[0].n > 0) return 'Solo un usuario puede quedar sin sucursal o bazar seleccionado';
  return null;
}

app.get('/api/usuarios', soloAdmin, async (req, res) => {
  const [rows] = await req.ep.query('SELECT id, username, nombre, email, rol, establecimiento_id, bazar_id, creado FROM usuarios ORDER BY id');
  res.json(rows);
});

app.post('/api/usuarios', soloAdmin, async (req, res) => {
  const { username, nombre, email, pin, rol } = req.body || {};
  const estId = Number((req.body || {}).establecimiento_id) || null;
  const bazId = Number((req.body || {}).bazar_id) || null;
  if (!username || !pin || !/^\d{4,8}$/.test(pin))
    return res.status(400).json({ error: 'Usuario y PIN numérico (4 a 8 dígitos) requeridos' });
  const errLoc = await validarLocUsuario(req.ep, estId, bazId);
  if (errLoc) return res.status(400).json({ error: errLoc });
  const rolFinal = rol === 'admin' ? 'admin' : 'cajero';
  try {
    const [r] = await req.ep.query(
      'INSERT INTO usuarios (username, nombre, email, pin_hash, rol, establecimiento_id, bazar_id) VALUES (?,?,?,?,?,?,?)',
      [String(username).trim(), nombre || username, email || '', bcrypt.hashSync(pin, 10), rolFinal, estId, bazId]
    );
    res.json({ id: r.insertId });
  } catch (e) {
    res.status(400).json({ error: 'Ese usuario ya existe' });
  }
});

app.put('/api/usuarios/:id', soloAdmin, async (req, res) => {
  const { rol, pin, nombre, email, username } = req.body || {};
  try {
    if (rol) {
      if (req.session.user.id === Number(req.params.id) && rol !== 'admin')
        return res.status(400).json({ error: 'No puedes quitarte el rol de administrador a ti mismo' });
      await req.ep.query('UPDATE usuarios SET rol=? WHERE id=?', [rol === 'admin' ? 'admin' : 'cajero', req.params.id]);
    }
    if (pin) {
      if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: 'PIN inválido' });
      await req.ep.query('UPDATE usuarios SET pin_hash=? WHERE id=?', [bcrypt.hashSync(pin, 10), req.params.id]);
    }
    if (nombre !== undefined && username !== undefined) {
      if (!nombre.trim()) return res.status(400).json({ error: 'El nombre no puede estar vacío' });
      await req.ep.query('UPDATE usuarios SET nombre=?, username=? WHERE id=?', [nombre.trim(), username.trim(), req.params.id]);
    }
    if (email !== undefined) await req.ep.query('UPDATE usuarios SET email=? WHERE id=?', [email, req.params.id]);
    if ((req.body || {}).establecimiento_id !== undefined || (req.body || {}).bazar_id !== undefined) {
      const estId = Number((req.body || {}).establecimiento_id) || null;
      const bazId = Number((req.body || {}).bazar_id) || null;
      const errLoc = await validarLocUsuario(req.ep, estId, bazId, Number(req.params.id));
      if (errLoc) return res.status(400).json({ error: errLoc });
      await req.ep.query('UPDATE usuarios SET establecimiento_id=?, bodega_id=COALESCE(?, bodega_id), bazar_id=? WHERE id=?',
        [estId, estId, bazId, req.params.id]);
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: 'Ese usuario ya existe' });
  }
});

app.delete('/api/usuarios/:id', soloAdmin, async (req, res) => {
  if (req.session.user.id === Number(req.params.id))
    return res.status(400).json({ error: 'No puedes eliminar tu propia cuenta aquí (usa Configuración)' });
  await req.ep.query('DELETE FROM usuarios WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});

// ---------- Vendedores (solo admin los administra) ----------
app.get('/api/vendedores', auth, async (req, res) => {
  const [rows] = await req.ep.query('SELECT id, nombre, tipo_comision, comision, activo FROM vendedores ORDER BY activo DESC, nombre');
  res.json(rows);
});

app.post('/api/vendedores', soloAdmin, async (req, res) => {
  const b = req.body || {};
  const nombre = String(b.nombre || '').trim();
  if (!nombre) return res.status(400).json({ error: 'El nombre del vendedor es obligatorio' });
  const tipo = b.tipo_comision === 'quetzales' ? 'quetzales' : 'porcentaje';
  const comision = Number(b.comision) || 0;
  if (comision < 0) return res.status(400).json({ error: 'La comisión no puede ser negativa' });
  if (tipo === 'porcentaje' && comision > 100) return res.status(400).json({ error: 'El porcentaje de comisión no puede ser mayor a 100' });
  const activo = b.activo === false ? 0 : 1;
  const [r] = await req.ep.query('INSERT INTO vendedores (nombre, tipo_comision, comision, activo) VALUES (?,?,?,?)', [nombre, tipo, comision, activo]);
  res.json({ id: r.insertId });
});

app.put('/api/vendedores/:id', soloAdmin, async (req, res) => {
  const b = req.body || {};
  const nombre = String(b.nombre || '').trim();
  if (!nombre) return res.status(400).json({ error: 'El nombre del vendedor es obligatorio' });
  const tipo = b.tipo_comision === 'quetzales' ? 'quetzales' : 'porcentaje';
  const comision = Number(b.comision) || 0;
  if (comision < 0) return res.status(400).json({ error: 'La comisión no puede ser negativa' });
  if (tipo === 'porcentaje' && comision > 100) return res.status(400).json({ error: 'El porcentaje de comisión no puede ser mayor a 100' });
  const activo = b.activo === false ? 0 : 1;
  const [r] = await req.ep.query('UPDATE vendedores SET nombre=?, tipo_comision=?, comision=?, activo=? WHERE id=?', [nombre, tipo, comision, activo, req.params.id]);
  if (r.affectedRows === 0) return res.status(404).json({ error: 'Ese vendedor no existe' });
  res.json({ ok: true });
});

app.delete('/api/vendedores/:id', soloAdmin, async (req, res) => {
  await req.ep.query('DELETE FROM vendedores WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});

// ---------- Configuración ----------
app.get('/api/config', auth, async (req, res) => {
  const [rows] = await req.ep.query('SELECT * FROM config WHERE id=1');
  res.json(rows[0] || {});
});

app.put('/api/config', soloAdmin, async (req, res) => {
  const { nombre_empresa, nit_empresa, serie_factura, proxima_factura, logo, email_notificaciones } = req.body || {};
  const mail = String(email_notificaciones === undefined ? (req.body && req.body.email_notificaciones) || '' : email_notificaciones).trim();
  if (mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return res.status(400).json({ error: 'El correo para notificaciones no es válido' });
  if (logo !== undefined) {
    await req.ep.query(
      'UPDATE config SET nombre_empresa=?, nit_empresa=?, serie_factura=?, proxima_factura=?, logo=?, email_notificaciones=? WHERE id=1',
      [nombre_empresa || 'iProdexa', nit_empresa || '', serie_factura || 'A', proxima_factura || 1, logo, mail]);
  } else {
    await req.ep.query(
      'UPDATE config SET nombre_empresa=?, nit_empresa=?, serie_factura=?, proxima_factura=?, email_notificaciones=? WHERE id=1',
      [nombre_empresa || 'iProdexa', nit_empresa || '', serie_factura || 'A', proxima_factura || 1, mail]);
  }
  res.json({ ok: true });
});

app.post('/api/cuenta/eliminar', auth, async (req, res) => {
  await req.ep.query('DELETE FROM usuarios WHERE id=?', [req.session.user.id]);
  req.session.destroy(() => res.json({ ok: true }));
});
// ---------- Traslados de inventario (visibles para cajeros y admin) ----------
app.get('/api/traslados', auth, async (req, res) => {
  try {
    const [rows] = await req.ep.query('SELECT * FROM traslados ORDER BY id DESC LIMIT 200');
    const [items] = await req.ep.query('SELECT * FROM traslado_items');
    const porId = {};
    for (const t of rows) porId[t.id] = [];
    for (const i of items) if (porId[i.traslado_id]) porId[i.traslado_id].push(i);
    res.json(rows.map(t => ({ ...t, items: porId[t.id] })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ver los productos registrados en la bodega de otra sucursal
app.get('/api/traslados/stock/:id', auth, async (req, res) => {
  try {
    const [rows] = await req.ep.query(`SELECT p.id, p.nombre, p.sku, COALESCE(bs.cantidad, 0) AS stock
      FROM productos p LEFT JOIN bodega_stock bs ON bs.producto_id = p.id AND bs.establecimiento_id = ?
      ORDER BY p.nombre`, [req.params.id]);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/traslados', auth, async (req, res) => {
  try {
    const { bodega_salida, bodega_ingreso, items } = req.body || {};
    // La bodega de salida es SIEMPRE la sucursal del usuario que inició sesión
    const sal = req.session.user.establecimiento_id ? Number(req.session.user.establecimiento_id) : Number(bodega_salida);
    const ing = Number(bodega_ingreso);
    if (!sal) return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada para dar salida al inventario' });
    if (!ing) return res.status(400).json({ error: 'Selecciona la bodega de ingreso' });
    if (sal === ing) return res.status(400).json({ error: 'La bodega de salida y la de ingreso no pueden ser la misma' });
    // Ambas bodegas deben pertenecer a la empresa actual
    const [ests] = await pool.query('SELECT id FROM establecimientos WHERE empresa_id = ? AND id IN (?)', [req.emp.id, [sal, ing]]);
    if (ests.length < 2) return res.status(400).json({ error: 'Las bodegas seleccionadas no pertenecen a tu empresa' });
    if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Agrega al menos un producto al traslado' });

    const conn = await req.ep.getConnection();
    await conn.beginTransaction();
    let idTraslado;
    try {
      // Validar stock de la bodega de salida
      for (const it of items) {
        const cant = Number(it.cantidad) || 0;
        if (cant <= 0) throw new Error('Las cantidades deben ser mayores a cero');
        const [p] = await conn.query('SELECT * FROM productos WHERE id = ? FOR UPDATE', [it.id]);
        if (!p[0]) throw new Error('Producto no encontrado en el inventario');
        if (p[0].stock < cant) throw new Error('Stock insuficiente de ' + p[0].nombre + ' (disponible: ' + p[0].stock + ')');
      }
      // El traslado se crea PENDIENTE: solo se mueve el inventario cuando el admin lo aprueba
      const [r] = await conn.query(
        "INSERT INTO traslados (bodega_salida_id, bodega_ingreso_id, usuario_nombre, estado) VALUES (?,?,?,'pendiente')",
        [sal, ing, req.session.user.nombre || req.session.user.username]);
      idTraslado = r.insertId;
      for (const it of items) {
        const cant = Number(it.cantidad) || 0;
        const [p] = await conn.query('SELECT * FROM productos WHERE id = ?', [it.id]);
        await conn.query('INSERT INTO traslado_items (traslado_id, producto_id, nombre, cantidad) VALUES (?,?,?,?)',
          [idTraslado, it.id, p[0].nombre, cant]);
      }
      await conn.commit();
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

    // Notificar por correo al administrador de la empresa (si configuró su correo en Configuración)
    const [cfgRows] = await req.ep.query('SELECT email_notificaciones, nombre_empresa FROM config WHERE id=1');
    const destino = cfgRows[0] && cfgRows[0].email_notificaciones;
    const nombreBodega = async id => {
      const [n] = await pool.query('SELECT codigo, nombre_comercial FROM establecimientos WHERE id = ?', [id]);
      return n.length ? `${n[0].codigo} — ${n[0].nombre_comercial}` : 'Bodega';
    };
    const [pIng, pSal] = [await nombreBodega(ing), await nombreBodega(sal)];
    const [its] = await req.ep.query('SELECT nombre, cantidad FROM traslado_items WHERE traslado_id = ?', [idTraslado]);
    const listaItems = its.map(i => `<li>${i.cantidad} × ${i.nombre}</li>`).join('');
    enviarCorreoPara(destino,
      `🔔 iProdexa: traslado #${String(idTraslado).padStart(4, '0')} esperando tu confirmación`,
      `<h2>Traslado pendiente de confirmación</h2>
       <p><b>Empresa:</b> ${cfgRows[0] ? cfgRows[0].nombre_empresa : ''}</p>
       <p><b>Traslado No.:</b> ${String(idTraslado).padStart(4, '0')}</p>
       <p><b>Salida:</b> ${pSal}<br><b>Ingreso:</b> ${pIng}</p>
       <p><b>Solicitado por:</b> ${req.session.user.nombre || req.session.user.username}</p>
       <p><b>Fecha:</b> ${new Date().toLocaleString('es-GT')}</p>
       <p><b>Productos:</b></p><ul>${listaItems}</ul>
       <p>Entra a iProdexa y ve al apartado <b>Traslados</b> para aceptar o rechazar este traslado.</p>`);

    res.json({ ok: true, id: idTraslado, pendiente: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// El admin acepta o rechaza un traslado pendiente (solo al aceptar se mueve el inventario)
app.post('/api/traslados/:id/decision', soloAdmin, async (req, res) => {
  try {
    const decision = (req.body || {}).decision === 'aprobado' ? 'aprobado' : 'rechazado';
    const [t] = await req.ep.query('SELECT * FROM traslados WHERE id = ? AND estado = ?', [req.params.id, 'pendiente']);
    if (!t.length) return res.status(404).json({ error: 'Ese traslado ya fue revisado o no existe' });
    const tr = t[0];
    if (decision === 'aprobado') {
      // Mover el inventario de verdad: baja en la salida, sube en el ingreso
      const [items] = await req.ep.query('SELECT producto_id, nombre, cantidad FROM traslado_items WHERE traslado_id = ?', [tr.id]);
      const conn = await req.ep.getConnection();
      await conn.beginTransaction();
      try {
        for (const it of items) {
          const id = it.producto_id, cant = it.cantidad;
          await conn.query('INSERT INTO bodega_stock (establecimiento_id, producto_id, cantidad) VALUES (?,?,0) ON DUPLICATE KEY UPDATE cantidad = cantidad', [tr.bodega_salida_id, id]);
          await conn.query('UPDATE bodega_stock SET cantidad = GREATEST(cantidad - ?, 0) WHERE establecimiento_id = ? AND producto_id = ?', [cant, tr.bodega_salida_id, id]);
          await conn.query('INSERT INTO bodega_stock (establecimiento_id, producto_id, cantidad) VALUES (?,?,0) ON DUPLICATE KEY UPDATE cantidad = cantidad', [tr.bodega_ingreso_id, id]);
          await conn.query('UPDATE bodega_stock SET cantidad = cantidad + ? WHERE establecimiento_id = ? AND producto_id = ?', [cant, tr.bodega_ingreso_id, id]);
          await conn.query('UPDATE productos SET stock = GREATEST(stock - ?, 0) WHERE id = ?', [cant, id]);
        }
        await conn.query("UPDATE traslados SET estado='aprobado' WHERE id = ?", [tr.id]);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    } else {
      await req.ep.query("UPDATE traslados SET estado='rechazado' WHERE id = ?", [tr.id]);
    }
    res.json({ ok: true, estado: decision });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Promociones (inventario) ----------
app.get('/api/promociones', auth, async (req, res) => {
  try {
    const [rows] = await req.ep.query('SELECT * FROM promociones ORDER BY id DESC');
    const [items] = await req.ep.query('SELECT * FROM promocion_items');
    const porId = {};
    for (const p of rows) porId[p.id] = [];
    for (const i of items) if (porId[i.promocion_id]) porId[i.promocion_id].push(i);
    res.json(rows.map(p => ({ ...p, items: porId[p.id] })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/promociones', soloAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const nombre = String(b.nombre || '').trim();
    const fi = String(b.fecha_inicio || '').trim();
    const ff = String(b.fecha_fin || '').trim();
    const sucursal = b.establecimiento_id ? Number(b.establecimiento_id) : null;
    const aplicaMin = !!b.compra_minima_aplica;
    const minima = aplicaMin ? (Number(b.compra_minima) || 0) : 0;
    const prodIds = (Array.isArray(b.producto_ids) ? b.producto_ids : []).map(Number).filter(Boolean);
    // Tipo de promoción: porcentaje (%) · quetzales (Q fijo) · combo (2x1, 3x1, ...)
    const tipoPromo = ['porcentaje', 'quetzales', 'combo', 'personalizada'].includes(b.tipo_promo) ? b.tipo_promo : 'porcentaje';
    const valorPromo = Number(b.valor_promo) || 0;
    const comboN = Math.max(2, Math.min(10, Number(b.combo_n) || 2));
    if (!nombre) return res.status(400).json({ error: 'La promoción necesita un nombre' });
    if (!fi || !ff) return res.status(400).json({ error: 'Indica la fecha de inicio y la fecha de fin' });
    if (ff < fi) return res.status(400).json({ error: 'La fecha de fin no puede ser anterior a la de inicio' });
    if (!prodIds.length) return res.status(400).json({ error: 'Selecciona al menos un artículo para la promoción' });
    if (aplicaMin && minima <= 0) return res.status(400).json({ error: 'Indica el monto de la compra mínima' });
    if (tipoPromo === 'porcentaje' && (valorPromo <= 0 || valorPromo > 100)) return res.status(400).json({ error: 'El porcentaje de descuento debe estar entre 1 y 100' });
    if (tipoPromo === 'quetzales' && valorPromo <= 0) return res.status(400).json({ error: 'Indica cuántos quetzales de descuento aplica la promoción' });
    if (tipoPromo === 'personalizada' && valorPromo <= 0) return res.status(400).json({ error: 'Indica el monto (Q) por el que se cobrará la promoción' });
    if (sucursal) {
      const [ok] = await pool.query('SELECT id FROM establecimientos WHERE empresa_id = ? AND id = ?', [req.emp.id, sucursal]);
      if (!ok.length) return res.status(400).json({ error: 'La sucursal seleccionada no pertenece a tu empresa' });
    }
    const conn = await req.ep.getConnection();
    await conn.beginTransaction();
    let idPromo;
    try {
      const [r] = await conn.query('INSERT INTO promociones (nombre, fecha_inicio, fecha_fin, establecimiento_id, compra_minima, tipo_promo, valor_promo, combo_n) VALUES (?,?,?,?,?,?,?,?)',
        [nombre, fi, ff, sucursal, minima, tipoPromo, valorPromo, comboN]);
      idPromo = r.insertId;
      for (const pid of prodIds) {
        const [p] = await conn.query('SELECT nombre FROM productos WHERE id = ?', [pid]);
        if (!p[0]) throw new Error('Un artículo seleccionado ya no existe en el inventario');
        await conn.query('INSERT INTO promocion_items (promocion_id, producto_id, nombre) VALUES (?,?,?)', [idPromo, pid, p[0].nombre]);
      }
      await conn.commit();
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    res.json({ ok: true, id: idPromo });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.delete('/api/promociones/:id', soloAdmin, async (req, res) => {
  await req.ep.query('DELETE FROM promocion_items WHERE promocion_id = ?', [req.params.id]);
  await req.ep.query('DELETE FROM promociones WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

// ---------- Sucursales / Establecimientos legales (Guatemala, SAT) ----------
app.post('/api/sucursales', soloAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const s = v => String(v == null ? '' : v).trim();
    const codigo = s(b.codigo);
    const nombre = s(b.nombre_comercial);
    const direccion = s(b.direccion_fiscal);
    const postal = s(b.codigo_postal);
    const departamento = s(b.departamento);
    const municipio = s(b.municipio);
    // Validaciones legales de formato (la SAT no ofrece API pública para consultar códigos en línea)
    if (!/^[0-9]{1,4}$/.test(codigo))
      return res.status(400).json({ error: 'El código de establecimiento SAT es numérico (1 a 4 dígitos, ej: 1, 2, 10)' });
    if (!nombre) return res.status(400).json({ error: 'El nombre comercial de la sucursal es obligatorio' });
    if (!direccion) return res.status(400).json({ error: 'La dirección fiscal es obligatoria' });
    if (!/^[0-9]{5}$/.test(postal))
      return res.status(400).json({ error: 'El código postal de Guatemala son 5 dígitos (ej: 09001)' });
    if (!departamento) return res.status(400).json({ error: 'El departamento es obligatorio' });
    if (!municipio) return res.status(400).json({ error: 'El municipio es obligatorio' });
    // El código SAT de establecimiento es único dentro de la empresa
    const [dup] = await pool.query('SELECT id FROM establecimientos WHERE empresa_id = ? AND codigo = ?', [req.emp.id, codigo]);
    if (dup.length) return res.status(400).json({ error: 'Ya existe una sucursal con ese código de establecimiento SAT' });
    const [r] = await pool.query(
      'INSERT INTO establecimientos (empresa_id, codigo, nombre_comercial, direccion_fiscal, codigo_postal, departamento, municipio) VALUES (?,?,?,?,?,?,?)',
      [req.emp.id, codigo, nombre, direccion, postal, departamento, municipio]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Editar una sucursal de la empresa
app.put('/api/sucursales/:id', soloAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const s = v => String(v == null ? '' : v).trim();
    const codigo = s(b.codigo), nombre = s(b.nombre_comercial), direccion = s(b.direccion_fiscal);
    const postal = s(b.codigo_postal), departamento = s(b.departamento), municipio = s(b.municipio);
    if (!/^[0-9]{1,4}$/.test(codigo)) return res.status(400).json({ error: 'El código de establecimiento SAT es numérico (1 a 4 dígitos)' });
    if (!nombre) return res.status(400).json({ error: 'El nombre comercial es obligatorio' });
    if (!direccion) return res.status(400).json({ error: 'La dirección fiscal es obligatoria' });
    if (!/^[0-9]{5}$/.test(postal)) return res.status(400).json({ error: 'El código postal de Guatemala son 5 dígitos' });
    if (!departamento) return res.status(400).json({ error: 'El departamento es obligatorio' });
    if (!municipio) return res.status(400).json({ error: 'El municipio es obligatorio' });
    const [dup] = await pool.query('SELECT id FROM establecimientos WHERE empresa_id = ? AND codigo = ? AND id <> ?', [req.emp.id, codigo, req.params.id]);
    if (dup.length) return res.status(400).json({ error: 'Ya existe otra sucursal con ese código de establecimiento SAT' });
    const [r] = await pool.query(
      'UPDATE establecimientos SET codigo=?, nombre_comercial=?, direccion_fiscal=?, codigo_postal=?, departamento=?, municipio=? WHERE id = ? AND empresa_id = ?',
      [codigo, nombre, direccion, postal, departamento, municipio, req.params.id, req.emp.id]);
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Esa sucursal no existe o no pertenece a tu empresa' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Eliminar una sucursal de la empresa
app.delete('/api/sucursales/:id', soloAdmin, async (req, res) => {
  try {
    const [r] = await pool.query('DELETE FROM establecimientos WHERE id = ? AND empresa_id = ?', [req.params.id, req.emp.id]);
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Esa sucursal no existe o no pertenece a tu empresa' });
    // Al eliminar la sucursal se eliminan también los usuarios que estaban ligados a ella
    const [us] = await req.ep.query('DELETE FROM usuarios WHERE establecimiento_id = ?', [req.params.id]);
    if (us.affectedRows) console.log(`🗑️ Sucursal eliminada: se borraron ${us.affectedRows} usuario(s) ligados a ella`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Bazares (puestos en bazares) ----------
// Auto-elimina los bazares cuya fecha de final ya venció, dejando registro en bazares_historial
async function limpiarBazaresExpirados(empresaId, ep) {
  const [vencidos] = await pool.query(
    'SELECT id, nombre, lugar, fecha_inicio, fecha_fin FROM bazares WHERE empresa_id = ? AND fecha_fin IS NOT NULL AND fecha_fin < CURDATE()',
    [empresaId]);
  for (const z of vencidos) {
    await pool.query(
      'INSERT INTO bazares_historial (empresa_id, nombre, lugar, fecha_inicio, fecha_fin, motivo) VALUES (?,?,?,?,?,?)',
      [empresaId, z.nombre, z.lugar, z.fecha_inicio, z.fecha_fin, 'Expirado automáticamente']);
    await pool.query('DELETE FROM bazares WHERE id = ? AND empresa_id = ?', [z.id, empresaId]);
    // Al acabarse el bazar se elimina automáticamente su usuario (el bazar deja de existir)
    if (ep) {
      const [us] = await ep.query('DELETE FROM usuarios WHERE bazar_id = ?', [z.id]);
      if (us.affectedRows) console.log(`🗑️ Bazar "${z.nombre}" expiró: se eliminó su usuario`);
    }
    console.log(`⏳ Bazar "${z.nombre}" expiró (fin ${z.fecha_fin}) y pasó al historial`);
  }
}

app.post('/api/bazares', soloAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const s = v => String(v == null ? '' : v).trim();
    const nombre = s(b.nombre), lugar = s(b.lugar);
    const fi = s(b.fecha_inicio), ff = s(b.fecha_fin);
    if (!nombre) return res.status(400).json({ error: 'El nombre del bazar es obligatorio' });
    if (!lugar) return res.status(400).json({ error: 'El lugar del bazar es obligatorio' });
    if (!fi) return res.status(400).json({ error: 'La fecha de inicio es obligatoria' });
    if (!ff) return res.status(400).json({ error: 'La fecha de final es obligatoria' });
    if (ff < fi) return res.status(400).json({ error: 'La fecha de final no puede ser anterior a la de inicio' });
    const [r] = await pool.query('INSERT INTO bazares (empresa_id, nombre, lugar, fecha_inicio, fecha_fin) VALUES (?,?,?,?,?)',
      [req.emp.id, nombre, lugar, fi, ff]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/bazares/:id', soloAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const s = v => String(v == null ? '' : v).trim();
    const nombre = s(b.nombre), lugar = s(b.lugar);
    const fi = s(b.fecha_inicio), ff = s(b.fecha_fin);
    if (!nombre) return res.status(400).json({ error: 'El nombre del bazar es obligatorio' });
    if (!lugar) return res.status(400).json({ error: 'El lugar del bazar es obligatorio' });
    if (!fi) return res.status(400).json({ error: 'La fecha de inicio es obligatoria' });
    if (!ff) return res.status(400).json({ error: 'La fecha de final es obligatoria' });
    if (ff < fi) return res.status(400).json({ error: 'La fecha de final no puede ser anterior a la de inicio' });
    const [r] = await pool.query('UPDATE bazares SET nombre=?, lugar=?, fecha_inicio=?, fecha_fin=? WHERE id = ? AND empresa_id = ?',
      [nombre, lugar, fi, ff, req.params.id, req.emp.id]);
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Ese bazar no existe o no pertenece a tu empresa' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/bazares/:id', soloAdmin, async (req, res) => {
  try {
    const [z] = await pool.query('SELECT nombre, lugar, fecha_inicio, fecha_fin FROM bazares WHERE id = ? AND empresa_id = ?', [req.params.id, req.emp.id]);
    if (!z.length) return res.status(404).json({ error: 'Ese bazar no existe o no pertenece a tu empresa' });
    await pool.query('INSERT INTO bazares_historial (empresa_id, nombre, lugar, fecha_inicio, fecha_fin, motivo) VALUES (?,?,?,?,?,?)',
      [req.emp.id, z[0].nombre, z[0].lugar, z[0].fecha_inicio, z[0].fecha_fin, 'Eliminado manualmente']);
    await pool.query('DELETE FROM bazares WHERE id = ? AND empresa_id = ?', [req.params.id, req.emp.id]);
    // Al eliminar el bazar se elimina también su usuario (el bazar deja de existir)
    const [us] = await req.ep.query('DELETE FROM usuarios WHERE bazar_id = ?', [req.params.id]);
    if (us.affectedRows) console.log(`🗑️ Bazar eliminado: se borró su usuario (${us.affectedRows})`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Descarga Excel de todos los bazares registrados (activos + historial) con las mismas columnas de la app
app.get('/api/bazares/excel', soloAdmin, async (req, res) => {
  try {
    await limpiarBazaresExpirados(req.emp.id, req.ep);
    const [activos] = await pool.query('SELECT nombre, lugar, fecha_inicio, fecha_fin, "Activo" AS estado FROM bazares WHERE empresa_id = ? ORDER BY fecha_inicio', [req.emp.id]);
    const [hist] = await pool.query('SELECT nombre, lugar, fecha_inicio, fecha_fin, motivo AS estado FROM bazares_historial WHERE empresa_id = ? ORDER BY fecha_eliminacion DESC', [req.emp.id]);
    const filas = activos.concat(hist);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Bazares');
    ws.columns = [
      { header: 'Nombre del Bazar', key: 'nombre', width: 32 },
      { header: 'Lugar', key: 'lugar', width: 32 },
      { header: 'Fecha de inicio', key: 'fecha_inicio', width: 16 },
      { header: 'Fecha de final', key: 'fecha_fin', width: 16 },
      { header: 'Estado', key: 'estado', width: 26 }
    ];
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } };
    for (const f of filas) {
      const row = ws.addRow([f.nombre, f.lugar,
        f.fecha_inicio ? new Date(f.fecha_inicio).toISOString().slice(0, 10) : '',
        f.fecha_fin ? new Date(f.fecha_fin).toISOString().slice(0, 10) : '',
        f.estado]);
      if (f.estado !== 'Activo') row.font = { color: { argb: 'FF9CA3AF' }, italic: true };
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Bazares-${req.emp.cue || 'empresa'}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Registro de empresas (página externa /registro.html) ----------
const GIROS = {
  comercial: ['Comestibles / Minimarket', 'Ropa y Calzado', 'Ferretería', 'Farmacia', 'Electrónicos', 'Papelería', 'Muebles y Hogar', 'Abarrotería / Distribuidora', 'Otros productos'],
  servicios: ['Restaurante / Comida', 'Barbería y Salón de Belleza', 'Taller Mecánico', 'Lavandería', 'Reparación de Electrónicos', 'Servicios Profesionales', 'Transporte', 'Otros servicios']
};

app.post('/api/registro', async (req, res) => {
  try {
    const b = req.body || {};

    // Datos de la empresa
    const razon = String(b.razon_social || '').trim();
    const comercial = String(b.nombre_comercial || '').trim();
    const regimen = String(b.regimen_iva || '').trim();
    const contacto = String(b.contacto || '').trim();
    const tipoEmpresa = String(b.tipo_empresa || '').trim();
    const giro = String(b.giro || '').trim();
    if (razon.length < 3) return res.status(400).json({ error: 'La razón social es obligatoria (mínimo 3 caracteres)' });
    if (comercial.length < 3) return res.status(400).json({ error: 'El nombre comercial es obligatorio (mínimo 3 caracteres)' });
    if (!regimen) return res.status(400).json({ error: 'Selecciona el régimen de afiliación al IVA' });
    if (!contacto) return res.status(400).json({ error: 'Los datos de contacto son obligatorios' });
    if (tipoEmpresa !== 'comercial' && tipoEmpresa !== 'servicios')
      return res.status(400).json({ error: 'Selecciona si tu empresa es comercial (vende productos) o de servicios' });
    if (!GIROS[tipoEmpresa].includes(giro))
      return res.status(400).json({ error: 'Selecciona el tipo de productos o servicios que vende tu empresa' });

    // Frases contables: mínimo 1 y todos los campos obligatorios
    const frases = (Array.isArray(b.frases) ? b.frases : []).map(f => ({
      nombre: String((f && f.nombre) || '').trim(),
      tipo: String((f && f.tipo) || '').trim(),
      escenario: String((f && f.escenario) || '').trim(),
      fecha: String((f && f.fecha_resolucion) || '').trim(),
      resolucion: String((f && f.resolucion) || '').trim()
    })).filter(f => f.nombre || f.tipo || f.escenario || f.fecha || f.resolucion);
    if (!frases.length) return res.status(400).json({ error: 'Agrega al menos una frase contable' });
    for (const f of frases) {
      if (!f.nombre) return res.status(400).json({ error: 'Cada frase contable debe tener un nombre' });
      if (!f.tipo) return res.status(400).json({ error: 'Cada frase contable debe tener un tipo' });
      if (!f.escenario) return res.status(400).json({ error: 'Cada frase contable debe tener un escenario' });
      if (!f.fecha) return res.status(400).json({ error: 'Cada frase contable debe tener su fecha de resolución' });
      if (!f.resolucion) return res.status(400).json({ error: 'Cada frase contable debe tener su resolución' });
    }

    // Establecimientos comerciales: todos los campos obligatorios
    // (puede venir vacío SOLO si la empresa registró al menos un puesto de bazar)
    const estab = (Array.isArray(b.establecimientos) ? b.establecimientos : []).map(e => ({
      codigo: String((e && e.codigo) || '').trim(),
      nombre: String((e && e.nombre_comercial) || '').trim(),
      direccion: String((e && e.direccion_fiscal) || '').trim(),
      postal: String((e && e.codigo_postal) || '').trim(),
      departamento: String((e && e.departamento) || '').trim(),
      municipio: String((e && e.municipio) || '').trim()
    })).filter(e => e.codigo || e.nombre || e.direccion || e.postal || e.departamento || e.municipio);
    for (const e of estab) {
      if (!e.codigo) return res.status(400).json({ error: 'Cada establecimiento necesita su código SAT' });
      if (!e.nombre) return res.status(400).json({ error: 'Cada establecimiento necesita su nombre comercial' });
      if (!e.direccion) return res.status(400).json({ error: 'Cada establecimiento necesita su dirección fiscal' });
      if (!e.postal) return res.status(400).json({ error: 'Cada establecimiento necesita su código postal' });
      if (!e.departamento) return res.status(400).json({ error: 'Cada establecimiento necesita su departamento' });
      if (!e.municipio) return res.status(400).json({ error: 'Cada establecimiento necesita su municipio' });
    }

    // Bazares (puestos en bazares): todos los campos obligatorios
    const bazares = (Array.isArray(b.bazares) ? b.bazares : []).map(z => ({
      nombre: String((z && z.nombre) || '').trim(),
      lugar: String((z && z.lugar) || '').trim(),
      fecha_inicio: String((z && z.fecha_inicio) || '').trim(),
      fecha_fin: String((z && z.fecha_fin) || '').trim()
    })).filter(z => z.nombre || z.lugar || z.fecha_inicio || z.fecha_fin);
    for (const z of bazares) {
      if (!z.nombre) return res.status(400).json({ error: 'Cada bazar necesita su nombre' });
      if (!z.lugar) return res.status(400).json({ error: 'Cada bazar necesita su lugar' });
      if (!z.fecha_inicio) return res.status(400).json({ error: 'Cada bazar necesita su fecha de inicio' });
      if (!z.fecha_fin) return res.status(400).json({ error: 'Cada bazar necesita su fecha de final' });
      if (z.fecha_fin < z.fecha_inicio) return res.status(400).json({ error: 'La fecha de final del bazar no puede ser anterior a la de inicio' });
    }
    // Regla: se puede dejar uno de los dos vacío, pero NO los dos
    if (!estab.length && !bazares.length)
      return res.status(400).json({ error: 'Agrega al menos un establecimiento comercial o al menos un puesto de bazar (uno de los dos puede quedar vacío, pero no ambos)' });

    // Usuario maestro (administrador)
    const mu = b.usuario_maestro || {};
    const username = String(mu.username || '').trim();
    const correo = String(mu.correo || '').trim();
    const contra = String(mu.contrasena || '').trim();
    if (username.length < 3) return res.status(400).json({ error: 'El nombre de usuario maestro es obligatorio (mínimo 3 caracteres)' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)) return res.status(400).json({ error: 'El correo del usuario maestro no es válido' });
    if (!/^\d{4,8}$/.test(contra)) return res.status(400).json({ error: 'La contraseña debe tener de 4 a 8 dígitos y servirá como PIN de acceso' });
    // Establecimiento SAT del usuario maestro: obligatorio solo si la empresa registró establecimientos
    let iEst = Number(mu.establecimiento_id) || 0;
    if (estab.length) {
      if (!iEst || iEst < 1 || iEst > estab.length) return res.status(400).json({ error: 'Selecciona el establecimiento SAT del usuario maestro' });
    } else {
      iEst = 0; // la empresa solo se registra con puesto de bazar
    }
    let iBod = Number(mu.bodega_id) || iEst;
    if (estab.length && (iBod < 1 || iBod > estab.length)) return res.status(400).json({ error: 'La bodega seleccionada no es válida' });

    // Generar CUE único
    let cue = generarCUE();
    for (let i = 0; i < 30; i++) {
      const [ex] = await pool.query('SELECT id FROM empresas WHERE cue = ?', [cue]);
      if (!ex.length) break;
      cue = generarCUE();
    }
    const db_name = 'prodexa_' + cue.replace('-', '');

    // Guardar la empresa en la BD maestra
    const conn = await pool.getConnection();
    await conn.beginTransaction();
    try {
      const [rEmp] = await conn.query(
        'INSERT INTO empresas (cue, db_name, razon_social, nombre_comercial, regimen_iva, contacto, tipo_empresa, giro, estado) VALUES (?,?,?,?,?,?,?,?,?)',
        [cue, db_name, razon, comercial, regimen, contacto, tipoEmpresa, giro, 'pendiente_pago']);
      const empresaId = rEmp.insertId;
      for (const f of frases) {
        await conn.query('INSERT INTO frases_contables (empresa_id, nombre, tipo, escenario, fecha_resolucion, resolucion) VALUES (?,?,?,?,?,?)',
          [empresaId, f.nombre, f.tipo, f.escenario, f.fecha || null, f.resolucion]);
      }
      for (const e of estab) {
        const [rE] = await conn.query(
          'INSERT INTO establecimientos (empresa_id, codigo, nombre_comercial, direccion_fiscal, codigo_postal, departamento, municipio) VALUES (?,?,?,?,?,?,?)',
          [empresaId, e.codigo, e.nombre || comercial, e.direccion, e.postal, e.departamento, e.municipio]);
        e.id = rE.insertId;
      }
      for (const z of bazares) {
        await conn.query('INSERT INTO bazares (empresa_id, nombre, lugar, fecha_inicio, fecha_fin) VALUES (?,?,?,?,?)',
          [empresaId, z.nombre, z.lugar, z.fecha_inicio, z.fecha_fin]);
      }
      await conn.query('CREATE DATABASE IF NOT EXISTS `' + db_name + '`');
      await conn.commit();
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

    // Crear las tablas de la empresa y su usuario maestro (rol administrador)
    const ep = mysql.createPool({ host: DB.host, user: DB.user, password: DB.password, database: db_name });
    await initEmpresaDB(ep);
    const [rU] = await ep.query('INSERT INTO usuarios (username, nombre, email, pin_hash, rol, establecimiento_id, bodega_id) VALUES (?,?,?,?,?,?,?)',
      [username, username, correo, bcrypt.hashSync(contra, 10), 'admin',
        iEst ? estab[iEst - 1].id : null, iBod ? estab[iBod - 1].id : null]);
    // El usuario maestro reemplaza al usuario inicial que siembra initEmpresaDB
    await ep.query("DELETE FROM usuarios WHERE username = 'Jair' AND id <> ?", [rU.insertId]);
    await ep.query('INSERT INTO config (id, nombre_empresa) VALUES (1, ?) ON DUPLICATE KEY UPDATE nombre_empresa = VALUES(nombre_empresa)', [comercial]);
    await ep.end();

    res.json({ ok: true, cue, nombre_comercial: comercial });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Inicialización ----------
// Crea todas las tablas propias de la base de datos de UNA empresa
// (usuarios, productos, ventas, compras, clientes, config)
async function initEmpresaDB(p) {
  await p.query(`CREATE TABLE IF NOT EXISTS usuarios (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) NOT NULL UNIQUE,
    nombre VARCHAR(100) NOT NULL DEFAULT '',
    email VARCHAR(120) NOT NULL DEFAULT '',
    pin_hash VARCHAR(100) NOT NULL,
    rol ENUM('admin','cajero') NOT NULL DEFAULT 'cajero',
    establecimiento_id INT NULL,
    bodega_id INT NULL,
    creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS productos (
    id INT AUTO_INCREMENT PRIMARY KEY,
    sku VARCHAR(64) NOT NULL DEFAULT '',
    nombre VARCHAR(120) NOT NULL,
    categoria VARCHAR(60) NOT NULL DEFAULT 'general',
    precio DECIMAL(10,2) NOT NULL DEFAULT 0,
    costo DECIMAL(10,2) NOT NULL DEFAULT 0,
    stock INT NOT NULL DEFAULT 0,
    fecha_vencimiento DATE NULL,
    creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS clientes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    nit VARCHAR(30) NOT NULL UNIQUE,
    nombre VARCHAR(120) NOT NULL DEFAULT 'Consumidor Final',
    creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS compras (
    id INT AUTO_INCREMENT PRIMARY KEY,
    factura_no VARCHAR(30) DEFAULT '',
    proveedor VARCHAR(120) NOT NULL DEFAULT '',
    nombre_excel VARCHAR(255) NOT NULL DEFAULT '',
    total DECIMAL(10,2) DEFAULT 0,
    fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS ventas (
    id INT AUTO_INCREMENT PRIMARY KEY,
    fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    cliente_nit VARCHAR(30) NOT NULL DEFAULT 'CF',
    cliente_nombre VARCHAR(120) NOT NULL DEFAULT 'Consumidor Final',
    metodo_pago ENUM('efectivo','tarjeta','mixto') NOT NULL DEFAULT 'efectivo',
    usuario_id INT,
    usuario_nombre VARCHAR(100) DEFAULT '',
    total DECIMAL(10,2) NOT NULL DEFAULT 0,
    ganancia DECIMAL(10,2) NOT NULL DEFAULT 0,
    factura_no INT
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS venta_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    venta_id INT NOT NULL,
    producto_id INT,
    nombre VARCHAR(120) NOT NULL,
    cantidad INT NOT NULL,
    precio DECIMAL(10,2) NOT NULL,
    costo DECIMAL(10,2) NOT NULL
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS config (
    id INT PRIMARY KEY DEFAULT 1,
    nombre_empresa VARCHAR(120) DEFAULT 'iProdexa',
    nit_empresa VARCHAR(30) DEFAULT '',
    serie_factura VARCHAR(5) DEFAULT 'A',
    proxima_factura INT DEFAULT 1,
    logo TEXT
  )`);

  // Migraciones para bases de datos que ya existían
  const [colsU] = await p.query("SHOW COLUMNS FROM ventas LIKE 'usuario_nombre'");
  if (colsU.length === 0) await p.query("ALTER TABLE ventas ADD COLUMN usuario_id INT, ADD COLUMN usuario_nombre VARCHAR(100) DEFAULT ''");
  const [colsF] = await p.query("SHOW COLUMNS FROM productos LIKE 'fecha_vencimiento'");
  if (colsF.length === 0) await p.query("ALTER TABLE productos ADD COLUMN fecha_vencimiento DATE NULL");
  const [colsS] = await p.query("SHOW COLUMNS FROM productos LIKE 'sku'");
  if (colsS.length === 0) await p.query("ALTER TABLE productos ADD COLUMN sku VARCHAR(64) NOT NULL DEFAULT ''");
  const [colsProv] = await p.query("SHOW COLUMNS FROM compras LIKE 'proveedor'");
  if (colsProv.length === 0) await p.query("ALTER TABLE compras ADD COLUMN proveedor VARCHAR(120) NOT NULL DEFAULT '', ADD COLUMN nombre_excel VARCHAR(255) NOT NULL DEFAULT ''");
  const [colsEst] = await p.query("SHOW COLUMNS FROM usuarios LIKE 'establecimiento_id'");
  if (colsEst.length === 0) await p.query("ALTER TABLE usuarios ADD COLUMN establecimiento_id INT NULL, ADD COLUMN bodega_id INT NULL");
  // Migración: bazar al que pertenece el usuario
  const [colsBaz] = await p.query("SHOW COLUMNS FROM usuarios LIKE 'bazar_id'");
  if (colsBaz.length === 0) await p.query("ALTER TABLE usuarios ADD COLUMN bazar_id INT NULL");
  // Migración: la compra pertenece a la sucursal del usuario que la registró
  const [colsCompEst] = await p.query("SHOW COLUMNS FROM compras LIKE 'establecimiento_id'");
  if (colsCompEst.length === 0) await p.query("ALTER TABLE compras ADD COLUMN establecimiento_id INT NULL");
  // Migración: vendedor y sucursal de cada venta
  const [colsVend] = await p.query("SHOW COLUMNS FROM ventas LIKE 'vendedor_id'");
  if (colsVend.length === 0) await p.query("ALTER TABLE ventas ADD COLUMN vendedor_id INT NULL, ADD COLUMN vendedor_nombre VARCHAR(120) DEFAULT '', ADD COLUMN sucursal_nombre VARCHAR(150) DEFAULT ''");
  // Tabla de vendedores (personas que atienden el punto de venta, distintas de los usuarios)
  await p.query(`CREATE TABLE IF NOT EXISTS vendedores (
    id INT AUTO_INCREMENT PRIMARY KEY,
    nombre VARCHAR(120) NOT NULL,
    tipo_comision ENUM('porcentaje','quetzales') NOT NULL DEFAULT 'porcentaje',
    comision DECIMAL(10,2) NOT NULL DEFAULT 0,
    activo TINYINT(1) NOT NULL DEFAULT 1,
    creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  // Migración: comisión y estado de vendedores en bases de datos ya existentes
  const [colsVT] = await p.query("SHOW COLUMNS FROM vendedores LIKE 'tipo_comision'");
  if (colsVT.length === 0) await p.query("ALTER TABLE vendedores ADD COLUMN tipo_comision ENUM('porcentaje','quetzales') NOT NULL DEFAULT 'porcentaje', ADD COLUMN comision DECIMAL(10,2) NOT NULL DEFAULT 0, ADD COLUMN activo TINYINT(1) NOT NULL DEFAULT 1");
  // Caja: aperturas y cierres por sucursal
  await p.query(`CREATE TABLE IF NOT EXISTS caja (
    id INT AUTO_INCREMENT PRIMARY KEY,
    establecimiento_id INT NULL,
    tipo ENUM('apertura','cierre') NOT NULL DEFAULT 'apertura',
    vendedor VARCHAR(120) NOT NULL DEFAULT '',
    usuario_nombre VARCHAR(100) NOT NULL DEFAULT '',
    total_ventas DECIMAL(12,2) NOT NULL DEFAULT 0,
    fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  // Migración: los traslados se crean pendientes y el admin los aprueba o rechaza
  const [colsTr] = await p.query("SHOW COLUMNS FROM traslados LIKE 'estado'");
  if (colsTr.length === 0) await p.query("ALTER TABLE traslados ADD COLUMN estado ENUM('pendiente','aprobado','rechazado') NOT NULL DEFAULT 'aprobado'");
  // Migración: correo de la empresa para recibir notificaciones de traslados
  const [colsMail] = await p.query("SHOW COLUMNS FROM config LIKE 'email_notificaciones'");
  if (colsMail.length === 0) await p.query("ALTER TABLE config ADD COLUMN email_notificaciones VARCHAR(150) NOT NULL DEFAULT ''");
  // Migración: descuento en ventas
  const [colsDesc] = await p.query("SHOW COLUMNS FROM ventas LIKE 'descuento'");
  if (colsDesc.length === 0) await p.query("ALTER TABLE ventas ADD COLUMN descuento DECIMAL(10,2) NOT NULL DEFAULT 0");
  // Migración: campos dinámicos de productos (ropa / servicios)
  for (const [col, tipo] of [['descripcion', 'VARCHAR(255)'], ['observaciones', 'VARCHAR(500)'], ['talla', 'VARCHAR(30)'], ['color', 'VARCHAR(40)'], ['unidad_medida', 'VARCHAR(30)'], ['tipo_servicio', 'VARCHAR(120)'], ['duracion', 'VARCHAR(40)']]) {
    const [c] = await p.query(`SHOW COLUMNS FROM productos LIKE '${col}'`);
    if (c.length === 0) await p.query(`ALTER TABLE productos ADD COLUMN ${col} ${tipo} DEFAULT ''`);
  }

  // ---------- Traslados de inventario entre bodegas ----------
  await p.query(`CREATE TABLE IF NOT EXISTS traslados (
    id INT AUTO_INCREMENT PRIMARY KEY,
    bodega_salida_id INT NOT NULL,
    bodega_ingreso_id INT NOT NULL,
    usuario_nombre VARCHAR(100) NOT NULL DEFAULT '',
    fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS traslado_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    traslado_id INT NOT NULL,
    producto_id INT,
    nombre VARCHAR(120) NOT NULL,
    cantidad INT NOT NULL
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS bodega_stock (
    id INT AUTO_INCREMENT PRIMARY KEY,
    establecimiento_id INT NOT NULL,
    producto_id INT NOT NULL,
    cantidad INT NOT NULL DEFAULT 0,
    UNIQUE KEY uniq_bodega_prod (establecimiento_id, producto_id)
  )`);

  // ---------- Promociones ----------
  await p.query(`CREATE TABLE IF NOT EXISTS promociones (
    id INT AUTO_INCREMENT PRIMARY KEY,
    nombre VARCHAR(120) NOT NULL,
    fecha_inicio DATE NOT NULL,
    fecha_fin DATE NOT NULL,
    establecimiento_id INT NULL,
    compra_minima DECIMAL(10,2) NOT NULL DEFAULT 0,
    creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS promocion_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    promocion_id INT NOT NULL,
    producto_id INT,
    nombre VARCHAR(120) NOT NULL
  )`);
  // Migración: tipo de promoción (porcentaje, quetzales, combo N×1 o personalizada) y su valor
  const [colsTP] = await p.query("SHOW COLUMNS FROM promociones LIKE 'tipo_promo'");
  if (colsTP.length === 0) await p.query("ALTER TABLE promociones ADD COLUMN tipo_promo ENUM('porcentaje','quetzales','combo','personalizada') NOT NULL DEFAULT 'porcentaje', ADD COLUMN valor_promo DECIMAL(10,2) NOT NULL DEFAULT 0, ADD COLUMN combo_n INT NOT NULL DEFAULT 2");
  else if (!colsTP[0].Type.includes('personalizada'))
    await p.query("ALTER TABLE promociones MODIFY tipo_promo ENUM('porcentaje','quetzales','combo','personalizada') NOT NULL DEFAULT 'porcentaje'");

  // Usuario administrador inicial solo si la base de datos nueva no tiene usuarios
  const [[{ nu2 }]] = await p.query('SELECT COUNT(*) n FROM usuarios');
  if (nu2 === 0) {
    await p.query('INSERT INTO usuarios (username, nombre, email, pin_hash, rol) VALUES (?,?,?,?,?)',
      ['Jair', 'Jair', '', bcrypt.hashSync('1234', 10), 'admin']);
  }

  const [[{ np }]] = await p.query('SELECT COUNT(*) np FROM productos');
  if (np === 0) {
    await p.query(`INSERT INTO productos (nombre, categoria, precio, costo, stock) VALUES
      ('Pepsi', 'bebidas', 7.00, 3.00, 50),
      ('Coca-Cola 600ml', 'bebidas', 6.50, 3.25, 90)`);
  }
  await p.query('INSERT INTO config (id) VALUES (1) ON DUPLICATE KEY UPDATE id=1');

  // === RESET ÚNICO (se ejecuta una sola vez por base de datos) ===
  await p.query(`CREATE TABLE IF NOT EXISTS resets (clave VARCHAR(50) PRIMARY KEY, hecho TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
  const [[{ nr }]] = await p.query("SELECT COUNT(*) n FROM resets WHERE clave = 'reset_total_v2'");
  if (nr === 0) {
    await p.query('SET FOREIGN_KEY_CHECKS=0');
    await p.query('DELETE FROM venta_items');
    await p.query('DELETE FROM ventas');
    await p.query('DELETE FROM compras');
    await p.query("DELETE FROM usuarios WHERE NOT (nombre = 'Jair' OR username = 'Jair')");
    await p.query('SET FOREIGN_KEY_CHECKS=1');
    await p.query("INSERT INTO resets (clave) VALUES ('reset_total_v2')");
    console.log('🧹 Reset aplicado: compras, ventas y usuarios eliminados');
  }
}

async function init() {
  // 1) Base de datos MAESTRA (registro de empresas)
  const conn = await mysql.createConnection({ host: DB.host, user: DB.user, password: DB.password });
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${DB.database}\``);
  await conn.end();

  await pool.query(`CREATE TABLE IF NOT EXISTS empresas (
    id INT AUTO_INCREMENT PRIMARY KEY,
    cue VARCHAR(20) NOT NULL UNIQUE,
    db_name VARCHAR(80) NOT NULL UNIQUE,
    razon_social VARCHAR(150) NOT NULL,
    nombre_comercial VARCHAR(150) NOT NULL,
    regimen_iva VARCHAR(60) NOT NULL DEFAULT '',
    contacto VARCHAR(255) NOT NULL DEFAULT '',
    tipo_empresa VARCHAR(20) NOT NULL DEFAULT 'comercial',
    giro VARCHAR(60) NOT NULL DEFAULT '',
    creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  // Migración: empresas registradas antes de existir tipo/giro
  const [colsTipo] = await pool.query("SHOW COLUMNS FROM empresas LIKE 'tipo_empresa'");
  if (colsTipo.length === 0) await pool.query("ALTER TABLE empresas ADD COLUMN tipo_empresa VARCHAR(20) NOT NULL DEFAULT 'comercial', ADD COLUMN giro VARCHAR(60) NOT NULL DEFAULT ''");
  // Estado del servicio por empresa: activo / desactivado / pendiente_pago (panel del dueño de iProdexa)
  const [colsEstado] = await pool.query("SHOW COLUMNS FROM empresas LIKE 'estado'");
  if (colsEstado.length === 0) await pool.query("ALTER TABLE empresas ADD COLUMN estado ENUM('activo','desactivado','pendiente_pago') NOT NULL DEFAULT 'activo'");
  await pool.query(`CREATE TABLE IF NOT EXISTS frases_contables (
    id INT AUTO_INCREMENT PRIMARY KEY,
    empresa_id INT NOT NULL,
    nombre VARCHAR(120) NOT NULL,
    tipo VARCHAR(120) NOT NULL DEFAULT '',
    escenario TEXT,
    fecha_resolucion DATE NULL,
    resolucion VARCHAR(150) DEFAULT ''
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS establecimientos (
    id INT AUTO_INCREMENT PRIMARY KEY,
    empresa_id INT NOT NULL,
    codigo VARCHAR(30) NOT NULL,
    nombre_comercial VARCHAR(150) DEFAULT '',
    direccion_fiscal VARCHAR(255) DEFAULT '',
    codigo_postal VARCHAR(10) DEFAULT '',
    departamento VARCHAR(60) DEFAULT '',
    municipio VARCHAR(60) DEFAULT ''
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS bazares (
    id INT AUTO_INCREMENT PRIMARY KEY,
    empresa_id INT NOT NULL,
    nombre VARCHAR(150) NOT NULL,
    lugar VARCHAR(255) NOT NULL DEFAULT '',
    fecha_inicio DATE NULL,
    fecha_fin DATE NULL
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS bazares_historial (
    id INT AUTO_INCREMENT PRIMARY KEY,
    empresa_id INT NOT NULL,
    nombre VARCHAR(150) NOT NULL,
    lugar VARCHAR(255) NOT NULL DEFAULT '',
    fecha_inicio DATE NULL,
    fecha_fin DATE NULL,
    motivo VARCHAR(60) NOT NULL DEFAULT '',
    fecha_eliminacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);

  // 2) Ya no se migra ninguna versión anterior: la BD maestra solo guarda el registro de empresas

  // ---------- PANEL DEL DUEÑO DE iPRODEXA (solo tú) ----------
  // Contraseña de ESTE panel: cámbiala por la que quieras
  const CLAVE_PANEL = process.env.IPRODEXA_PANEL_PASSWORD || 'iProdexa2026!';
  function authPanel(req, res, next) {
    if (req.headers['x-panel-password'] !== CLAVE_PANEL)
      return res.status(401).json({ error: 'Contraseña del panel incorrecta' });
    next();
  }
  // Estado actual del servicio por empresa
  app.get('/admin/empresas', authPanel, async (req, res) => {
    try {
      const [rows] = await pool.query("SELECT id, cue, razon_social, nombre_comercial, contacto, estado, creado FROM empresas ORDER BY id DESC");
      res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Cambiar el estado de una empresa: activo / desactivado / pendiente_pago
  app.put('/admin/empresas/:id', authPanel, async (req, res) => {
    try {
      const estado = String((req.body || {}).estado || '');
      if (!['activo', 'desactivado', 'pendiente_pago'].includes(estado))
        return res.status(400).json({ error: 'Estado inválido' });
      const [r] = await pool.query('UPDATE empresas SET estado = ? WHERE id = ?', [estado, req.params.id]);
      if (r.affectedRows === 0) return res.status(404).json({ error: 'Esa empresa no existe' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.listen(3000, () => console.log('✅ iProdexa funcionando en http://localhost:3000'));
}

init().catch(e => { console.error('❌ Error al iniciar:', e.message); process.exit(1); });