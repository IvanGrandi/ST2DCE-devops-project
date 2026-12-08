const app = require("./app");
const db = require("./db");
const log = require("./logger");

const PORT = Number(process.env.PORT) || 3000;
// Doit rester inférieur au délai de Kubernetes (terminationGracePeriodSeconds, 30 s par défaut).
const SHUTDOWN_TIMEOUT_MS = 10000;

const server = app.listen(PORT, () => {
  log.info(`server listening on port ${PORT}`, { port: PORT });
});

// Arrêt propre : Docker et Kubernetes envoient SIGTERM avant de tuer le conteneur.
// On arrête d'accepter des connexions, on termine les requêtes en cours,
// puis on ferme les connexions à la base.
let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info("shutdown started", { signal });

  const forceExit = setTimeout(() => {
    log.error("shutdown timed out, forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  server.close(async (serverErr) => {
    let exitCode = serverErr ? 1 : 0;
    if (serverErr) {
      log.error("error while closing http server", { error: serverErr.message });
    }
    try {
      await db.close();
    } catch (dbErr) {
      exitCode = 1;
      log.error("error while closing database pool", { error: dbErr.message });
    }
    log.info("shutdown complete", { exit_code: exitCode });
    process.exit(exitCode);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
