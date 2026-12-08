// Logs JSON structurés sur stdout (une ligne = un objet JSON), lisibles par Loki.
function write(level, msg, fields = {}) {
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      msg,
      ...fields,
    }),
  );
}

module.exports = {
  info: (msg, fields) => write("info", msg, fields),
  warn: (msg, fields) => write("warn", msg, fields),
  error: (msg, fields) => write("error", msg, fields),
};
