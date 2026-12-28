const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const { start } = require('../dist/main');

test('HTTP e PostgreSQL: somente uma matrícula ocupa a última vaga', async () => {
  const adminUrl = new URL(process.env.TEST_DATABASE_URL);
  const name = 'teste_' + randomBytes(8).toString('hex');
  const admin = new Client({ connectionString: adminUrl.href });
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE ' + name);
    adminUrl.pathname = '/' + name;
    process.env.DATABASE_URL = adminUrl.href;
    process.env.API_TOKEN = randomBytes(32).toString('hex');
    const db = new Client({ connectionString: adminUrl.href });
    let app;
    try {
      await db.connect();
      for (const file of fs.readdirSync('sql').filter(f => /^0[12456]-/.test(f)).sort())
        await db.query(fs.readFileSync('sql/' + file, 'utf8'));
      await db.query(`UPDATE academico.tb_turma SET vagas_turma =
        (SELECT ocupadas+1 FROM academico.v_vagas WHERE id_turma=1) WHERE id_turma=1`);
      const candidates = (await db.query(`SELECT id_aluno FROM academico.tb_aluno
        EXCEPT SELECT id_aluno FROM academico.tb_matricula WHERE id_turma=1 LIMIT 2`)).rows;
      app = await start(0);
      const url = await app.getUrl();
      const headers = { authorization: 'Bearer ' + process.env.API_TOKEN, 'content-type': 'application/json' };
      const post = (alunoId, turmaId = 1) => fetch(url + '/matriculas', {
        method: 'POST', headers, body: JSON.stringify({ alunoId, turmaId })
      });
      assert.equal((await fetch(url + '/turmas')).status, 401);
      assert.equal((await post('1')).status, 400);
      assert.equal((await post(1, 99999)).status, 404);
      const list = async () => (await fetch(url + '/turmas', {headers})).json();
      assert.equal((await list())[0].disponiveis, 1);
      const results = await Promise.all(candidates.map(c => post(c.id_aluno)));
      assert.deepEqual(results.map(r => r.status).sort(), [201,409]);
      const {id_matricula} = await results.find(r => r.ok).json();
      const record = await (await fetch(url + '/matriculas/' + id_matricula, {headers})).json();
      assert.equal(record.id_aluno, candidates[results.findIndex(r => r.ok)].id_aluno);
      assert.equal((await list())[0].disponiveis, 0);
      assert.equal((await db.query('SELECT 1 FROM academico.tb_historico WHERE id_matricula=$1',[id_matricula])).rowCount,1);
    } finally {
      await app?.close();
      await db.end();
      await admin.query('DROP DATABASE ' + name);
    }
  } finally { await admin.end(); }
});
