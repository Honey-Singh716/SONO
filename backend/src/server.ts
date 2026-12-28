import { createServer } from 'node:http';
import { config } from './config/env.ts';
import { privateDb, purgeExpiredSessions } from './database/privateDb.ts';
import { purgeExpiredCache, universalDb } from './database/universalDb.ts';
import { createAppHandler } from './app.ts';
import { CatalogService } from './modules/catalog/catalog.service.ts';
import { recoverLyricsJobs } from './modules/lyrics/lyrics.service.ts';
import { logError, logInfo } from './utils/logger.ts';

const catalog = new CatalogService();
const server = createServer((request, response) => void createAppHandler(catalog)(request, response));

server.requestTimeout = 120_000;
server.headersTimeout = 35_000;

recoverLyricsJobs();

const maintenanceTimer = setInterval(() => {
  try {
    purgeExpiredCache();
    purgeExpiredSessions();
  } catch (error) {
    logError('maintenance', 'Periodic cleanup failed', error);
  }
}, 15 * 60 * 1000);
maintenanceTimer.unref();

server.listen(config.port, config.host, () => {
  logInfo('server', `Songwrap API listening on http://${config.host}:${config.port}`);
});

server.on('error', (error) => {
  logError('server', 'Songwrap API server error', error);
  process.exitCode = 1;
});

function shutdown(): void {
  clearInterval(maintenanceTimer);
  server.close(() => {
    try { universalDb.close(); } catch { /* ignore */ }
    try { privateDb.close(); } catch { /* ignore */ }
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
