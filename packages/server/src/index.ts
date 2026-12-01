// Entry point: node dist/server.cjs  (PORT env, default 8080)
import path from 'node:path';
import { startServer } from './server';

const port = Number(process.env.PORT ?? 8080);
const htmlPath = process.env.CLIENT_HTML ?? path.join(__dirname, 'index.html');

startServer({ port, htmlPath }).then((s) => {
  console.log(`Fart Attack Arena server on http://localhost:${s.port}`);
  // deploys / restarts: tell players, give the message a moment to arrive, then exit
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    s.notice('server restarting for an update — rejoin in a few seconds');
    setTimeout(() => { s.close().finally(() => process.exit(0)); }, 1500);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
});
