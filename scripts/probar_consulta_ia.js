// Prueba de la consulta libre con IA contra SQL Server (M11, 17/12/2026).
// No usa la IA ni WhatsApp: corre consultas ya escritas, como las que
// escribiría la IA, por el mismo camino que usa el bot (validación, tope de
// filas y usuario de solo lectura calidad_ia). Solo lee: no cambia nada.
// Se corre con scripts\probar_consulta_ia.cmd.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
process.env.MOTOR_BD = 'sqlserver';
const ia = require('../data/consultaLibreIA');

const DEBEN_FUNCIONAR = [
  ['Garantías de este mes', "SELECT COUNT(*) AS total FROM garantias WHERE YEAR(fecha_creacion) = YEAR(GETDATE()) AND MONTH(fecha_creacion) = MONTH(GETDATE())"],
  ['Top 5 referencias con más garantías', 'SELECT TOP 5 referencia, COUNT(*) AS total FROM garantias GROUP BY referencia ORDER BY total DESC'],
  ['Top defectos de muestreo (tope a 50)', 'SELECT e.codigo_defecto, SUM(e.cantidad) AS veces FROM iso_defectos_encontrados e GROUP BY e.codigo_defecto ORDER BY veces DESC'],
  ['Últimas inspecciones de metrología (LIMIT pasado a TOP)', 'SELECT id, fecha, responsable FROM moldes_inspecciones ORDER BY id DESC LIMIT 5'],
  ['Entradas por WhatsApp de hoy', 'SELECT COUNT(*) AS total FROM whatsapp_registros WHERE CAST(timestamp_entrada AS DATE) = CAST(GETDATE() AS DATE)'],
];
const DEBEN_RECHAZARSE = [
  ['Borrar datos', 'DELETE FROM garantias'],
  ['Dos comandos', 'SELECT 1 FROM garantias; DELETE FROM garantias'],
  ['Crear tabla con SELECT INTO', 'SELECT * INTO copia_garantias FROM garantias'],
  ['Ejecutar un procedimiento', "SELECT 1 FROM garantias EXEC xp_cmdshell 'dir'"],
  ['Tabla de usuarios (contraseñas)', 'SELECT * FROM usuarios'],
];

(async () => {
  let fallas = 0;
  console.log('\n=== Prueba de la consulta libre con IA (SQL Server) ===\n');
  try {
    const esquema = await ia.obtenerEsquemaPermitido();
    const n = esquema.split('\n').filter((l) => l.startsWith('- ')).length;
    console.log(`Esquema que recibe la IA: ${n} de ${ia.TABLAS_PERMITIDAS.length} tablas permitidas.\n`);
    if (n === 0) fallas++;
  } catch (e) {
    console.log(`✗ No se pudo leer el esquema: ${e.message}\n`);
    fallas++;
  }

  console.log('Deben funcionar:');
  for (const [nombre, sql] of DEBEN_FUNCIONAR) {
    try {
      const filas = await ia.ejecutarConsultaSql(sql, nombre);
      console.log(`  ✓ ${nombre}: ${filas.length} fila(s)` + (filas[0] ? `  → ${JSON.stringify(filas[0]).slice(0, 120)}` : ''));
    } catch (e) {
      fallas++;
      console.log(`  ✗ ${nombre}: ${String(e.message).split('\n')[0]}`);
    }
  }

  console.log('\nDeben rechazarse (antes de llegar a SQL Server):');
  for (const [nombre, sql] of DEBEN_RECHAZARSE) {
    try {
      await ia.ejecutarConsultaSql(sql, nombre);
      fallas++;
      console.log(`  ✗ ${nombre}: SE EJECUTÓ y no debía`);
    } catch (e) {
      console.log(`  ✓ ${nombre}: rechazada (${String(e.message).split('\n')[0]})`);
    }
  }

  // Segunda barrera: aunque la validación fallara, el usuario calidad_ia no
  // tiene permiso. Estas van directo a SQL Server. El UPDATE no cambiaría
  // nada aunque tuviera permiso (WHERE 1 = 0).
  console.log('\nPermisos del usuario calidad_ia en SQL Server:');
  const directas = [
    ['Leer usuarios', 'SELECT TOP 1 * FROM calidad.usuarios'],
    ['Modificar garantías', 'UPDATE calidad.garantias SET observaciones = observaciones WHERE 1 = 0'],
    ['Crear una tabla', 'CREATE TABLE calidad.prueba_ia (id INT)'],
  ];
  try {
    const pool = await ia.obtenerPoolIa();
    for (const [nombre, sql] of directas) {
      try {
        await pool.request().query(sql);
        fallas++;
        console.log(`  ✗ ${nombre}: SQL Server lo PERMITIÓ (revisar permisos de calidad_ia)`);
      } catch (e) {
        console.log(`  ✓ ${nombre}: negado por SQL Server`);
      }
    }
    await pool.close();
  } catch (e) {
    fallas++;
    console.log(`  ✗ No se pudo conectar con calidad_ia: ${e.message}`);
  }

  console.log(fallas ? `\nATENCIÓN: ${fallas} prueba(s) no salieron como se esperaba.\n` : '\nTodo salió como se esperaba.\n');
  process.exit(fallas ? 1 : 0);
})();
