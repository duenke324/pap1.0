// Ponto de entrada da aplicação
const fs = require('node:fs');
const path = require('node:path');
const { pastaBase } = require('./lib/recursos');
const { get, post, criarServidor, renovarSessao, terminarSessao, enviarFicheiro, guardarSessao } = require('./lib/servidor');
const { um, todos, executar, plataforma, escolasAtivas, CONFIG, pastaFotos } = require('./db');
const { verificarPassword, gerarHash, h, MAX_PASSWORD } = require('./lib/util');
const { paginaEntrada, mensagensFlash } = require('./vistas/layout');
const { semearSeVazia } = require('./seed');
const { correrNoContexto, escolaAtual, contextoAtual } = require('./lib/contexto');
const { resolverContextoGestao, contextoDaEscola, prepararTudo } = require('./lib/escolas');
const { manifesto, nomeCurto, enviarManifesto } = require('./lib/pwa');
const { ficheiroFotoEscola, urlFotoEscola } = require('./lib/foto-escola');
const { agendarCopias } = require('./lib/copias');
const { enviarEmail } = require('./lib/email');
const {
  chaveLogin,
  minutosBloqueado,
  registarFalha,
  limparFalhas,
  mensagemFalha,
  mensagemBloqueio,
  criarCodigo,
  verificarCodigo,
  mascararEmail,
  textoEmailCodigo,
  MINUTOS_CODIGO,
} = require('./lib/seguranca-login');

const PORTA = Number(process.env.PORT) || 3000;
const PASTA_PUBLICA = path.join(pastaBase(), 'public');
const PAGINA_INICIAL = {
  aluno: '/aluno',
  professor: '/professor/turmas',
  admin: '/admin',
  funcionario: '/funcionario',
  encarregado: '/encarregado',
};

// ---------- Páginas de erro ----------
const MENSAGENS_ERRO = {
  400: 'O endereço ou o pedido não é válido.',
  403: 'Não tem permissão para aceder a esta página.',
  404: 'A página que procura não existe.',
  413: 'O pedido é demasiado grande (a fotografia ou o justificativo pode ser demasiado pesado).',
  500: 'Ocorreu um erro inesperado. Tente novamente.',
};

async function paginaErro(req, res, estado) {
  const voltar = req.utilizador ? PAGINA_INICIAL[req.utilizador.papel] : '/login';
  // Tal como as respostas normais (res.html/res.redirecionar), guarda a sessão antes de responder
  // (ex.: uma mensagem flash escrita mesmo antes do erro não se perde). Se falhar, envia o erro à mesma.
  await guardarSessao(req, res).catch((erro) => console.error(erro));
  res.writeHead(estado, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(
    paginaEntrada(`Erro ${estado}`, {
      tituloPainel: `Erro ${estado}`,
      painel: `<p class="entrada-texto">${h(MENSAGENS_ERRO[estado] || 'Erro.')}</p>
        <a class="botao botao-bloco" href="${voltar}">Voltar ao início</a>`,
    })
  );
}

// ---------- Autenticação e autorização ----------
// Corre antes de todas as rotas: carrega o utilizador e verifica se pode aceder à área pedida
async function antesDaRota(req, res) {
  // Painel da plataforma: conta própria (o gestor), fora de qualquer escola
  if (/^\/plataforma(\/|$)/.test(req.caminho)) {
    const gestorId = req.sessao.dados.gestorId;
    if (gestorId) req.gestor = await plataforma.um('SELECT id, username, nome, email, deve_redefinir_password FROM gestores WHERE id = ?', gestorId);
    // (o manifesto do PWA tem de abrir sem sessão: o browser pede-o sem cookies)
    if (!req.gestor && !['/plataforma/login', '/plataforma/login/codigo', '/plataforma/manifest.webmanifest'].includes(req.caminho)) {
      res.redirecionar('/plataforma/login');
      return false;
    }
    return true;
  }
  // Escolha da escola: páginas públicas, sem conta
  if (/^\/(escolas|escola)(\/|$)/.test(req.caminho)) return true;

  const id = req.sessao.dados.utilizadorId;
  if (id) {
    req.utilizador = await um('SELECT id, username, nome, papel, deve_redefinir_password FROM utilizadores WHERE id = ?', id);
    if (!req.utilizador) await terminarSessao(req);
  }

  const ficheiroPwa = ['/manifest.webmanifest', '/sw.js', '/offline.html'].includes(req.caminho) || req.caminho.startsWith('/foto-escola/');
  // (a recuperação de palavra-passe tem de funcionar sem sessão: é para quem não consegue entrar)
  const publico = req.caminho === '/login' || req.caminho === '/login/codigo' || ficheiroPwa || /^\/recuperar-password(\/|$)/.test(req.caminho);
  if (!publico && !req.utilizador) {
    res.redirecionar('/login');
    return false;
  }

  // Palavra-passe atribuída pelo administrador (conta nova ou redefinida): tem de ser substituída antes de mais nada.
  // Os ficheiros do PWA ficam de fora: o browser não aceita um service worker que responda com um redirecionamento.
  if (req.utilizador?.deve_redefinir_password && !publico && !['/definir-password', '/logout'].includes(req.caminho)) {
    res.redirecionar('/definir-password');
    return false;
  }

  const area = req.caminho.split('/')[1];
  if (['aluno', 'professor', 'admin', 'funcionario', 'encarregado'].includes(area) && req.utilizador.papel !== area) {
    paginaErro(req, res, 403);
    return false;
  }

  if (req.utilizador?.papel === 'aluno') {
    req.aluno = await um(
      `SELECT a.*, t.nome AS turma, t.ano_letivo, t.curso, p.nome AS diretor, p.email AS diretor_email,
              t.delegado_id, t.subdelegado_id
         FROM alunos a
         LEFT JOIN turmas t ON t.id = a.turma_id
         LEFT JOIN professores p ON p.id = t.diretor_id
        WHERE a.utilizador_id = ?`,
      req.utilizador.id
    );
  } else if (req.utilizador?.papel === 'professor') {
    req.professor = await um('SELECT * FROM professores WHERE utilizador_id = ?', req.utilizador.id);
  } else if (req.utilizador?.papel === 'funcionario') {
    req.funcionario = await um('SELECT * FROM funcionarios WHERE utilizador_id = ?', req.utilizador.id);
  } else if (req.utilizador?.papel === 'encarregado') {
    req.encarregado = await um('SELECT * FROM encarregados WHERE utilizador_id = ?', req.utilizador.id);
  }
  return true;
}

// Três colunas por baixo do painel de entrada: o que é, primeiro acesso e ajuda
const informacaoLogin = () => `
  <div>
    <h2>${h(escolaAtual().nome)}</h2>
    <p>Esta é a plataforma de apoio a alunos, professores e encarregados de educação da escola. Permite:</p>
    <ul>
      <li>Consultar faltas, horários, sumários e testes;</li>
      <li>Consultar a avaliação por módulos;</li>
      <li>Registar aulas, sumários e faltas (professores);</li>
      <li>Enviar justificativos de faltas (encarregados de educação).</li>
    </ul>
  </div>
  <div>
    <h2>Primeiro acesso?</h2>
    <p>Se é a <strong>primeira vez</strong> que entra, use o número de processo e a palavra-passe temporária que a secretaria lhe entregou.
      Logo a seguir, a aplicação pede-lhe para escolher uma palavra-passe só sua.</p>
    <p>Os <strong>encarregados de educação</strong> entram com o código de acesso criado pela secretaria (por exemplo, EE2450).</p>
  </div>
  <div>
    <h2>Ajuda</h2>
    <p>Se se esqueceu da palavra-passe, use <a href="/recuperar-password">Esqueceu-se da palavra-passe?</a>:
      recebe por email uma ligação para escolher uma nova.</p>
    <p>Se não tiver email registado, ou precisar de outra ajuda, contacte a <strong>secretaria da escola</strong>.</p>
  </div>`;

async function paginaLogin(req, { username = '', erro = '' } = {}) {
  const variasEscolas = (await escolasAtivas()).length > 1;
  return paginaEntrada('Entrar', {
    tituloPainel: 'Bem-vindo',
    painel: `
      <p class="entrada-escola">${h(escolaAtual().nome)}</p>
      ${mensagensFlash(req.lerFlash())}
      ${erro ? `<div class="alerta alerta-erro" role="alert">${h(erro)}</div>` : ''}
      <form method="post" action="/login" class="entrada-form">
        <p class="entrada-rotulo">Alunos, professores, funcionários e encarregados de educação</p>
        <label>Número de processo ou código
          <input name="username" value="${h(username)}" autocomplete="username" required autofocus>
        </label>
        <label>Palavra-passe
          <input name="password" type="password" autocomplete="current-password" required>
        </label>
        <button class="botao botao-bloco">Entrar</button>
      </form>
      <hr class="entrada-linha">
      <p class="entrada-rotulo"><a class="entrada-ligacao" href="/recuperar-password">Esqueceu-se da palavra-passe?</a></p>
      <p class="entrada-texto">Enviamos uma ligação para o seu email (ou do encarregado de educação) para escolher uma nova.</p>
      ${variasEscolas ? '<p class="entrada-texto">Não é a sua escola? <a class="entrada-ligacao" href="/escolas">Mudar de escola</a></p>' : ''}`,
    informacao: informacaoLogin(),
  });
}

get('/login', async (req, res) => {
  if (req.utilizador) return res.redirecionar(PAGINA_INICIAL[req.utilizador.papel]);
  res.html(await paginaLogin(req));
});

post('/login', async (req, res) => {
  const username = String(req.corpo.username || '').trim();
  const password = String(req.corpo.password || '');
  // Conta bloqueada por várias palavras-passe erradas (ver lib/seguranca-login.js)
  const chave = chaveLogin(escolaAtual().id, username);
  const espera = await minutosBloqueado(chave, req);
  if (espera) return res.html(await paginaLogin(req, { username, erro: mensagemBloqueio(espera) }), 429);

  const utilizador = await um('SELECT * FROM utilizadores WHERE username = ?', username);
  const certa = await verificarPassword(password, utilizador?.password_hash);
  if (!utilizador || !certa) {
    return res.html(await paginaLogin(req, { username, erro: mensagemFalha(await registarFalha(chave, req)) }), 401);
  }
  await limparFalhas(chave);

  // Direção com email confirmado: falta o código enviado por email
  if (utilizador.papel === 'admin' && utilizador.email_codigo) {
    const { codigo, pendente } = criarCodigo({ utilizadorId: utilizador.id, email: utilizador.email_codigo });
    (await renovarSessao(req)).dados.codigoLogin = pendente;
    await enviarEmail({
      para: utilizador.email_codigo,
      assunto: `${escolaAtual().nome} — código para entrar: ${codigo}`,
      texto: textoEmailCodigo(codigo, { nome: utilizador.nome, escola: escolaAtual().nome }),
    });
    return res.redirecionar('/login/codigo');
  }
  (await renovarSessao(req)).dados.utilizadorId = utilizador.id;
  res.redirecionar(PAGINA_INICIAL[utilizador.papel]);
});

// Segundo passo do login da direção: o código de 6 algarismos enviado por email
function paginaCodigo(req, { erro = '' } = {}) {
  const pendente = req.sessao.dados.codigoLogin;
  return paginaEntrada('Código de entrada', {
    tituloPainel: 'Confirme que é você',
    painel: `
      <p class="entrada-texto">Enviámos um código de 6 algarismos para <strong>${h(mascararEmail(pendente.email))}</strong>.
        Escreva-o para entrar. É válido durante ${MINUTOS_CODIGO} minutos.</p>
      ${erro ? `<div class="alerta alerta-erro" role="alert">${h(erro)}</div>` : ''}
      <form method="post" action="/login/codigo" class="entrada-form">
        <label>Código
          <input name="codigo" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus>
        </label>
        <button class="botao botao-bloco">Entrar</button>
      </form>
      <hr class="entrada-linha">
      <p class="entrada-texto">Não recebeu? Veja na pasta de spam, ou <a class="entrada-ligacao" href="/login">volte a entrar</a> para receber outro.</p>`,
    informacao: informacaoLogin(),
  });
}

get('/login/codigo', (req, res) => {
  if (req.utilizador) return res.redirecionar(PAGINA_INICIAL[req.utilizador.papel]);
  if (!req.sessao.dados.codigoLogin) return res.redirecionar('/login');
  res.html(paginaCodigo(req));
});

post('/login/codigo', async (req, res) => {
  const pendente = req.sessao.dados.codigoLogin;
  if (!pendente) return res.redirecionar('/login');
  const resultado = verificarCodigo(pendente, req.corpo.codigo);
  if (resultado === 'errado') return res.html(paginaCodigo(req, { erro: 'Código errado. Confirme e tente outra vez.' }), 401);
  if (resultado === 'expirado') {
    delete req.sessao.dados.codigoLogin;
    req.flash('erro', 'O código expirou ou foi escrito errado demasiadas vezes. Entre outra vez para receber um código novo.');
    return res.redirecionar('/login');
  }
  const utilizador = await um('SELECT id, papel FROM utilizadores WHERE id = ?', pendente.utilizadorId);
  if (!utilizador) return res.redirecionar('/login');
  (await renovarSessao(req)).dados.utilizadorId = utilizador.id;
  res.redirecionar(PAGINA_INICIAL[utilizador.papel]);
});

post('/logout', async (req, res) => {
  await terminarSessao(req);
  // (o cookie de sessão é o desta escola: sid_epmontijo, sid_…)
  res.setHeader('Set-Cookie', `${contextoAtual()?.nomeCookie || 'sid'}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.redirecionar('/login');
});

// Primeiro acesso (ou palavra-passe redefinida pelo administrador): tem de escolher uma nova antes de continuar
function paginaDefinirPassword(req, { erro = '' } = {}) {
  return paginaEntrada('Definir palavra-passe', {
    tituloPainel: 'Escolha a sua palavra-passe',
    painel: `
      <p class="entrada-texto">É a primeira vez que entra, ou a sua palavra-passe foi redefinida pela secretaria. Escolha agora uma palavra-passe nova e só sua para continuar.</p>
      ${mensagensFlash(req.lerFlash())}
      ${erro ? `<div class="alerta alerta-erro" role="alert">${h(erro)}</div>` : ''}
      <form method="post" action="/definir-password" class="entrada-form">
        <label>Nova palavra-passe
          <input name="password" type="password" minlength="6" autocomplete="new-password" required autofocus>
          <small>Pelo menos 6 caracteres, diferente da atual.</small>
        </label>
        <label>Confirmar palavra-passe
          <input name="confirmar" type="password" minlength="6" autocomplete="new-password" required>
        </label>
        <button class="botao botao-bloco">Guardar e continuar</button>
      </form>
      <hr class="entrada-linha">
      <form method="post" action="/logout"><button class="entrada-sair">Sair</button></form>`,
  });
}

get('/definir-password', (req, res) => {
  if (!req.utilizador.deve_redefinir_password) return res.redirecionar(PAGINA_INICIAL[req.utilizador.papel]);
  res.html(paginaDefinirPassword(req));
});

post('/definir-password', async (req, res) => {
  if (!req.utilizador.deve_redefinir_password) return res.redirecionar(PAGINA_INICIAL[req.utilizador.papel]);
  const password = String(req.corpo.password || '');
  const confirmar = String(req.corpo.confirmar || '');

  let erro = '';
  if (password.length < 6) erro = 'A palavra-passe deve ter pelo menos 6 caracteres.';
  else if (password.length > MAX_PASSWORD) erro = `A palavra-passe não pode ter mais de ${MAX_PASSWORD} caracteres.`;
  else if (password !== confirmar) erro = 'As palavras-passe não coincidem.';
  else {
    // Não pode voltar a ficar com a palavra-passe temporária que lhe foi atribuída
    const atual = await um('SELECT password_hash FROM utilizadores WHERE id = ?', req.utilizador.id);
    if (await verificarPassword(password, atual.password_hash)) {
      erro = 'Escolha uma palavra-passe diferente da que lhe foi atribuída.';
    }
  }
  if (erro) return res.html(paginaDefinirPassword(req, { erro }), 422);

  await executar(
    'UPDATE utilizadores SET password_hash = ?, deve_redefinir_password = 0 WHERE id = ?',
    gerarHash(password),
    req.utilizador.id
  );
  req.flash('sucesso', 'Palavra-passe definida com sucesso.');
  res.redirecionar(PAGINA_INICIAL[req.utilizador.papel]);
});

get('/', (req, res) => res.redirecionar(PAGINA_INICIAL[req.utilizador.papel]));

// PWA: manifesto e service worker, acessíveis sem sessão (inclusive no ecrã de login).
// O service worker tem de ser servido na raiz do site (não em /static/) para o seu âmbito
// cobrir toda a aplicação, e nunca em cache, para as atualizações chegarem sem demora.
// Cada escola tem o seu manifesto (/epmontijo/manifest.webmanifest): a app instalada tem o nome da escola
// e abre nos endereços dela. Sem escola (ex.: a página de escolha da escola), é o manifesto geral.
get('/manifest.webmanifest', (req, res) => {
  const escola = escolaAtual();
  if (!escola.id) return enviarFicheiro(res, PASTA_PUBLICA, 'manifest.webmanifest', 300) || paginaErro(req, res, 404);
  enviarManifesto(
    res,
    manifesto({
      nome: escola.nome,
      nomeCurto: nomeCurto(escola.nome, escola.codigo),
      descricao: `Faltas, sumários, avaliação e horários — ${escola.nome}`,
      inicio: `/${escola.codigo}/`,
      icones: '/static/icons',
      foto: urlFotoEscola(escola) && { grande: urlFotoEscola(escola), pequena: urlFotoEscola(escola, 256) },
    })
  );
});
// Foto da escola (escolhida no painel da plataforma): pública, porque é o ícone da app e aparece no login
get('/foto-escola/:ficheiro', (req, res) => {
  const escola = escolaAtual();
  const m = /^(escola-[a-f0-9]{12})(-256)?\.png$/.exec(req.params.ficheiro);
  const ficheiro = m && m[1] === escola.foto && ficheiroFotoEscola(escola, m[2] ? 256 : 512);
  if (!ficheiro) return paginaErro(req, res, 404);
  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
  fs.createReadStream(ficheiro).pipe(res);
});
get('/plataforma/manifest.webmanifest', (req, res) =>
  enviarManifesto(
    res,
    manifesto({
      nome: 'Plataforma — Gestão Escolar',
      nomeCurto: 'Plataforma',
      descricao: 'Consola para criar e gerir as escolas',
      inicio: '/plataforma',
      icones: '/static/icons',
    })
  )
);
get('/sw.js', (req, res) => {
  if (!enviarFicheiro(res, PASTA_PUBLICA, 'sw.js', 0)) paginaErro(req, res, 404);
});
get('/offline.html', (req, res) => {
  if (!enviarFicheiro(res, PASTA_PUBLICA, 'offline.html', 3600)) paginaErro(req, res, 404);
});

// Fotografias dos alunos: só utilizadores autenticados.
// Um aluno só pode ver a sua própria fotografia; um encarregado, só as dos seus educandos.
get('/fotos/:ficheiro', async (req, res) => {
  const ficheiro = path.basename(req.params.ficheiro);
  // O pessoal não-docente não tem nenhuma página com fotografias de alunos
  if (req.utilizador.papel === 'funcionario') return paginaErro(req, res, 403);
  if (req.utilizador.papel === 'aluno' && req.aluno?.fotografia !== ficheiro) return paginaErro(req, res, 403);
  if (req.utilizador.papel === 'encarregado') {
    const educando = await um('SELECT 1 FROM alunos WHERE encarregado_id = ? AND fotografia = ?', req.encarregado?.id ?? 0, ficheiro);
    if (!educando) return paginaErro(req, res, 403);
  }
  if (!enviarFicheiro(res, pastaFotos(), ficheiro, 300)) paginaErro(req, res, 404);
});

// ---------- Painéis ----------
require('./rotas/aluno');
require('./rotas/professor');
require('./rotas/atas');
require('./rotas/avaliacao');
require('./rotas/admin');
require('./rotas/turmas');
require('./rotas/professores');
require('./rotas/funcionario');
require('./rotas/funcionarios');
require('./rotas/horarios');
require('./rotas/calendario');
require('./rotas/auditoria');
require('./rotas/encarregado');
require('./rotas/encarregados');
require('./rotas/justificativos');
require('./rotas/recuperacao');
require('./rotas/conta');
require('./rotas/plataforma');

// ---------- Arranque ----------
async function iniciar() {
  let escolas = [];
  try {
    escolas = await prepararTudo();
    // Dados de demonstração: só na primeira escola, e só se estiver vazia
    const primeira = escolas[0];
    if (primeira) await correrNoContexto(contextoDaEscola(primeira), semearSeVazia);
  } catch (erro) {
    console.error(`\nNão foi possível ligar ao MySQL em ${CONFIG.host}:${CONFIG.port} (utilizador "${CONFIG.user}").`);
    console.error('Confirme que o MySQL está ligado no painel do XAMPP.\n');
    console.error(erro.message);
    process.exit(1);
  }

  const servidor = criarServidor({
    pastaPublica: path.join(pastaBase(), 'public'),
    antesDaRota,
    paginaErro,
    resolverContexto: resolverContextoGestao,
  });
  servidor.on('error', (erro) => {
    if (erro.code === 'EADDRINUSE') {
      console.error(`\nA porta ${PORTA} já está a ser usada (provavelmente o servidor já está a correr noutro terminal).`);
      console.error('Feche o outro servidor (Ctrl + C) ou use outra porta, por exemplo:  set PORT=3001 && npm start\n');
    } else {
      console.error(erro);
    }
    process.exit(1);
  });
  servidor.listen(PORTA, () => {
    console.log(`Gestão Escolar a correr em http://localhost:${PORTA}  (${escolas.length} escola(s))`);
    console.log(`  MySQL: base de dados "${CONFIG.database}" (escolas separadas pelo escola_id)`);
    for (const e of escolas) console.log(`  ${e.ativa ? '' : '[inativa] '}${e.nome} → http://localhost:${PORTA}/${e.codigo}  (escola_id ${e.id})`);
    console.log(`  Painel da plataforma → http://localhost:${PORTA}/plataforma`);
    // Cópia de segurança da base de dados, uma vez por dia (data/copias/, ficam as últimas 7)
    agendarCopias();
  });
}

iniciar();
