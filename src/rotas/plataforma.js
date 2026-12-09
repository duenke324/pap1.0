// Painel da plataforma: só para o gestor (quem instala e vende a aplicação), fora de qualquer escola.
// Aqui criam-se as escolas: nome, domínio de email (o que vem depois do @) e nome da direção.
// Cada escola fica com a sua base de dados e com uma conta de administrador para a direção, que
// depois cria os alunos, professores, disciplinas e módulos no painel de administração da escola.
// O gestor vê também os alunos de cada escola por turma e pode gerar palavras-passe novas
// (de um aluno, de uma turma ou da escola toda) e exportá-las num ficheiro para as entregar.
// Tem um aspeto próprio, escuro, diferente do das escolas (public/plataforma.css).
//
// Inclui também as duas páginas públicas de escolha da escola:
//   /escolas          lista das escolas (aparece quando há mais do que uma e o browser ainda não escolheu)
//   /<codigo>/…       endereços de cada escola (/epmontijo/login); /escola/<codigo> continua a levar para lá
const fs = require('node:fs');
const { get, post, renovarSessao, terminarSessao, terminarSessoesGestor, acrescentarCookie } = require('../lib/servidor');
const { plataforma, escolasAtivas, escolaPorCodigo } = require('../db');
const { documento, paginaEntrada, mensagensFlash, icone, LOGO } = require('../vistas/layout');
const {
  COOKIE_ESCOLA,
  criarEscola,
  reporPasswordDirecao,
  normalizarDominio,
  DOMINIO_VALIDO,
  alunosPorTurma,
  gerarPasswordsAlunos,
} = require('../lib/escolas');
const { h, gerarHash, verificarPassword, formatarData, hoje, iniciais, MAX_PASSWORD } = require('../lib/util');
const { pdfPalavrasPasse } = require('../lib/pdf');
const { APP_URL } = require('../lib/email');
const { instaladorAtalho, pacoteServidor } = require('../lib/instaladores');
const { urlFotoEscola, validarFotoEscola, guardarFotoEscola } = require('../lib/foto-escola');
const { listarCopias, caminhoCopia, fazerCopia, COPIAS_GUARDADAS } = require('../lib/copias');
const seguranca = require('../lib/seguranca-login');
const { enviarEmail } = require('../lib/email');

// Endereço de entrada da escola, completo (ex.: http://localhost:3000/epmontijo)
const ligacaoDaEscolaPara = (escola) => `${APP_URL}/${escola.codigo}`;

// Endereço público da Conversas (a outra aplicação). Numa instalação real define-se CONVERSAS_URL,
// tal como APP_URL para a Gestão Escolar; por omissão, a porta da Conversas neste computador.
const CONVERSAS_URL = (process.env.CONVERSAS_URL || `http://localhost:${Number(process.env.TEAMS_PORT) || 3100}`).replace(/\/+$/, '');

// Os endereços de uma escola, para dar à escola: entrada da Gestão Escolar, Conversas e recuperação
function enderecosDaEscola(escola) {
  return [
    { nome: 'Gestão Escolar', descricao: 'entrada de alunos, professores, funcionários, encarregados e direção', url: `${APP_URL}/${escola.codigo}/login` },
    { nome: 'Conversas', descricao: 'canais por turma e mensagens privadas (professores e alunos)', url: `${CONVERSAS_URL}/${escola.codigo}/login` },
    { nome: 'Recuperar palavra-passe', descricao: 'para quem se esqueceu (recebe uma ligação por email)', url: `${APP_URL}/${escola.codigo}/recuperar-password` },
  ];
}

// Lista dos endereços com "Abrir" e "Copiar"; compacta = só o nome e o endereço (nos cartões da lista)
function listaEnderecos(escola, { compacta = false } = {}) {
  const linhas = enderecosDaEscola(escola).slice(0, compacta ? 2 : undefined);
  return `<ul class="pf-enderecos${compacta ? ' compacta' : ''}">${linhas
    .map(
      (l) => `<li>
        <div class="pf-endereco-texto">
          <strong>${h(l.nome)}</strong>${compacta ? '' : `<small>${h(l.descricao)}</small>`}
          <a href="${h(l.url)}" target="_blank" rel="noopener"><code>${h(l.url)}</code></a>
        </div>
        <button type="button" class="pf-copiar" data-copiar="${h(l.url)}" aria-label="Copiar o endereço da ${h(l.nome)}">Copiar</button>
      </li>`
    )
    .join('')}</ul>`;
}

// ---------- Escolha da escola (público) ----------
get('/escolas', async (req, res) => {
  const escolas = await escolasAtivas();
  res.html(
    paginaEntrada('Escolher escola', {
      tituloPainel: 'A sua escola',
      painel: escolas.length
        ? `<p class="entrada-texto">Escolha a sua escola para entrar. Este browser fica a lembrar-se da escolha.</p>
           <div class="entrada-form">${escolas
             .map((e) => `<a class="botao botao-bloco" href="/${h(e.codigo)}/login">${h(e.nome)}</a>`)
             .join('')}</div>`
        : '<p class="entrada-texto">Ainda não há nenhuma escola a usar a plataforma.</p>',
    })
  );
});

// Só aceita destinos dentro do próprio site ("/login", "/recuperar-password/..."), nunca outro endereço
function destinoInterno(ir) {
  const destino = String(ir || '');
  return /^\/(?!\/)[\w\-./]*$/.test(destino) ? destino : '/login';
}

// Endereço de entrada antigo (/escola/epmontijo?ir=…): leva para os endereços novos da escola (/epmontijo/…)
get('/escola/:codigo', async (req, res) => {
  const escola = await escolaPorCodigo(req.params.codigo);
  if (!escola) return res.redirecionar('/escolas');
  acrescentarCookie(res, `${COOKIE_ESCOLA}_sid=${encodeURIComponent(escola.codigo)}; SameSite=Lax; Path=/; Max-Age=31536000`);
  res.redirecionar(`/${escola.codigo}${destinoInterno(req.query.ir)}`);
});

// ---------- Estrutura das páginas do painel ----------
const ICONES_PF = {
  escolas: '<path d="M3 21h18M5 21V9l7-5 7 5v12"/><path d="M9.5 21v-6h5v6M9 11h.01M15 11h.01"/>',
  alunos: '<circle cx="9" cy="9" r="3.2"/><circle cx="16.5" cy="10.3" r="2.6"/><path d="M3.3 19c.5-3.2 2.8-5 5.7-5s5.2 1.8 5.7 5"/><path d="M15.3 14.4c2 .3 3.5 1.8 3.9 4.6"/>',
  chave: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 7l2 2M14 9l2 2"/>',
  descarregar: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  mais: '<path d="M12 5v14M5 12h14"/>',
  seta: '<path d="M15 6l-6 6 6 6"/>',
  lupa: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
};
const iconePf = (nome) => `<svg class="pf-icone" viewBox="0 0 24 24" aria-hidden="true">${ICONES_PF[nome] || ''}</svg>`;

// PWA do painel da plataforma: instala-se à parte das escolas (ver /plataforma/manifest.webmanifest)
const MANIFESTO_PLATAFORMA = { manifesto: '/plataforma/manifest.webmanifest', nomeApp: 'Plataforma' };

function paginaPlataforma(req, titulo, conteudo, { ativo = 'escolas' } = {}) {
  return documento(
    `${titulo} · Plataforma`,
    `<header class="pf-topo">
      <a class="pf-marca" href="/plataforma">${LOGO}<span><strong>Plataforma</strong><small>Consola das escolas</small></span></a>
      <nav class="pf-nav" aria-label="Painel da plataforma">
        ${[
          ['escolas', '/plataforma', 'escolas', 'Escolas'],
          ['nova', '/plataforma/nova', 'mais', 'Nova escola'],
          ['conta', '/plataforma/conta', 'chave', 'Conta'],
        ]
          .map(([chave, href, ic, texto]) => `<a href="${href}" class="${ativo === chave ? 'ativo' : ''}"${ativo === chave ? ' aria-current="page"' : ''}>${iconePf(ic)}<span>${texto}</span></a>`)
          .join('')}
      </nav>
      <div class="pf-conta">
        ${req.gestor ? `<span class="pf-iniciais" aria-hidden="true">${h(iniciais(req.gestor.nome))}</span><span class="pf-conta-nome"><strong>${h(req.gestor.nome)}</strong><small>Gestor da plataforma</small></span>` : ''}
        ${req.gestor ? `<form method="post" action="/plataforma/logout"><button class="pf-sair" title="Terminar sessão" aria-label="Terminar sessão">${icone('sair')}</button></form>` : ''}
      </div>
    </header>
    <main class="pf-conteudo" id="conteudo-principal" tabindex="-1">
      ${mensagensFlash(req.lerFlash())}
      ${conteudo}
    </main>`,
    'plataforma',
    ['plataforma.css'],
    MANIFESTO_PLATAFORMA
  );
}

// ---------- Entrar e sair ----------
function paginaLoginPlataforma(req, { username = '', erro = '', codigo = null } = {}) {
  return documento(
    'Entrar · Plataforma',
    `<main class="pf-entrada">
      <div class="pf-entrada-cartao">
        <div class="pf-marca">${LOGO}<span><strong>Plataforma</strong><small>Consola das escolas</small></span></div>
        <h1>Entrar</h1>
        <p class="pf-suave">Área reservada ao gestor da plataforma, para criar e gerir as escolas.</p>
        ${mensagensFlash(req.lerFlash())}
        ${erro ? `<div class="alerta alerta-erro" role="alert">${h(erro)}</div>` : ''}
        ${
          codigo
            ? `<form method="post" action="/plataforma/login/codigo" class="pf-form">
                <p class="pf-suave">Enviámos um código de 6 algarismos para <strong>${h(seguranca.mascararEmail(codigo.email))}</strong>
                  (válido ${seguranca.MINUTOS_CODIGO} minutos).</p>
                <label>Código <input name="codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required autofocus></label>
                <button class="pf-botao pf-botao-bloco">Entrar</button>
                <a class="pf-suave pf-pequeno" href="/plataforma/login?novo=1">Não recebeu? Entrar outra vez</a>
              </form>`
            : ''
        }
        <form method="post" action="/plataforma/login" class="pf-form"${codigo ? ' hidden' : ''}>
          <label>Utilizador
            <input name="username" value="${h(username)}" autocomplete="username" required autofocus>
          </label>
          <label>Palavra-passe
            <input name="password" type="password" autocomplete="current-password" required>
          </label>
          <button class="pf-botao pf-botao-bloco">Entrar</button>
        </form>
      </div>
    </main>`,
    'plataforma',
    ['plataforma.css'],
    MANIFESTO_PLATAFORMA
  );
}

get('/plataforma/login', (req, res) => {
  if (req.gestor) return res.redirecionar('/plataforma');
  if (req.query.novo) delete req.sessao.dados.codigoGestor;
  res.html(paginaLoginPlataforma(req, { codigo: req.sessao.dados.codigoGestor }));
});

// Segundo passo, quando o gestor tem email confirmado: o código enviado por email
post('/plataforma/login/codigo', async (req, res) => {
  const pendente = req.sessao.dados.codigoGestor;
  if (!pendente) return res.redirecionar('/plataforma/login');
  const resultado = seguranca.verificarCodigo(pendente, req.corpo.codigo);
  if (resultado === 'errado') return res.html(paginaLoginPlataforma(req, { codigo: pendente, erro: 'Código errado. Confirme e tente outra vez.' }), 401);
  delete req.sessao.dados.codigoGestor;
  if (resultado === 'expirado') {
    req.flash('erro', 'O código expirou ou foi escrito errado demasiadas vezes. Entre outra vez para receber um código novo.');
    return res.redirecionar('/plataforma/login');
  }
  (await renovarSessao(req)).dados.gestorId = pendente.gestorId;
  res.redirecionar('/plataforma');
});

post('/plataforma/login', async (req, res) => {
  const username = String(req.corpo.username || '').trim();
  const chave = seguranca.chaveLogin('plataforma', username);
  const espera = await seguranca.minutosBloqueado(chave, req);
  if (espera) return res.html(paginaLoginPlataforma(req, { username, erro: seguranca.mensagemBloqueio(espera) }), 429);
  const gestor = await plataforma.um('SELECT * FROM gestores WHERE username = ?', username);
  const certa = await verificarPassword(String(req.corpo.password || ''), gestor?.password_hash);
  if (!gestor || !certa) {
    return res.html(paginaLoginPlataforma(req, { username, erro: seguranca.mensagemFalha(await seguranca.registarFalha(chave, req)) }), 401);
  }
  await seguranca.limparFalhas(chave);
  if (gestor.email) {
    const { codigo, pendente } = seguranca.criarCodigo({ gestorId: gestor.id, email: gestor.email });
    (await renovarSessao(req)).dados.codigoGestor = pendente;
    await enviarEmail({
      para: gestor.email,
      assunto: `Plataforma — código para entrar: ${codigo}`,
      texto: seguranca.textoEmailCodigo(codigo, { nome: gestor.nome, escola: 'a plataforma das escolas' }),
    });
    return res.redirecionar('/plataforma/login');
  }
  (await renovarSessao(req)).dados.gestorId = gestor.id;
  res.redirecionar('/plataforma');
});

post('/plataforma/logout', async (req, res) => {
  await terminarSessao(req);
  res.setHeader('Set-Cookie', 'sid_plataforma=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.redirecionar('/plataforma/login');
});

// ---------- Visão geral: as escolas ----------
// Números de cada escola (contados nas tabelas tb_…, pelo escola_id)
async function resumoDaEscola(escola) {
  try {
    return await plataforma.um(
      `SELECT (SELECT COUNT(*) FROM tb_alunos WHERE escola_id = ?) AS alunos,
              (SELECT COUNT(*) FROM tb_professores WHERE escola_id = ?) AS professores,
              (SELECT COUNT(*) FROM tb_turmas WHERE escola_id = ?) AS turmas`,
      escola.id,
      escola.id,
      escola.id
    );
  } catch {
    return null;
  }
}

const cartaoPassword = (obrigatorio) => `
  <section class="pf-cartao${obrigatorio ? ' pf-cartao-alerta' : ''}">
    <h2>${iconePf('chave')} ${obrigatorio ? 'Escolha a sua palavra-passe' : 'A minha palavra-passe'}</h2>
    ${obrigatorio ? '<p class="pf-suave">Está a usar a palavra-passe inicial. Escolha uma só sua antes de continuar.</p>' : ''}
    <form method="post" action="/plataforma/password" class="pf-form">
      <label>Palavra-passe atual <input name="atual" type="password" autocomplete="current-password" required></label>
      <label>Nova palavra-passe <input name="nova" type="password" minlength="8" autocomplete="new-password" required></label>
      <label>Confirmar <input name="confirmar" type="password" minlength="8" autocomplete="new-password" required></label>
      <button class="pf-botao${obrigatorio ? '' : ' pf-botao-sec'}">Guardar</button>
    </form>
  </section>`;

// Logótipo da escola (se tiver) ou as iniciais do nome
const siglaOuFoto = (e, classe = 'pf-escola-sigla') =>
  urlFotoEscola(e)
    ? `<img class="${classe} pf-escola-foto" src="${h(urlFotoEscola(e, 256))}" alt="" width="44" height="44">`
    : `<span class="${classe}" aria-hidden="true">${h(iniciais(e.nome))}</span>`;

// Campo para escolher o logótipo: o browser encaixa-o num quadrado branco e prepara os PNG (ver public/app.js,
// data-foto-escola). Ao criar a escola é obrigatório (obrigatorio = true); depois só se pode trocar.
function campoFotoEscola(escola = null, { obrigatorio = false } = {}) {
  return `<div class="pf-campo-foto" data-foto-escola>
      <span class="pf-campo-foto-titulo">Logótipo da escola <small>(${obrigatorio ? 'obrigatório' : 'para trocar, escolha outro'} · JPG, PNG ou WEBP)</small></span>
      <div class="pf-campo-foto-linha">
        <span class="pf-foto-previa" data-previa-foto>${escola ? siglaOuFoto(escola, 'pf-foto-grande') : '<span class="pf-foto-grande pf-foto-vazia" aria-hidden="true">?</span>'}</span>
        <span class="pf-campo-foto-acoes">
          <label class="pf-botao pf-botao-sec pf-botao-ficheiro">Escolher imagem
            <input type="file" accept="image/jpeg,image/png,image/webp" data-ficheiro-foto-escola${obrigatorio ? ' required' : ''}></label>
          <small class="pf-suave">Aparece no lugar do símbolo da Gestão Escolar: na entrada, no menu, no separador do browser,
            na app instalada, nas atas e nos instaladores.</small>
        </span>
      </div>
      <input type="hidden" name="foto_grande" data-foto-grande>
      <input type="hidden" name="foto_pequena" data-foto-pequena>
    </div>`;
}

function cartaoEscola(e) {
  const base = `/plataforma/escolas/${e.id}`;
  const r = e.resumo;
  return `<article class="pf-escola${e.ativa ? '' : ' inativa'}">
    <header class="pf-escola-topo">
      ${siglaOuFoto(e)}
      <div class="pf-escola-nome">
        <h3>${h(e.nome)}</h3>
        <p><code>@${h(e.dominio_email)}</code> · <a href="/${h(e.codigo)}/login">/${h(e.codigo)}</a></p>
      </div>
      ${e.ativa ? '<span class="pf-estado ok">Ativa</span>' : '<span class="pf-estado aviso">Inativa</span>'}
    </header>
    ${
      r
        ? `<dl class="pf-numeros">
            <div><dt>Alunos</dt><dd>${r.alunos}</dd></div>
            <div><dt>Professores</dt><dd>${r.professores}</dd></div>
            <div><dt>Turmas</dt><dd>${r.turmas}</dd></div>
          </dl>`
        : '<p class="pf-estado perigo">Base de dados em falta</p>'
    }
    <dl class="pf-detalhes">
      <div><dt>Direção</dt><dd>${h(e.direcao_nome || '—')}</dd></div>
      <div><dt>Criada em</dt><dd>${h(formatarData(e.criado_em))}</dd></div>
    </dl>
    ${listaEnderecos(e, { compacta: true })}
    <div class="pf-escola-acoes">
      <a class="pf-botao" href="${base}">${iconePf('alunos')}<span>Ver alunos</span></a>
      ${e.ativa ? `<a class="pf-botao pf-botao-sec" href="/${h(e.codigo)}/login" target="_blank" rel="noopener">Abrir escola</a>` : ''}
    </div>
    <a class="pf-botao pf-botao-sec pf-botao-bloco" href="${base}/instalador/atalho" download>${iconePf('descarregar')}<span>Descarregar a app da escola</span></a>
    <a class="pf-botao-texto" href="${base}#instaladores">Outros instaladores (servidor completo)</a>
    <details class="pf-editar">
      <summary>Mais ações</summary>
      <div class="pf-mais">
        <form method="post" action="${base}/editar" class="pf-form">
          <label>Nome da escola <input name="nome" maxlength="120" value="${h(e.nome)}" required></label>
          <label>Domínio de email <input name="dominio" maxlength="120" value="${h(e.dominio_email)}" required></label>
          <label>Nome da direção <input name="direcao" maxlength="120" value="${h(e.direcao_nome || '')}"></label>
          <button class="pf-botao pf-botao-sec">Guardar alterações</button>
          <p class="pf-suave pf-pequeno">Mudar o domínio não altera os emails que já foram criados; vale para os próximos.</p>
        </form>
        <div class="pf-mais-linha">
          <form method="post" action="${base}/password" data-confirmar="Gerar uma palavra-passe nova para a direção de ${h(e.nome)}? A atual deixa de funcionar.">
            <button class="pf-botao-texto">${iconePf('chave')}<span>Repor palavra-passe da direção</span></button></form>
          <form method="post" action="${base}/${e.ativa ? 'desativar' : 'ativar'}"${e.ativa ? ` data-confirmar="Desativar ${h(e.nome)}? Ninguém dessa escola consegue entrar até a voltar a ativar. Os dados ficam guardados."` : ''}>
            <button class="pf-botao-texto${e.ativa ? ' perigo' : ''}">${e.ativa ? 'Desativar escola' : 'Ativar escola'}</button></form>
        </div>
      </div>
    </details>
  </article>`;
}

get('/plataforma', async (req, res) => {
  if (req.gestor.deve_redefinir_password) {
    return res.html(paginaPlataforma(req, 'Escolas', `<div class="pf-estreito">${cartaoPassword(true)}</div>`));
  }

  const escolas = await plataforma.todos('SELECT * FROM escolas ORDER BY ativa DESC, nome');
  for (const e of escolas) e.resumo = await resumoDaEscola(e);
  const soma = (campo) => escolas.reduce((s, e) => s + Number(e.resumo?.[campo] || 0), 0);
  // Pesquisa por nome, domínio ou código (os totais de cima são sempre de todas as escolas)
  const pesquisa = String(req.query.q || '').trim().slice(0, 60);
  const alvo = pesquisa.toLowerCase();
  const visiveis = escolas.filter((e) => !alvo || [e.nome, e.dominio_email, e.codigo].some((v) => String(v).toLowerCase().includes(alvo)));
  const ativas = visiveis.filter((e) => e.ativa);
  const inativas = visiveis.filter((e) => !e.ativa);

  const conteudo = `
    <section class="pf-cabeca">
      <div>
        <p class="pf-sobre">Visão geral</p>
        <h1>Escolas</h1>
        <p class="pf-suave">Cada escola tem os seus dados (separados das outras), o seu endereço (/código), o seu domínio de email e o seu logótipo.</p>
      </div>
      <a class="pf-botao" href="/plataforma/nova">${iconePf('mais')}<span>Nova escola</span></a>
    </section>
    <section class="pf-kpis" aria-label="Totais">
      <div class="pf-kpi"><span>Escolas</span><strong>${escolas.length}</strong><small>${escolas.filter((e) => e.ativa).length} ativas</small></div>
      <div class="pf-kpi"><span>Alunos</span><strong>${soma('alunos')}</strong><small>em todas as escolas</small></div>
      <div class="pf-kpi"><span>Professores</span><strong>${soma('professores')}</strong><small>em todas as escolas</small></div>
      <div class="pf-kpi"><span>Turmas</span><strong>${soma('turmas')}</strong><small>em todas as escolas</small></div>
    </section>
    <form method="get" class="pf-pesquisa" role="search">
      ${iconePf('lupa')}
      <input type="search" name="q" value="${h(pesquisa)}" placeholder="Procurar escola por nome, domínio ou código" aria-label="Procurar escola">
      ${pesquisa ? '<a class="pf-botao-texto" href="/plataforma">Limpar</a>' : ''}
    </form>
    ${
      !escolas.length
        ? '<p class="pf-vazio">Ainda não há escolas. <a href="/plataforma/nova">Crie a primeira</a>.</p>'
        : !visiveis.length
          ? '<p class="pf-vazio">Nenhuma escola encontrada.</p>'
          : `${ativas.length ? `<h2 class="pf-titulo-seccao">Ativas <span class="pf-contagem">${ativas.length}</span></h2>
               <section class="pf-escolas" aria-label="Escolas ativas">${ativas.map(cartaoEscola).join('')}</section>` : ''}
             ${inativas.length ? `<h2 class="pf-titulo-seccao">Inativas <span class="pf-contagem">${inativas.length}</span></h2>
               <section class="pf-escolas" aria-label="Escolas inativas">${inativas.map(cartaoEscola).join('')}</section>` : ''}`
    }`;
  res.html(paginaPlataforma(req, 'Escolas', conteudo));
});

// ---------- Nova escola (página própria) ----------
get('/plataforma/nova', (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const conteudo = `
    <section class="pf-cabeca">
      <div>
        <p class="pf-sobre">Escolas</p>
        <h1>Nova escola</h1>
        <p class="pf-suave">Três dados e o logótipo, e a escola fica pronta a usar.</p>
      </div>
    </section>
    <div class="pf-duas-colunas">
      <section class="pf-cartao">
        <form method="post" action="/plataforma/escolas" class="pf-form">
          <label>Nome da escola
            <input name="nome" maxlength="120" placeholder="Ex.: Escola Secundária de Alcochete" required autofocus></label>
          <label>Domínio de email <small>(o que vem depois do @)</small>
            <input name="dominio" maxlength="120" placeholder="Ex.: esalcochete.edu.pt" required></label>
          <label>Nome da direção <small>(quem vai administrar a escola)</small>
            <input name="direcao" maxlength="120" placeholder="Ex.: Direção ou Maria Silva" required></label>
          ${campoFotoEscola(null, { obrigatorio: true })}
          <button class="pf-botao pf-botao-bloco">Criar escola</button>
        </form>
      </section>
      <section class="pf-cartao pf-cartao-suave">
        <h2>O que acontece ao criar</h2>
        <ol class="pf-passos">
          <li>A escola fica <strong>separada das outras</strong> na base de dados: só vê os seus dados.</li>
          <li>A escola fica com o seu <strong>endereço</strong>, feito a partir do domínio (ex.: <code>/esalcochete</code>).</li>
          <li>É criada a <strong>conta da direção</strong> (utilizador <code>direcao</code>), com uma palavra-passe temporária mostrada uma só vez.</li>
          <li>O <strong>logótipo da escola</strong> passa a aparecer no lugar do símbolo da Gestão Escolar (entrada, menu, app instalada, atas).</li>
          <li>Ficam logo prontos os <strong>instaladores da escola</strong> (atalho de app e servidor completo), com o logótipo como ícone.</li>
          <li>A direção entra e cria as turmas, alunos, professores, disciplinas e módulos.</li>
        </ol>
      </section>
    </div>`;
  res.html(paginaPlataforma(req, 'Nova escola', conteudo, { ativo: 'nova' }));
});

// ---------- A minha conta ----------
get('/plataforma/conta', (req, res) => {
  if (req.gestor.deve_redefinir_password) return res.redirecionar('/plataforma');
  const conteudo = `
    <section class="pf-cabeca">
      <div>
        <p class="pf-sobre">Conta</p>
        <h1>${h(req.gestor.nome)}</h1>
        <p class="pf-suave">Utilizador <code>${h(req.gestor.username)}</code> · gestor da plataforma</p>
      </div>
    </section>
    <div class="pf-estreito-esq">${cartaoPassword(false)}${cartaoCodigoEmail(req)}${cartaoCopias()}</div>`;
  res.html(paginaPlataforma(req, 'Conta', conteudo, { ativo: 'conta' }));
});

// ---------- Código de entrada por email (ver src/lib/seguranca-login.js) ----------
// O email só fica guardado depois de confirmado com um código enviado para lá.
function cartaoCodigoEmail(req) {
  const pendente = req.sessao.dados.confirmarEmailGestor;
  const email = req.gestor.email;
  return `<section class="pf-cartao">
    <h2>${iconePf('chave')} Código de entrada por email</h2>
    <p class="pf-suave">${
      email
        ? `Ligado: ao entrar, além da palavra-passe é pedido um código enviado para <strong>${h(email)}</strong>.`
        : 'Desligado. Com um email confirmado, cada entrada pede também um código enviado para lá.'
    } Em todas as contas, ${seguranca.MAX_FALHAS} palavras-passe erradas seguidas bloqueiam a conta durante ${seguranca.MINUTOS_BLOQUEIO} minutos.</p>
    ${
      pendente
        ? `<form method="post" action="/plataforma/conta/email/confirmar" class="pf-form">
            <p class="pf-suave">Enviámos um código para <strong>${h(pendente.email)}</strong>. Escreva-o para confirmar.</p>
            <label>Código <input name="codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label>
            <button class="pf-botao">Confirmar</button>
            <button class="pf-botao pf-botao-sec" name="cancelar" value="1" formnovalidate>Cancelar</button>
          </form>`
        : `<form method="post" action="/plataforma/conta/email" class="pf-form">
            <label>${email ? 'Mudar para outro email' : 'Email'} <input name="email" type="email" maxlength="120" required></label>
            <button class="pf-botao pf-botao-sec">Enviar código de confirmação</button>
          </form>
          ${
            email
              ? `<form method="post" action="/plataforma/conta/email/desligar" class="pf-form">
                  <label>Palavra-passe (para confirmar) <input name="password" type="password" autocomplete="current-password" maxlength="128" required></label>
                  <button class="pf-botao pf-botao-sec">Desligar o código de entrada</button></form>`
              : ''
          }`
    }
  </section>`;
}

post('/plataforma/conta/email', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const email = String(req.corpo.email || '').trim().toLowerCase();
  if (!seguranca.emailValido(email)) {
    req.flash('erro', 'Escreva um email válido.');
    return res.redirecionar('/plataforma/conta');
  }
  const { codigo, pendente } = seguranca.criarCodigo({ email });
  req.sessao.dados.confirmarEmailGestor = pendente;
  await enviarEmail({
    para: email,
    assunto: `Plataforma — código de confirmação: ${codigo}`,
    texto: seguranca.textoEmailCodigo(codigo, { nome: req.gestor.nome, para: 'confirmar', escola: 'a plataforma das escolas' }),
  });
  res.redirecionar('/plataforma/conta');
});

post('/plataforma/conta/email/confirmar', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const pendente = req.sessao.dados.confirmarEmailGestor;
  if (!pendente || req.corpo.cancelar) {
    delete req.sessao.dados.confirmarEmailGestor;
    return res.redirecionar('/plataforma/conta');
  }
  const resultado = seguranca.verificarCodigo(pendente, req.corpo.codigo);
  if (resultado === 'errado') {
    req.flash('erro', 'Código errado. Confirme e tente outra vez.');
    return res.redirecionar('/plataforma/conta');
  }
  delete req.sessao.dados.confirmarEmailGestor;
  if (resultado === 'expirado') {
    req.flash('erro', 'O código expirou ou foi escrito errado demasiadas vezes. Peça outro.');
  } else {
    await plataforma.executar('UPDATE gestores SET email = ? WHERE id = ?', pendente.email, req.gestor.id);
    req.flash('sucesso', 'Email confirmado. A partir de agora, ao entrar, é pedido um código enviado para este email.');
  }
  res.redirecionar('/plataforma/conta');
});

post('/plataforma/conta/email/desligar', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const gestor = await plataforma.um('SELECT password_hash FROM gestores WHERE id = ?', req.gestor.id);
  if (!(await verificarPassword(String(req.corpo.password || ''), gestor?.password_hash))) {
    await seguranca.registarFalha(seguranca.chaveLogin('plataforma', req.gestor.username), req);
    req.flash('erro', 'A palavra-passe não está certa. O código de entrada continua ligado.');
    return res.redirecionar('/plataforma/conta');
  }
  await plataforma.executar('UPDATE gestores SET email = NULL WHERE id = ?', req.gestor.id);
  req.flash('sucesso', 'Código de entrada desligado.');
  res.redirecionar('/plataforma/conta');
});

// ---------- Cópias de segurança da base de dados (ver src/lib/copias.js) ----------
function cartaoCopias() {
  const copias = listarCopias();
  const tamanho = (b) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);
  return `<section class="pf-cartao">
    <h2>${iconePf('descarregar')} Cópias de segurança</h2>
    <p class="pf-suave pf-pequeno">Todos os dias a aplicação guarda sozinha uma cópia da base de dados (todas as escolas) em
      <code>data/copias/</code>. Ficam as últimas ${COPIAS_GUARDADAS}. Para restaurar: pare os servidores e use
      <code>npm run restaurar -- &lt;ficheiro&gt;</code>.</p>
    ${
      copias.length
        ? `<div class="pf-tabela-scroll"><table class="pf-tabela">
            <thead><tr><th>Cópia</th><th>Tamanho</th><th></th></tr></thead>
            <tbody>${copias
              .map(
                (c) => `<tr><td>${h(c.criada_em.toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' }))} <small class="pf-suave">${h(c.nome)}</small></td><td>${tamanho(c.tamanho)}</td>
                  <td><a href="/plataforma/copias/${encodeURIComponent(c.nome)}" download>Descarregar</a></td></tr>`
              )
              .join('')}</tbody></table></div>`
        : '<p class="pf-vazio">Ainda não há cópias.</p>'
    }
    <form method="post" action="/plataforma/copias" class="pf-form"><button class="pf-botao pf-botao-sec">Fazer uma cópia agora</button></form>
  </section>`;
}

post('/plataforma/copias', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  try {
    const nome = await fazerCopia();
    req.flash('sucesso', `Cópia de segurança feita: ${nome}.`);
  } catch (erro) {
    req.flash('erro', `Não foi possível fazer a cópia: ${erro.message}`);
  }
  res.redirecionar('/plataforma/conta');
});

get('/plataforma/copias/:nome', (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const ficheiro = caminhoCopia(req.params.nome);
  if (!ficheiro) return res.redirecionar('/plataforma/conta');
  enviarDescarga(res, { nome: req.params.nome, dados: fs.readFileSync(ficheiro) }, 'application/sql; charset=utf-8');
});

// Enquanto a palavra-passe inicial não for trocada, só se pode trocá-la
function exigirPasswordPropria(req, res) {
  if (!req.gestor.deve_redefinir_password) return false;
  res.redirecionar('/plataforma');
  return true;
}

post('/plataforma/escolas', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const logotipo = { grande: req.corpo.foto_grande, pequena: req.corpo.foto_pequena };
  try {
    validarFotoEscola(logotipo);
  } catch (erro) {
    req.flash('erro', erro.message);
    return res.redirecionar('/plataforma/nova');
  }
  const r = await criarEscola({ nome: req.corpo.nome, dominio: req.corpo.dominio, direcao: req.corpo.direcao });
  if (r.erro) {
    req.flash('erro', r.erro);
    return res.redirecionar('/plataforma/nova');
  } else {
    req.flash(
      'sucesso',
      `Escola "${r.escola.nome}" criada. Conta da direção: ${r.username} · Palavra-passe temporária: ${r.password} (anote-a agora — não vai voltar a ser mostrada). O instalador da escola está logo em baixo.`
    );
    try {
      await guardarFotoEscola(await carregarEscola(r.escola.id), logotipo);
    } catch (erro) {
      req.flash('erro', `A escola foi criada, mas o logótipo não ficou guardado: ${erro.message} Escolha-o outra vez em baixo.`);
    }
    // Segue para a página da escola, com os instaladores logo em cima
    return res.redirecionar(`/plataforma/escolas/${r.escola.id}?criada=1`);
  }
});

const carregarEscola = (id) => plataforma.um('SELECT * FROM escolas WHERE id = ?', id);

post('/plataforma/escolas/:id/foto', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const escola = await carregarEscola(req.params.id);
  if (!escola) return res.redirecionar('/plataforma');
  try {
    // O logótipo é obrigatório: só se troca por outro, não se remove
    if (req.corpo.foto_grande) {
      await guardarFotoEscola(escola, { grande: req.corpo.foto_grande, pequena: req.corpo.foto_pequena });
      req.flash('sucesso', `Logótipo de "${escola.nome}" guardado. Descarregue outra vez o instalador para ter o ícone novo.`);
    } else {
      req.flash('erro', 'Escolha primeiro o logótipo.');
    }
  } catch (erro) {
    req.flash('erro', erro.message);
  }
  res.redirecionar(`/plataforma/escolas/${escola.id}`);
});

post('/plataforma/escolas/:id/editar', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const escola = await carregarEscola(req.params.id);
  if (!escola) return res.redirecionar('/plataforma');
  const nome = String(req.corpo.nome || '').trim().slice(0, 120);
  const dominio = normalizarDominio(req.corpo.dominio);
  const direcao = String(req.corpo.direcao || '').trim().slice(0, 120);

  if (!nome) req.flash('erro', 'Indique o nome da escola.');
  else if (!DOMINIO_VALIDO.test(dominio)) req.flash('erro', 'O domínio de email não é válido (exemplo: escola.edu.pt).');
  else if (await plataforma.um('SELECT 1 FROM escolas WHERE dominio_email = ? AND id <> ?', dominio, escola.id)) {
    req.flash('erro', `Já existe outra escola com o domínio @${dominio}.`);
  } else {
    await plataforma.executar('UPDATE escolas SET nome = ?, dominio_email = ?, direcao_nome = ? WHERE id = ?', nome, dominio, direcao || null, escola.id);
    req.flash('sucesso', `Dados de "${nome}" guardados.`);
  }
  res.redirecionar('/plataforma');
});

for (const [acao, ativa] of [['ativar', 1], ['desativar', 0]]) {
  post(`/plataforma/escolas/:id/${acao}`, async (req, res) => {
    if (exigirPasswordPropria(req, res)) return;
    const escola = await carregarEscola(req.params.id);
    if (escola) {
      await plataforma.executar('UPDATE escolas SET ativa = ? WHERE id = ?', ativa, escola.id);
      req.flash('sucesso', `"${escola.nome}" ${ativa ? 'ativada' : 'desativada'}.`);
    }
    res.redirecionar('/plataforma');
  });
}

post('/plataforma/escolas/:id/password', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const escola = await carregarEscola(req.params.id);
  if (!escola) return res.redirecionar('/plataforma');
  const r = await reporPasswordDirecao(escola).catch(() => null);
  if (!r) req.flash('erro', `Não foi possível repor a palavra-passe: "${escola.nome}" não tem conta de administrador.`);
  else {
    req.flash('sucesso', `Direção de "${escola.nome}": conta ${r.username} · nova palavra-passe temporária: ${r.password} (anote-a agora — não vai voltar a ser mostrada).`);
  }
  res.redirecionar('/plataforma');
});

post('/plataforma/password', async (req, res) => {
  const gestor = await plataforma.um('SELECT * FROM gestores WHERE id = ?', req.gestor.id);
  const nova = String(req.corpo.nova || '');
  // A palavra-passe atual errada conta como uma tentativa de login errada: ao fim de 5, a sessão termina
  const chave = seguranca.chaveLogin('plataforma', gestor.username);
  let erro = '';
  if (!(await verificarPassword(String(req.corpo.atual || ''), gestor.password_hash))) {
    const falha = await seguranca.registarFalha(chave, req);
    if (falha.bloqueada) {
      await terminarSessao(req);
      return res.html(paginaLoginPlataforma(req, { username: gestor.username, erro: seguranca.mensagemBloqueio(seguranca.MINUTOS_BLOQUEIO) }), 429);
    }
    erro = seguranca.mensagemFalha(falha, 'A palavra-passe atual não está certa.');
  } else if (nova.length < 8) erro = 'A palavra-passe nova deve ter pelo menos 8 caracteres.';
  else if (nova.length > MAX_PASSWORD) erro = `A palavra-passe não pode ter mais de ${MAX_PASSWORD} caracteres.`;
  else if (nova !== String(req.corpo.confirmar || '')) erro = 'As palavras-passe não coincidem.';
  else if (await verificarPassword(nova, gestor.password_hash)) erro = 'Escolha uma palavra-passe diferente da atual.';

  if (erro) req.flash('erro', erro);
  else {
    await seguranca.limparFalhas(chave);
    await plataforma.executar('UPDATE gestores SET password_hash = ?, deve_redefinir_password = 0 WHERE id = ?', gerarHash(nova), gestor.id);
    // As sessões abertas noutros computadores terminam (esta continua)
    await terminarSessoesGestor(gestor.id, req.sessao.token);
    req.flash('sucesso', 'Palavra-passe alterada. As sessões abertas noutros computadores terminaram.');
  }
  // (na troca obrigatória do primeiro acesso volta-se às escolas; senão, fica-se na página da conta)
  res.redirecionar(gestor.deve_redefinir_password ? '/plataforma' : '/plataforma/conta');
});

// ---------- Alunos de uma escola, por turma ----------
function estadoConta(a) {
  if (!a.utilizador_id) return '<span class="pf-estado">Sem conta</span>';
  if (a.deve_redefinir_password) return '<span class="pf-estado aviso" title="Ainda não escolheu uma palavra-passe sua">Palavra-passe temporária</span>';
  return '<span class="pf-estado ok">Ativa</span>';
}

function formExportar(escolaId, turmaId, texto, descricao, classe = 'pf-botao pf-botao-sec') {
  return `<form method="post" action="/plataforma/escolas/${escolaId}/exportar-passwords"
      data-confirmar="Gerar palavras-passe novas para ${h(descricao)} e descarregar o ficheiro? As palavras-passe atuais deixam de funcionar e cada aluno tem de escolher uma sua no próximo acesso.">
      <input type="hidden" name="turma" value="${h(turmaId)}">
      <button class="${classe}" name="formato" value="pdf" title="Gera palavras-passe novas e descarrega um PDF para imprimir">${iconePf('descarregar')}<span>${h(texto)} (PDF)</span></button>
      <button class="pf-botao-texto" name="formato" value="csv" title="O mesmo, num ficheiro para o Excel">CSV</button>
    </form>`;
}

get('/plataforma/escolas/:id', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const escola = await carregarEscola(req.params.id);
  if (!escola) return res.redirecionar('/plataforma');
  const pesquisa = String(req.query.q || '').trim().slice(0, 60);
  const criada = req.query.criada === '1';

  let dados;
  try {
    dados = await alunosPorTurma(escola, pesquisa);
  } catch {
    req.flash('erro', `Não foi possível ler os alunos de "${escola.nome}": a base de dados da escola está em falta ou incompleta.`);
    return res.redirecionar('/plataforma');
  }
  const todosAlunos = dados.grupos.flatMap((g) => g.alunos);
  const porTrocar = todosAlunos.filter((a) => a.utilizador_id && a.deve_redefinir_password).length;

  const seccoes = dados.grupos
    .filter((g) => g.alunos.length || !pesquisa)
    .map(({ turma, alunos }) => {
      const linhas = alunos
        .map(
          (a) => `<tr>
            <td><code>${h(a.numero_processo)}</code></td>
            <td><strong>${h(a.nome)}</strong></td>
            <td class="pf-suave">${h(a.email || '—')}</td>
            <td>${estadoConta(a)}</td>
            <td class="pf-direita">${
              a.utilizador_id
                ? `<form method="post" action="/plataforma/escolas/${escola.id}/alunos/${a.id}/password" data-confirmar="Gerar uma palavra-passe nova para ${h(a.nome)}? A atual deixa de funcionar.">
                    <button class="pf-botao-texto">${iconePf('chave')}<span>Repor</span></button></form>`
                : ''
            }</td>
          </tr>`
        )
        .join('');
      const comConta = alunos.filter((a) => a.utilizador_id).length;
      return `<section class="pf-cartao pf-turma">
        <header class="pf-turma-topo">
          <div>
            <h2>${h(turma.nome)}</h2>
            <p class="pf-suave pf-pequeno">${[turma.curso, turma.ano_letivo].filter(Boolean).map(h).join(' · ') || '&nbsp;'}</p>
          </div>
          <span class="pf-contagem">${alunos.length} aluno(s)</span>
          ${comConta ? formExportar(escola.id, turma.id, 'Novas palavras-passe da turma', `os ${comConta} alunos de ${turma.nome}`) : ''}
        </header>
        ${
          alunos.length
            ? `<div class="pf-tabela-scroll"><table class="pf-tabela">
                <thead><tr><th>N.º</th><th>Nome</th><th>Email</th><th>Conta</th><th></th></tr></thead>
                <tbody>${linhas}</tbody></table></div>`
            : '<p class="pf-vazio">Sem alunos nesta turma.</p>'
        }
      </section>`;
    })
    .join('');

  const conteudo = `
    <a class="pf-voltar" href="/plataforma">${iconePf('seta')}<span>Escolas</span></a>
    <section class="pf-cabeca">
      ${siglaOuFoto(escola, 'pf-foto-cabeca')}
      <div>
        <p class="pf-sobre"><code>@${h(escola.dominio_email)}</code> · /${h(escola.codigo)}</p>
        <h1>${h(escola.nome)}</h1>
        <p class="pf-suave">Alunos por turma. Gerar uma palavra-passe nova obriga o aluno a escolher uma sua no próximo acesso.</p>
      </div>
      ${todosAlunos.some((a) => a.utilizador_id) && !pesquisa ? formExportar(escola.id, 'todas', 'Novas palavras-passe de todos', `todos os alunos de ${escola.nome}`, 'pf-botao') : ''}
    </section>
    ${criada ? cartaoInstaladores(escola, { destaque: true }) : ''}
    <div class="pf-duas-colunas pf-escola-info">
      <section class="pf-cartao pf-cartao-enderecos">
        <h2>Endereços da escola</h2>
        <p class="pf-suave">Os endereços a dar à escola. Cada um já leva o código da escola (<code>/${h(escola.codigo)}</code>).</p>
        ${listaEnderecos(escola)}
      </section>
      ${cartaoFoto(escola)}
    </div>
    ${criada ? '' : cartaoInstaladores(escola)}
    <section class="pf-kpis" aria-label="Totais">
      <div class="pf-kpi"><span>Alunos</span><strong>${pesquisa ? todosAlunos.length : dados.total}</strong><small>${pesquisa ? 'encontrados' : 'na escola'}</small></div>
      <div class="pf-kpi"><span>Turmas</span><strong>${dados.grupos.filter((g) => g.turma.id).length}</strong><small>com e sem alunos</small></div>
      <div class="pf-kpi"><span>Por trocar</span><strong>${porTrocar}</strong><small>ainda com palavra-passe temporária</small></div>
    </section>
    <form method="get" class="pf-pesquisa" role="search">
      ${iconePf('lupa')}
      <input type="search" name="q" value="${h(pesquisa)}" placeholder="Procurar por nome, n.º de processo ou email" aria-label="Procurar aluno">
      ${pesquisa ? `<a class="pf-botao-texto" href="/plataforma/escolas/${escola.id}">Limpar</a>` : ''}
    </form>
    ${seccoes || `<p class="pf-vazio">${pesquisa ? 'Nenhum aluno encontrado.' : 'Esta escola ainda não tem turmas nem alunos.'}</p>`}
    <p class="pf-suave pf-pequeno">As palavras-passe atuais não podem ser vistas nem exportadas: a base de dados só guarda uma versão cifrada.
      Por isso, exportar gera palavras-passe novas e o ficheiro (PDF para imprimir, ou CSV para o Excel) é a única cópia delas.</p>`;
  res.html(paginaPlataforma(req, escola.nome, conteudo));
});

// ---------- Instaladores da escola (ver lib/instaladores.js) ----------
function cartaoFoto(escola) {
  return `<section class="pf-cartao pf-cartao-foto">
      <h2>Logótipo da escola</h2>
      ${urlFotoEscola(escola) ? '' : '<p class="pf-aviso-logo">Esta escola ainda não tem logótipo: até ter, aparece o símbolo da Gestão Escolar. Escolha-o aqui.</p>'}
      <form method="post" action="/plataforma/escolas/${escola.id}/foto" class="pf-form">
        ${campoFotoEscola(escola)}
        <div class="pf-mais-linha">
          <button class="pf-botao">Guardar logótipo</button>
        </div>
      </form>
    </section>`;
}

function cartaoInstaladores(escola, { destaque = false } = {}) {
  const base = `/plataforma/escolas/${escola.id}/instalador`;
  return `<section class="pf-cartao pf-cartao-instaladores${destaque ? ' pf-cartao-destaque' : ''}" id="instaladores">
      <h2>${iconePf('descarregar')} ${destaque ? 'Já pode descarregar o instalador da escola' : 'Instaladores da escola'}</h2>
      <p class="pf-suave">Feitos só para <strong>${h(escola.nome)}</strong>, sempre com os dados e endereços atuais${urlFotoEscola(escola) ? ' e com o logótipo da escola como ícone' : ''}.</p>
      <div class="pf-instaladores">
        <article class="pf-instalador">
          <h3>Atalho de app <small>Windows · .cmd</small></h3>
          <p class="pf-suave pf-pequeno">Para alunos, professores e funcionários. Cria no ambiente de trabalho e no menu Iniciar os ícones
            "${h(escola.nome)}" e "Conversas", que abrem em janela própria (como a app instalada).</p>
          <a class="pf-botao" href="${base}/atalho" download>${iconePf('descarregar')}<span>Descarregar atalho</span></a>
        </article>
        <article class="pf-instalador">
          <h3>Servidor completo <small>Windows · .zip</small></h3>
          <p class="pf-suave pf-pequeno">Para a escola ter o seu próprio servidor: a aplicação, o Node e só os dados desta escola
            (alunos, turmas, faltas, fotografias…). Precisa do XAMPP no PC da escola. Demora alguns segundos a preparar.</p>
          <a class="pf-botao pf-botao-sec" href="${base}/servidor" download>${iconePf('descarregar')}<span>Descarregar servidor</span></a>
        </article>
      </div>
      <p class="pf-suave pf-pequeno">O atalho usa os endereços desta instalação (${h(APP_URL)}). Para funcionar noutros computadores, o servidor
        tem de estar acessível na rede e o APP_URL / CONVERSAS_URL definidos com esse endereço.</p>
    </section>`;
}

function enviarDescarga(res, { nome, dados }, tipo) {
  res.writeHead(200, {
    'Content-Type': tipo,
    'Content-Length': dados.length,
    'Content-Disposition': `attachment; filename="${nome.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(nome)}`,
    'Cache-Control': 'no-store',
  });
  res.end(dados);
}

get('/plataforma/escolas/:id/instalador/atalho', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const escola = await carregarEscola(req.params.id);
  if (!escola) return res.redirecionar('/plataforma');
  const [gestao, conversas] = enderecosDaEscola(escola);
  enviarDescarga(res, instaladorAtalho(escola, { urlGestao: gestao.url, urlConversas: conversas.url }), 'application/octet-stream');
});

get('/plataforma/escolas/:id/instalador/servidor', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const escola = await carregarEscola(req.params.id);
  if (!escola) return res.redirecionar('/plataforma');
  enviarDescarga(res, await pacoteServidor(escola), 'application/zip');
});

post('/plataforma/escolas/:id/alunos/:alunoId/password', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const escola = await carregarEscola(req.params.id);
  if (!escola) return res.redirecionar('/plataforma');
  const voltar = `/plataforma/escolas/${escola.id}`;
  const [a] = await gerarPasswordsAlunos(escola, { alunoId: Number(req.params.alunoId) }).catch(() => []);
  if (!a) req.flash('erro', 'Aluno não encontrado ou sem conta de acesso.');
  else {
    req.flash(
      'sucesso',
      `${a.nome} (n.º ${a.numero_processo}${a.turma ? `, ${a.turma}` : ''}): nova palavra-passe temporária ${a.password} — anote-a agora, não vai voltar a ser mostrada. Entra com o n.º de processo ${a.username}.`
    );
  }
  res.redirecionar(voltar);
});

// Gera palavras-passe novas e devolve-as num ficheiro CSV para abrir no Excel e entregar aos alunos
function celulaCsv(valor) {
  let texto = valor === null || valor === undefined ? '' : String(valor);
  if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`; // não deixar o Excel ler uma célula como fórmula
  return /[";\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

post('/plataforma/escolas/:id/exportar-passwords', async (req, res) => {
  if (exigirPasswordPropria(req, res)) return;
  const escola = await carregarEscola(req.params.id);
  if (!escola) return res.redirecionar('/plataforma');
  const turma = String(req.corpo.turma || '');
  const filtro = turma === 'todas' ? {} : { turmaId: Number(turma) || 0 };
  const alunos = await gerarPasswordsAlunos(escola, filtro);
  if (!alunos.length) {
    req.flash('erro', 'Não há alunos com conta de acesso para exportar.');
    return res.redirecionar(`/plataforma/escolas/${escola.id}`);
  }

  const parte = turma === 'todas' ? 'todos' : (alunos[0].turma || 'sem-turma').normalize('NFD').replace(/[^\w-]+/g, '-');
  const nomeFicheiro = `palavras-passe-${escola.codigo}-${parte}-${hoje()}`;

  if (req.corpo.formato !== 'csv') {
    // PDF: uma tabela por turma (cada turma começa numa página nova), para imprimir e entregar
    const grupos = [];
    for (const a of alunos) {
      const titulo = a.turma ? `Turma ${a.turma}` : 'Sem turma';
      let g = grupos.find((x) => x.titulo === titulo);
      if (!g) grupos.push((g = { titulo, linhas: [] }));
      g.linhas.push({ numero: a.username, nome: a.nome, password: a.password });
    }
    const pdf = pdfPalavrasPasse({
      escola: escola.nome,
      enderecoEntrada: ligacaoDaEscolaPara(escola),
      grupos,
      geradoEm: formatarData(hoje()),
    });
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${nomeFicheiro}.pdf"`,
      'Content-Length': pdf.length,
      'Cache-Control': 'no-store',
    });
    return res.end(pdf);
  }

  const linhas = [
    ['Escola', 'Turma', 'N.º de processo (utilizador)', 'Nome', 'Email', 'Palavra-passe temporária', 'Endereço de entrada'],
    ...alunos.map((a) => [escola.nome, a.turma || 'Sem turma', a.username, a.nome, a.email || '', a.password, ligacaoDaEscolaPara(escola)]),
  ];
  const csv = '﻿' + linhas.map((l) => l.map(celulaCsv).join(';')).join('\r\n') + '\r\n';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${nomeFicheiro}.csv"`,
    'Cache-Control': 'no-store',
  });
  res.end(csv);
});
