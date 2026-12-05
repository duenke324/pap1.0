// Regras partilhadas pelas contas de professores, alunos e funcionários
const { um } = require('../db');

// O email é o login da app Conversas, por isso não pode estar em duas fichas da mesma escola
// (nem em tabelas diferentes: um professor e um aluno com o mesmo email tornavam o login ambíguo).
// `exceto` = { tabela, id } da ficha que está a ser editada.
async function emailEmUso(email, exceto = {}) {
  if (!email) return false;
  const linha = await um(
    `SELECT 1 AS x FROM (
        SELECT 'professores' AS tabela, id, email FROM professores
        UNION ALL SELECT 'alunos', id, email FROM alunos
        UNION ALL SELECT 'funcionarios', id, email FROM funcionarios
     ) t
     WHERE LOWER(t.email) = LOWER(?) AND NOT (t.tabela = ? AND t.id = ?)
     LIMIT 1`,
    email,
    exceto.tabela || '',
    exceto.id || 0
  );
  return Boolean(linha);
}

module.exports = { emailEmUso };
