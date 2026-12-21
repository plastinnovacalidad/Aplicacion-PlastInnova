// ======================== INICIO DE LA BASE DE DATOS (ORQUESTADOR) ========================
//
// División paso 2 (19/12/2026): el archivo grande db/init.js quedó partido sin
// cambiar comportamiento:
//   - db/init_helpers.js      : require, constantes y ayudantes compartidos.
//   - db/migraciones_sqlserver.js: inicializarSqlServer() (MOTOR_BD=sqlserver).
//   - db/migraciones_sqlite.js   : inicializarBaseDatos() (SQLite; delega a SQL Server).
// Este archivo solo conserva la interfaz pública que importan app_circuitos.js
// y los scripts de mantenimiento.
const helpers = require('./init_helpers');
const { inicializarBaseDatos } = require('./migraciones_sqlite');

module.exports = {
  inicializarBaseDatos,
  esHashBcrypt: helpers.esHashBcrypt,
  migrarContrasenasAntiguas: helpers.migrarContrasenasAntiguas,
  limpiezaFase1Sqlite: helpers.limpiezaFase1Sqlite,
  limpiezaFase2Sqlite: helpers.limpiezaFase2Sqlite,
  limpiezaFase2SqlServer: helpers.limpiezaFase2SqlServer,
};
