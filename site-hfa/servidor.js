// "npm run site": abre o site da HFA Corp em http://localhost:3200
// Servidor simples, sem dependências, que serve os ficheiros desta pasta.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORTA = Number(process.env.PORTA_SITE) || 3200;
const PASTA = __dirname;
const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};
// Só estes ficheiros são públicos (o servidor e o README não são servidos).
const PERMITIDOS = new Set(['.html', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico']);

const servidor = http.createServer((pedido, resposta) => {
  let caminho;
  try {
    caminho = decodeURIComponent(new URL(pedido.url, 'http://localhost').pathname);
  } catch {
    resposta.writeHead(400).end('Pedido inválido');
    return;
  }
  if (caminho.endsWith('/')) caminho += 'index.html';

  const ficheiro = path.join(PASTA, path.normalize(caminho));
  const ext = path.extname(ficheiro).toLowerCase();
  if (!ficheiro.startsWith(PASTA + path.sep) || !PERMITIDOS.has(ext)) {
    resposta.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Página não encontrada');
    return;
  }

  fs.readFile(ficheiro, (erro, dados) => {
    if (erro) {
      resposta.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Página não encontrada');
      return;
    }
    resposta.writeHead(200, { 'Content-Type': TIPOS[ext] || 'application/octet-stream' });
    resposta.end(dados);
  });
});

servidor.on('error', erro => {
  if (erro.code === 'EADDRINUSE') {
    console.error(`A porta ${PORTA} já está a ser usada. Feche o outro programa ou use outra porta, por exemplo:`);
    console.error('  PORTA_SITE=3300 npm run site');
  } else {
    console.error(erro.message);
  }
  process.exit(1);
});

servidor.listen(PORTA, () => {
  console.log(`Site da HFA Corp em http://localhost:${PORTA}`);
  console.log('Para parar, carregue Ctrl+C.');
});
