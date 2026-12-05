// Correções da auditoria de segurança (versão 1.11)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { GESTAO, Cliente, entrarGestao, naEscola, codigoPrimeiraEscola } = require('./ajuda');
const db = require('../src/db');
const { verificarPassword, gerarHash, MAX_PASSWORD } = require('../src/lib/util');
const { emailEmUso } = require('../src/lib/contas');

test('palavras-passe: verificação assíncrona e limite de tamanho', async () => {
  const hash = gerarHash('segredo123');
  assert.equal(await verificarPassword('segredo123', hash), true);
  assert.equal(await verificarPassword('errada', hash), false);
  assert.equal(await verificarPassword('x'.repeat(MAX_PASSWORD + 1), hash), false);
  // Conta inexistente: devolve false (e faz o mesmo cálculo, para o tempo não a denunciar)
  assert.equal(await verificarPassword('qualquer', undefined), false);
});

test('CSRF: POST sem Origin nem Referer, ou com Origin "null", é recusado', async () => {
  const c = await entrarGestao('1000', 'admin123');
  const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const pedir = (cabecalhos) =>
    fetch(`${GESTAO}${c.prefixo}/admin/seguranca/desligar`, { method: 'POST', headers: { Cookie: cookie, ...cabecalhos }, redirect: 'manual' });
  assert.equal((await pedir({})).status, 403, 'sem Origin nem Referer');
  assert.equal((await pedir({ Origin: 'null' })).status, 403, 'Origin null');
  assert.equal((await pedir({ Referer: 'http://site-malicioso.example/pagina' })).status, 403, 'Referer de outro site');
  // Referer do próprio site (browsers que não mandam Origin): aceite
  assert.notEqual((await pedir({ Referer: `${GESTAO}${c.prefixo}/admin/seguranca` })).status, 403);
});

test('a direção muda a palavra-passe de um professor: as sessões dele terminam', async () => {
  const prof = await entrarGestao('1003', 'prof123');
  assert.equal((await prof.get(`${prof.prefixo}/professor/turmas`)).estado, 200);

  const admin = await entrarGestao('1000', 'admin123');
  const p = await naEscola(1, () => db.um("SELECT * FROM professores WHERE numero_processo = '1003'"));
  const r = await admin.post(`${admin.prefixo}/admin/professores/${p.id}/editar`, {
    numero_processo: p.numero_processo,
    nome: p.nome,
    email: p.email || '',
    password: 'temporaria99',
  });
  assert.equal(r.estado, 303);
  assert.notEqual((await prof.get(`${prof.prefixo}/professor/turmas`)).estado, 200, 'a sessão antiga terminou');
  // repõe a palavra-passe de demonstração
  await naEscola(1, () =>
    db.executar('UPDATE utilizadores SET password_hash = ?, deve_redefinir_password = 0 WHERE id = ?', gerarHash('prof123'), p.utilizador_id)
  );
});

test('desligar o código de entrada pede a palavra-passe', async () => {
  const admin = await entrarGestao('1000', 'admin123');
  const id = await naEscola(1, async () => {
    const u = await db.um("SELECT id FROM utilizadores WHERE username = '1000'");
    await db.executar("UPDATE utilizadores SET email_codigo = 'direcao@testes.example.pt' WHERE id = ?", u.id);
    return u.id;
  });
  const ler = () => naEscola(1, () => db.um('SELECT email_codigo FROM utilizadores WHERE id = ?', id));

  await admin.post(`${admin.prefixo}/admin/seguranca/desligar`, { password: 'errada' });
  assert.equal((await ler()).email_codigo, 'direcao@testes.example.pt', 'com a palavra-passe errada continua ligado');
  await admin.post(`${admin.prefixo}/admin/seguranca/desligar`, { password: 'admin123' });
  assert.equal((await ler()).email_codigo, null);
});

test('o mesmo email não pode ficar em duas pessoas da escola', async () => {
  const { aluno, prof } = await naEscola(1, async () => ({
    aluno: await db.um("SELECT id, email FROM alunos WHERE numero_processo = '2450'"),
    prof: await db.um("SELECT * FROM professores WHERE numero_processo = '1002'"),
  }));
  assert.equal(await naEscola(1, () => emailEmUso(aluno.email)), true);
  assert.equal(await naEscola(1, () => emailEmUso(aluno.email, { tabela: 'alunos', id: aluno.id })), false, 'a própria ficha não conta');

  const admin = await entrarGestao('1000', 'admin123');
  const r = await admin.post(`${admin.prefixo}/admin/professores/${prof.id}/editar`, {
    numero_processo: prof.numero_processo,
    nome: prof.nome,
    email: aluno.email,
  });
  assert.equal(r.estado, 422, 'recusa em vez de dar erro 500');
  assert.match(r.html, /já pertence a outra pessoa/);
});

test('o funcionário não vê fotografias de alunos', async () => {
  const f = await entrarGestao('3001', 'func123');
  assert.equal((await f.get(`${f.prefixo}/fotos/qualquer.jpg`)).estado, 403);
});

test('limite por IP: muitas palavras-passe erradas em contas diferentes bloqueiam o endereço', async () => {
  const seguranca = require('../src/lib/seguranca-login');
  const pedidoFalso = { socket: { remoteAddress: '203.0.113.9' } };
  for (let i = 0; i < seguranca.MAX_FALHAS_IP; i++) {
    await seguranca.registarFalha(`teste-ip:conta${i}`, pedidoFalso);
  }
  assert.ok((await seguranca.minutosBloqueado('teste-ip:outra', pedidoFalso)) > 0, 'o IP fica bloqueado');
  assert.equal(await seguranca.minutosBloqueado('teste-ip:outra', { socket: { remoteAddress: '203.0.113.10' } }), 0, 'outro IP não');
  for (let i = 0; i < seguranca.MAX_FALHAS_IP; i++) await seguranca.limparFalhas(`teste-ip:conta${i}`);
});

test('recuperar a palavra-passe responde igual com conta ou sem conta', async () => {
  const c = new Cliente(GESTAO);
  const prefixo = `/${await codigoPrimeiraEscola()}`;
  const existe = await c.post(`${prefixo}/recuperar-password`, { username: '2450' });
  const naoExiste = await c.post(`${prefixo}/recuperar-password`, { username: 'naoexiste999' });
  assert.equal(existe.estado, 303);
  assert.equal(naoExiste.estado, 303);
  assert.equal(existe.local, naoExiste.local);
});

test('horários: guardar sem conflitos funciona; o mesmo professor em duas turmas à mesma hora é recusado', async () => {
  const admin = await entrarGestao('1000', 'admin123');
  const { turmaA, aulasA, aulaB } = await naEscola(1, async () => {
    const [a, b] = await db.todos('SELECT id FROM turmas ORDER BY id LIMIT 2');
    const aulasA = await db.todos('SELECT * FROM horario WHERE turma_id = ? AND ativo = 1', a.id);
    const aulaB = await db.um('SELECT * FROM horario WHERE turma_id = ? AND ativo = 1 AND professor_id IS NOT NULL LIMIT 1', b.id);
    return { turmaA: a.id, aulasA, aulaB };
  });
  const comoJson = (lista) =>
    JSON.stringify(
      lista.map((x) => ({ id: x.id, dia: x.dia_semana, hora_inicio: x.hora_inicio, disciplina_id: x.disciplina_id, professor_id: x.professor_id, sala: x.sala }))
    );

  // Guardar o horário tal como está: aceite
  const igual = await admin.post(`${admin.prefixo}/admin/turmas/${turmaA}/horario`, { aulas: comoJson(aulasA) });
  assert.equal(igual.estado, 200, igual.html);
  assert.equal(JSON.parse(igual.html).ok, true);

  // Mudar uma aula da turma A para o tempo de uma aula da turma B, com o professor dessa aula: recusado
  const [primeira, ...resto] = aulasA;
  const mudada = { ...primeira, dia_semana: aulaB.dia_semana, hora_inicio: aulaB.hora_inicio, professor_id: aulaB.professor_id, sala: null };
  const ocupadas = new Set(resto.map((x) => `${x.dia_semana}|${x.hora_inicio}`));
  if (!ocupadas.has(`${aulaB.dia_semana}|${aulaB.hora_inicio}`)) {
    const conflito = await admin.post(`${admin.prefixo}/admin/turmas/${turmaA}/horario`, { aulas: comoJson([mudada, ...resto]) });
    assert.equal(conflito.estado, 422);
    assert.match(JSON.parse(conflito.html).erros.join(' '), /já tem aula com a turma/);
  }
});
