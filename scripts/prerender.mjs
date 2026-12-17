import { readFile, writeFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

// Render the same public page that visitors see. Never build a room or request media.
const { module: { Home } } = await runnerImport('./src/pages/Home.tsx', { configFile: false });
const html = await readFile('dist/index.html', 'utf8');
const root = '<div id="root"></div>';
if (!html.includes(root)) throw new Error('Missing homepage root');
const landing = renderToStaticMarkup(createElement(Home, { onStart() {} }));
await writeFile('dist/index.html', html.replace(root, () => '<div id="root">' + landing + '</div>'));
