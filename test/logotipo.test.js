// Logótipo de cada escola: obrigatório ao criar a escola no painel da plataforma, e é ele que aparece no
// lugar do símbolo da Gestão Escolar (login, menu, ícone do separador e da app instalada).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { Cliente, GESTAO } = require('./ajuda');
const db = require('../src/db');
const { gerarHash } = require('../src/lib/util');

// PNG quadrado de uma só cor (o que o browser envia depois de preparar o logótipo), em data URL
function pngQuadrado(lado) {
  const crc = (buf) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const bloco = (tipo, dados) => {
    const tamanho = Buffer.alloc(4);
    tamanho.writeUInt32BE(dados.length);
    const corpo = Buffer.concat([Buffer.from(tipo), dados]);
    const fim = Buffer.alloc(4);
    fim.writeUInt32BE(crc(corpo));
    return Buffer.concat([tamanho, corpo, fim]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(lado, 0);
  ihdr.writeUInt32BE(lado, 4);
  ihdr[8] = 8; // 8 bits
  ihdr[9] = 2; // RGB
  const linha = Buffer.concat([Buffer.from([0]), Buffer.alloc(lado * 3, 0x80)]);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco('IHDR', ihdr),
    bloco('IDAT', zlib.deflateSync(Buffer.concat(Array(lado).fill(linha)))),
    bloco('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

// O gestor da plataforma é partilhado com os outros testes: guarda-se como estava e repõe-se no fim
let gestorAntes;
const gestor = new Cliente(GESTAO);
before(async () => {
  gestorAntes = await db.plataforma.um('SELECT id, password_hash, deve_redefinir_password, email FROM gestores ORDER BY id LIMIT 1');
  await db.plataforma.executar(
    'UPDATE gestores SET password_hash = ?, deve_redefinir_password = 0, email = NULL WHERE id = ?',
    gerarHash('gestor-logotipo-1'),
    gestorAntes.id
  );
  assert.equal((await gestor.post('/plataforma/login', { username: 'plataforma', password: 'gestor-logotipo-1' })).estado, 303);
});
after(async () => {
  await db.plataforma.executar(
    'UPDATE gestores SET password_hash = ?, deve_redefinir_password = ?, email = ? WHERE id = ?',
    gestorAntes.password_hash,
    gestorAntes.deve_redefinir_password,
    gestorAntes.email,
    gestorAntes.id
  );
  // Este "after" corre depois do de test/ajuda.js, que já tinha fechado as ligações: fecha as que abriu
  await db.fecharLigacoes();
});

test('o formulário "Nova escola" pede o logótipo como obrigatório', async () => {
  const r = await gestor.get('/plataforma/nova');
  assert.equal(r.estado, 200);
  assert.match(r.html, /<input type="file"[^>]*data-ficheiro-foto-escola[^>]*required/);
});

test('sem logótipo a escola não é criada', async () => {
  const r = await gestor.post('/plataforma/escolas', { nome: 'Escola Sem Logo', dominio: 'semlogo.example.pt', direcao: 'Direção' });
  assert.equal(r.estado, 303);
  assert.match(r.local, /\/plataforma\/nova$/);
  assert.ok(!(await db.plataforma.um("SELECT id FROM escolas WHERE dominio_email = 'semlogo.example.pt'")), 'a escola não foi criada');
  assert.match((await gestor.get('/plataforma/nova')).html, /Escolha o logótipo da escola/);
});

test('com logótipo, a escola mostra-o no lugar do símbolo e não o deixa remover', async () => {
  const r = await gestor.post('/plataforma/escolas', {
    nome: 'Escola Com Logo',
    dominio: 'comlogo.example.pt',
    direcao: 'Direção',
    foto_grande: pngQuadrado(512),
    foto_pequena: pngQuadrado(256),
  });
  assert.equal(r.estado, 303);
  const escola = await db.plataforma.um("SELECT * FROM escolas WHERE dominio_email = 'comlogo.example.pt'");
  assert.ok(escola, 'a escola foi criada');
  assert.match(escola.foto || '', /^escola-[a-f0-9]{12}$/, 'o logótipo ficou guardado');

  const logo = `/${escola.codigo}/foto-escola/${escola.foto}-256.png`;
  const login = await new Cliente(GESTAO).get(`/${escola.codigo}/login`);
  assert.equal(login.estado, 200);
  assert.ok(login.html.includes(`<img class="logo logo-escola" src="${logo}"`), 'o logótipo aparece no cabeçalho do login');
  assert.ok(login.html.includes(`<link rel="icon" href="${logo}" type="image/png">`), 'é o ícone do separador');
  assert.ok(login.html.includes(`<link rel="apple-touch-icon" href="${logo}">`), 'é o ícone no iPhone/iPad');
  assert.ok(!login.html.includes('M22 10 12 5 2 10'), 'o símbolo original (capelo) já não aparece');
  assert.equal((await new Cliente(GESTAO).get(logo)).estado, 200);

  // A página da escola no painel deixa trocar o logótipo, mas não removê-lo
  const pagina = await gestor.get(`/plataforma/escolas/${escola.id}`);
  assert.doesNotMatch(pagina.html, /Remover foto|Remover logótipo/);
  await gestor.post(`/plataforma/escolas/${escola.id}/foto`, { remover: '1' });
  assert.equal((await db.plataforma.um('SELECT foto FROM escolas WHERE id = ?', escola.id)).foto, escola.foto);
});

test('uma escola sem logótipo (criada antes) continua com o símbolo da Gestão Escolar', async () => {
  const primeira = await db.plataforma.um('SELECT codigo FROM escolas WHERE foto IS NULL ORDER BY id LIMIT 1');
  const login = await new Cliente(GESTAO).get(`/${primeira.codigo}/login`);
  assert.match(login.html, /M22 10 12 5 2 10/);
  assert.match(login.html, /favicon\.svg/);
});
