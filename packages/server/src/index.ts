// Entry point: node dist/server.cjs  (PORT env, default 8080)
import path from 'node:path';
import { startServer } from './server';

const port = Number(process.env.PORT ?? 8080);
const htmlPath = process.env.CLIENT_HTML ?? path.join(__dirname, 'index.html');

startServer({ port, htmlPath }).then((s) => {
  console.log(`Fart Attack Arena server on http://localhost:${s.port}`);
});
