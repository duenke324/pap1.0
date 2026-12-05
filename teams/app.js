// Conversas — app separada da Gestão Escolar, ligada à mesma base de dados MySQL.
// As contas (professor/aluno) são as mesmas que a direção já cria no painel principal;
// esta app não gere contas nem palavras-passe.
const path = require('node:path');
const { get, post, criarServidor, renovarSessao, terminarSessao, guardarSessao, acrescentarCookie, enviarFicheiro } = require('../src/lib/servidor');
const { manifesto, enviarManifesto } = require('../src/lib/pwa');
const { um, todos, plataforma, escolaPorDominio, CONFIG } = require('../src/db');
const { verificarPassword, h } = require('../src/lib/util');
const seguranca = require('../src/lib/seguranca-login');
const { correrNoContexto, contextoAtual, escolaAtual } = require('../src/lib/contexto');
const {
  escolaDoPedido,
  contextoDaEscola,
  contextoPlataforma,
  resolverContextoComPrefixo,
  redirecionarPara,
} = require('../src/lib/escolas');
const { paginaEntrada, paginaLogin } = require('./vistas');

const PORTA = Number(process.env.TEAMS_PORT || process.env.PORT) || 3100;
const NOME_COOKIE = 'sid_conversas';
const PASTA_PUBLICA = path.join(__dirname, 'publico');
// Ficheiros do PWA: abrem sem sessão (o browser pede-os sem cookies) e o service worker fica na raiz
const FICHEIROS_PWA = ['/manifest.webmanifest', '/sw.js', '/offline.html'];

// Tal como na Gestão Escolar, cada escola tem os seus endereços: /epmontijo/, /epmontijo/mensagens…
// (e o seu cookie de sessão, sid_conversas_epmontijo). O /login sem escola serve para todas: a escola
// é descoberta pelo domínio do email. Ver src/lib/escolas.js.
async function resolverContexto(req, res) {
  const ctx = await resolverContextoComPrefixo(req, res, { base: NOME_COOKIE });
  if (ctx) return ctx;
  if (req.caminho === '/login' || req.caminho === '/logout' || FICHEIROS_PWA.includes(req.caminho)) {
    return { ...contextoPlataforma(), nomeCookie: NOME_COOKIE };
  }
  // Endereço sem escola: leva para o mesmo endereço dentro da escola deste browser (ou da única que existe)
  const escola =
    (await escolaDoPedido(req, `escola_${NOME_COOKIE}`)) || (await escolaDoPedido(req, 'escola_conversas'));
  if (escola) {
    const consulta = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    return redirecionarPara(res, `/${escola.codigo}${req.caminho}${consulta}`);
  }
  return redirecionarPara(res, '/login');
}

const MENSAGENS_ERRO = {
  400: 'O pedido não é válido.',
  403: 'Não tem permissão para aceder a isto.',
  404: 'Esta página não existe.',
  500: 'Ocorreu um erro inesperado.',
};

// Tal como em src/app.js: guarda a sessão antes de responder, para não perder uma mensagem
// flash (ou a sessão recém-criada) escrita mesmo antes do erro. Se falhar, envia o erro à mesma.
async function paginaErro(req, res, estado) {
  await guardarSessao(req, res, contextoAtual()?.nomeCookie || NOME_COOKIE).catch((erro) => console.error(erro));
  res.writeHead(estado, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(
    paginaEntrada(`Erro ${estado}`, {
      tituloPainel: `Erro ${estado}`,
      painel: `<p class="entrada-texto">${h(MENSAGENS_ERRO[estado] || 'Erro.')}</p>
        <a class="botao botao-bloco" href="/">Voltar</a>`,
    })
  );
}

// Só professores e alunos usam esta app; a direção continua a gerir contas na Gestão Escolar
async function antesDaRota(req, res) {
  const id = req.sessao.dados.utilizadorId;
  if (id) {
    req.utilizador = await um('SELECT id, username, nome, papel FROM utilizadores WHERE id = ?', id);
    if (!req.utilizador) await terminarSessao(req);
  }
  const publico = req.caminho === '/login' || FICHEIROS_PWA.includes(req.caminho);
  if (!publico && !req.utilizador) {
    res.redirecionar('/login');
    return false;
  }
  if (req.utilizador && !['professor', 'aluno'].includes(req.utilizador.papel)) {
    paginaErro(req, res, 403);
    return false;
  }
  if (req.utilizador?.papel === 'aluno') {
    req.aluno = await um('SELECT id, nome, turma_id FROM alunos WHERE utilizador_id = ?', req.utilizador.id);
    // Número vermelho no botão "Tarefas" (só nas páginas, não nos pedidos de mensagens novas)
    if (req.aluno && req.method === 'GET' && !(req.headers.accept || '').includes('application/json') && !req.caminho.endsWith('/ficheiro')) {
      req.tarefasPorEntregar = await contarPorEntregar(req.aluno.id);
    }
  } else if (req.utilizador?.papel === 'professor') {
    req.professor = await um('SELECT id, nome FROM professores WHERE utilizador_id = ?', req.utilizador.id);
  }
  return true;
}

get('/login', (req, res) => {
  if (req.utilizador) return res.redirecionar('/');
  res.html(paginaLogin({ mensagens: req.lerFlash() }));
});

post('/login', async (req, res) => {
  const email = String(req.corpo.email || '').trim();
  // No endereço de uma escola (/epmontijo/login) entra-se nessa escola. No /login geral, a escola é a
  // do domínio do email (o que vem depois do @); se não for de nenhuma, tenta-se a deste browser.
  if (escolaAtual().id) return entrarNaEscola(req, res, escolaAtual(), email);
  const escola =
    (await escolaPorDominio(email.split('@')[1])) || (await escolaDoPedido(req, `escola_${NOME_COOKIE}`));
  if (!escola) return res.html(paginaLogin({ email, erro: 'Email ou palavra-passe incorretos.' }), 401);
  // O resto do login corre na base de dados dessa escola, incluindo a sessão criada no fim
  return correrNoContexto(contextoDaEscola(escola, NOME_COOKIE), () => entrarNaEscola(req, res, escola, email));
});

async function entrarNaEscola(req, res, escola, email) {
  const password = String(req.corpo.password || '');
  // Várias palavras-passe erradas seguidas bloqueiam a conta 15 minutos (ver src/lib/seguranca-login.js)
  const chave = seguranca.chaveLogin('conversas', escola.id, email);
  const espera = await seguranca.minutosBloqueado(chave, req);
  if (espera) return res.html(paginaLogin({ email, erro: seguranca.mensagemBloqueio(espera) }), 429);
  // O email vive em professores/alunos/funcionarios, não em utilizadores — por isso o JOIN em vez de um WHERE
  // direto. O JOIN a funcionarios é necessário mesmo esta app não lhes dando acesso: sem ele, uma conta de
  // funcionário nunca é encontrada e cai sempre no erro genérico de "credenciais incorretas" (401) em vez do
  // 403 "Esta conta não tem acesso a Conversas." que o código abaixo já trata para esse caso.
  const contas = await todos(
    `SELECT u.* FROM utilizadores u
       LEFT JOIN professores p ON p.utilizador_id = u.id
       LEFT JOIN alunos a ON a.utilizador_id = u.id
       LEFT JOIN funcionarios f ON f.utilizador_id = u.id
      WHERE p.email = ? OR a.email = ? OR f.email = ?
      LIMIT 2`,
    email,
    email,
    email
  );
  // O mesmo email em duas fichas (só possível em dados antigos): não se adivinha qual é a conta
  if (contas.length > 1) {
    return res.html(paginaLogin({ email, erro: 'Este email está associado a mais do que uma conta. Fale com a secretaria da escola.' }), 409);
  }
  const utilizador = contas[0];

  const certa = await verificarPassword(password, utilizador?.password_hash);
  if (!utilizador || !certa) {
    const falha = await seguranca.registarFalha(chave, req);
    return res.html(paginaLogin({ email, erro: seguranca.mensagemFalha(falha, 'Email ou palavra-passe incorretos.') }), 401);
  }
  await seguranca.limparFalhas(chave);
  if (!['professor', 'aluno'].includes(utilizador.papel)) {
    return res.html(paginaLogin({ email, erro: 'Esta conta não tem acesso a Conversas.' }), 403);
  }
  if (utilizador.deve_redefinir_password) {
    return res.html(
      paginaLogin({ email, erro: `Primeiro tem de definir a sua palavra-passe na plataforma da ${escola.nome} (ecrã que aparece ao entrar lá).` }),
      403
    );
  }
  (await renovarSessao(req)).dados.utilizadorId = utilizador.id;
  acrescentarCookie(res, `escola_${NOME_COOKIE}=${encodeURIComponent(escola.codigo)}; SameSite=Lax; Path=/; Max-Age=31536000`);
  // (o endereço leva sempre o código da escola: /epmontijo/)
  res.redirecionar(`/${escola.codigo}/`);
}

post('/logout', async (req, res) => {
  await terminarSessao(req);
  res.setHeader('Set-Cookie', `${contextoAtual()?.nomeCookie || NOME_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.redirecionar('/login');
});

// PWA: cada escola tem o seu manifesto (/epmontijo/manifest.webmanifest), para a Conversas de cada escola
// se instalar como uma app à parte, que abre logo nos endereços dela.
get('/manifest.webmanifest', (req, res) => {
  const escola = escolaAtual();
  enviarManifesto(
    res,
    manifesto({
      nome: escola.id ? `Conversas — ${escola.nome}` : 'Conversas',
      nomeCurto: 'Conversas',
      descricao: 'Mensagens entre professores e alunos',
      inicio: escola.id ? `/${escola.codigo}/` : '/',
      icones: '/static/icons',
      corTema: '#5b5fc7',
    })
  );
});
get('/sw.js', (req, res) => {
  if (!enviarFicheiro(res, PASTA_PUBLICA, 'sw.js', 0)) paginaErro(req, res, 404);
});
get('/offline.html', (req, res) => {
  if (!enviarFicheiro(res, PASTA_PUBLICA, 'offline.html', 3600)) paginaErro(req, res, 404);
});

require('./rotas');
require('./privadas');
const { contarPorEntregar } = require('./tarefas');

async function iniciar() {
  // Não cria nem migra o esquema (isso é feito pela Gestão Escolar, para as duas apps não
  // tentarem alterar a base de dados ao mesmo tempo se arrancarem juntas); só confirma que já existe.
  let escolas;
  try {
    escolas = await plataforma.todos('SELECT nome FROM escolas WHERE ativa = 1');
  } catch {
    throw new Error('A lista de escolas ainda não existe. Arranque a Gestão Escolar (npm start) pelo menos uma vez primeiro.');
  }
  if (!escolas.length) throw new Error('Ainda não há nenhuma escola ativa. Crie uma no painel da plataforma da Gestão Escolar.');
  const servidor = criarServidor({
    pastaPublica: PASTA_PUBLICA,
    antesDaRota,
    paginaErro,
    nomeCookie: NOME_COOKIE,
    resolverContexto,
  });
  servidor.on('error', (erro) => {
    if (erro.code === 'EADDRINUSE') {
      console.error(`\nA porta ${PORTA} já está a ser usada. Defina TEAMS_PORT=outra-porta e tente de novo.\n`);
    } else {
      console.error(erro);
    }
    process.exit(1);
  });
  servidor.listen(PORTA, () => {
    console.log(`Conversas a correr em http://localhost:${PORTA}  (${escolas.length} escola(s): ${escolas.map((e) => e.nome).join(', ')})`);
  });
}

iniciar().catch((erro) => {
  console.error(`\nNão foi possível arrancar (MySQL em ${CONFIG.host}:${CONFIG.port}):`);
  console.error(erro.message);
  process.exit(1);
});
