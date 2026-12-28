import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { BadRequestException, Body, ConflictException, Controller, Get, Injectable,
  Module, NotFoundException, Param, Post, ServiceUnavailableException,
  UnauthorizedException, UseGuards, ExecutionContext } from '@nestjs/common';
import { Pool } from 'pg';
import { timingSafeEqual } from 'node:crypto';

function id(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2147483647)
    throw new BadRequestException('Informe um ID inteiro positivo válido.');
  return value;
}

@Injectable()
class Secretaria {
  canActivate(ctx: ExecutionContext) {
    const expected = Buffer.from('Bearer ' + process.env.API_TOKEN);
    const actual = Buffer.from(ctx.switchToHttp().getRequest().headers.authorization ?? '');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new UnauthorizedException();
    return true;
  }
}

@Injectable()
class Banco extends Pool {
  constructor() {
    super({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000,
      options: '-c statement_timeout=10000 -c default_transaction_isolation=read\\ committed' });
    this.on('error', error => console.error('Conexão ociosa interrompida', error.name));
  }
  async onModuleDestroy() { await this.end(); }

  async executar(sql: string, params: number[] = []) {
    try {
      return (await this.query(sql, params)).rows;
    } catch (error) {
      const code = (error as {code?: string}).code;
      if (code === 'P0002') throw new NotFoundException('Turma inexistente.');
      if (code === '23503') throw new NotFoundException('Aluno inexistente.');
      if (code === '23505') throw new ConflictException('Matrícula já registrada.');
      if (code === 'P0001' && error instanceof Error && error.message === 'Turma lotada')
        throw new ConflictException('Turma lotada.');
      console.error('Erro na consulta', code);
      throw new ServiceUnavailableException('Falha ao consultar o banco.');
    }
  }
}

@Controller()
@UseGuards(Secretaria)
class Matriculas {
  constructor(private readonly db: Banco) {}

  @Get('turmas')
  turmas() {
    return this.db.executar(`SELECT id_turma, nome_disciplina, ano_periodo_letivo,
      semestre_periodo_letivo, vagas_turma, ocupadas::int, disponiveis::int
      FROM academico.v_oferta JOIN academico.v_vagas USING(id_turma,vagas_turma)
      ORDER BY id_turma`);
  }

  @Get('matriculas/:id')
  async consultar(@Param('id') key: string) {
    if (!/^\d+$/.test(key)) throw new BadRequestException();
    const [row] = await this.db.executar(`SELECT id_matricula,id_aluno,id_turma,status_matricula
      FROM academico.tb_matricula WHERE id_matricula=$1`, [id(Number(key))]);
    if (!row) throw new NotFoundException('Matrícula inexistente.');
    return row;
  }

  @Post('matriculas')
  async matricular(@Body() body: { alunoId: number; turmaId: number }) {
    // A função mantém o bloqueio até o fim da transação implícita da consulta.
    const [row] = await this.db.executar(
      'SELECT academico.matricular_bloqueio($1,$2) AS id_matricula',
      [id(body?.alunoId), id(body?.turmaId)]);
    return row;
  }
}

@Module({ controllers: [Matriculas], providers: [Banco, Secretaria] })
class AppModule {}

export async function start(port = 3000) {
  if (!process.env.DATABASE_URL || !/^\S{32,}$/.test(process.env.API_TOKEN ?? ''))
    throw new Error('Defina DATABASE_URL e API_TOKEN (mínimo de 32 caracteres sem espaços).');
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  await app.listen(port, '127.0.0.1');
  return app;
}
if (require.main === module) void start(Number(process.env.PORT ?? 3000));
