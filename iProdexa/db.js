const mysql = require('mysql2/promise');

// ⚙️ CONFIGURA AQUÍ TUS DATOS DE MYSQL (los mismos que usas en MySQL Workbench)
const DB = {
  host: 'localhost',
  user: 'root',
  password: 'Jile1211!',   // <-- pon tu contraseña de MySQL
  database: 'iprodexa'
};

const pool = mysql.createPool(DB);

module.exports = { pool, DB };