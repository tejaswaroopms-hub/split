import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { startPg } from './pg';

/**
 * npm run testdb: keep one throwaway PostgreSQL running while you work, so test runs start at once.
 * Tests find it by themselves, and start their own when it is not running. Stop it with Ctrl+C.
 */
mkdirSync('.local', { recursive: true });
const db = await startPg(`.local/testdb-${process.pid}`, { keep: false });
writeFileSync('.local/testdb.url', db.url(''));
console.log('test database ready');
const stop = () => { rmSync('.local/testdb.url', { force: true }); void db.stop().finally(() => process.exit(0)); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
