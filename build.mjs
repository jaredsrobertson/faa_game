import esbuild from 'esbuild';
import { mkdirSync, writeFileSync, readFileSync, copyFileSync, cpSync, rmSync } from 'node:fs';

const result = await esbuild.build({
  entryPoints: ['packages/client/src/main.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  write: false,
  target: 'es2020',
});
const js = result.outputFiles[0].text;

await esbuild.build({
  entryPoints: ['packages/server/src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: 'dist/server.cjs',
  external: ['bufferutil', 'utf-8-validate'],
  logLevel: 'error',
});

const template = readFileSync('packages/client/index.html', 'utf8');
const [head, tail] = template.split('/*SCRIPT*/');
if (tail === undefined) throw new Error('index.html is missing the /*SCRIPT*/ placeholder');
const font = readFileSync('node_modules/@fontsource/bungee/files/bungee-latin-400-normal.woff2').toString('base64');
const html = head.replace('/*FONT*/', font) + js.replace(/<\/script/gi, '<\\/script') + tail;

mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', html);
copyFileSync('packages/client/assets/title-music.mp3', 'dist/music.mp3');
rmSync('dist/vo', { recursive: true, force: true });
cpSync('packages/client/assets/vo', 'dist/vo', { recursive: true });
console.log('dist/index.html', html.length, 'bytes');
