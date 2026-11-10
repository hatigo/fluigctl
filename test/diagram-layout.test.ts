import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checarDiagrama } from '../src/diagram/check.js';
import { desfazerUltimaEdicao, hash, moverNoXml } from '../src/diagram/edit.js';
import { organizarNoXml } from '../src/diagram/layout.js';
import { medirLayout } from '../src/diagram/layout-medida.js';
import { servirDiagrama } from '../src/diagram/viewer.js';
import { lerDiagrama } from '../src/push/diagram/modelo.js';
import { converterDiagrama } from '../src/push/diagram/ecm30.js';

/**
 * Organizar: o diagrama inteiro pela receita, sem spec. O que se protege aqui:
 * nada sai da raia em que estava, os pares de recuperação seguem a receita,
 * ninguém se sobrepõe, e organizar de novo não muda nada.
 */

const fixture = (nome: string) => readFileSync(fileURLToPath(new URL(`./fixtures/diagrams/${nome}`, import.meta.url)), 'utf8');
const CONTRATACAO = fixture('contratacao.process');

function raiaDe(texto: string, id: string): string | undefined {
  const d = lerDiagrama(texto);
  const c = d.caixas.get(id)!;
  const cy = c.absY + c.altura / 2;
  return d.objetos.filter((o) => o.tipo === 'BpmnSwimLane').find((r) => {
    const l = d.caixas.get(r.attrs['id']!)!;
    return cy >= l.absY && cy < l.absY + l.altura;
  })?.attrs['id'];
}

test('bagunçado e organizado: cada um na sua raia, ordem cronológica, pares pela receita, sem erro', () => {
  // Bagunça: tarefas trocadas de coluna dentro da raia Aprovação.
  let baguncado = moverNoXml(CONTRATACAO, 'task5', -500, 0).xml;
  baguncado = moverNoXml(baguncado, 'servicetask10', -900, 0).xml;
  const r = organizarNoXml(baguncado);
  const d = lerDiagrama(r.xml);
  const cx = (id: string) => { const c = d.caixas.get(id)!; return c.absX + c.largura / 2; };
  for (const id of ['task2', 'servicetask3', 'servicetask4', 'task5', 'exclusivegateway6', 'servicetask10', 'task13']) {
    assert.equal(raiaDe(r.xml, id), raiaDe(CONTRATACAO, id), `${id} continua na raia`);
  }
  // Cronológico: cada passo à direita do anterior.
  const ordem = ['startevent1', 'task2', 'servicetask3', 'servicetask4', 'task5', 'exclusivegateway6', 'exclusivegateway9', 'servicetask10', 'endevent11'];
  for (let i = 1; i < ordem.length; i++) assert.ok(cx(ordem[i]!) > cx(ordem[i - 1]!), `${ordem[i]} depois de ${ordem[i - 1]}`);
  // "Reprovada" ganha a própria linha, abaixo da principal.
  assert.ok(d.caixas.get('servicetask7')!.absY > d.caixas.get('task15')!.absY);
  assert.deepEqual(checarDiagrama(r.xml, { grupo: 'suporte_processos' }).filter((a) => a.nivel === 'erro'), []);
  assert.deepEqual(checarDiagrama(r.xml).filter((a) => /canto|logo abaixo/.test(a.mensagem)), [], 'pares pela receita');
  assert.doesNotThrow(() => converterDiagrama(r.xml, { companyId: 1, formId: 1 }));
});

test('organizar de novo não muda nada', () => {
  const uma = organizarNoXml(CONTRATACAO).xml;
  assert.equal(organizarNoXml(uma).xml, uma);
});

test('o diagrama do Studio também se organiza sem erro de estrutura', () => {
  const r = organizarNoXml(fixture('studioTeste.process'));
  assert.deepEqual(checarDiagrama(r.xml).filter((a) => a.grupo === 'estrutura'), []);
});

test('o visualizador organiza pela rota layout, e um desfazer volta tudo', async () => {
  const raiz = mkdtempSync(join(tmpdir(), 'fluigctl-layout-'));
  const arquivo = join(raiz, 'workflow/diagrams/contratacao.process');
  mkdirSync(dirname(arquivo), { recursive: true });
  const baguncado = moverNoXml(CONTRATACAO, 'task5', -500, 0).xml;
  writeFileSync(arquivo, baguncado);
  const v = await servirDiagrama({ arquivo, registroDir: join(raiz, 'r'), undoDir: join(raiz, 'u') });
  try {
    const r = await fetch(`${v.url}layout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hash: hash(baguncado) }) });
    assert.equal(r.status, 200);
    assert.notEqual(readFileSync(arquivo, 'utf8'), baguncado);
    desfazerUltimaEdicao(arquivo, join(raiz, 'u'));
    assert.equal(readFileSync(arquivo, 'utf8'), baguncado);
    assert.match(await (await fetch(v.url)).text(), /id="organize"/);
  } finally {
    await v.fechar();
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('a contratação organizada: nenhuma ligação por cima de forma, sobreposta ou cruzada', () => {
  assert.deepEqual(medirLayout(organizarNoXml(CONTRATACAO).xml), { ligacoes: 19, cards: 0, sobrepostas: 0, cruzamentos: 0, mistos: 0 });
});

test('o tratamento compartilhado fica depois das service tasks, e a volta dele é retorno', async () => {
  const { novoProcesso } = await import('../src/diagram/novo.js');
  const { adicionarNoXml, ligarNoXml } = await import('../src/diagram/add.js');
  const { removerNoXml } = await import('../src/diagram/remove.js');
  // Início → s1 → s2 → fim; o erro das duas vai para o mesmo tratamento, que volta para as duas.
  let xml = novoProcesso({ id: 'compartilhado', nome: 'Compartilhado', raias: ['Sistema', 'Suporte'] });
  const d0 = lerDiagrama(xml);
  const inicio = d0.objetos.find((o) => o.tipo === 'BpmnStartEvent')!.attrs['id']!;
  const fim = d0.objetos.find((o) => o.tipo === 'BpmnEndEvent')!.attrs['id']!;
  xml = removerNoXml(xml, d0.objetos.find((o) => o.tipo === 'SequenceFlow')!.attrs['id']!).xml;
  const r1 = adicionarNoXml(xml, { tipo: 'recuperacao', x: 400, y: 120, nome: 'Um' });
  const [s1, , tratamento] = r1.criados;
  const r2 = adicionarNoXml(r1.xml, { tipo: 'recuperacao', x: 700, y: 120, nome: 'Dois' });
  const [s2, e2, t2] = r2.criados;
  xml = removerNoXml(r2.xml, t2!).xml;
  for (const [a, b] of [[inicio, s1], [s1, s2], [s2, fim], [e2, tratamento], [tratamento, s2]] as const) xml = ligarNoXml(xml, a!, b!).xml;
  // Bagunça: o tratamento vai para o começo do diagrama.
  const c = lerDiagrama(xml).caixas.get(tratamento!)!;
  xml = moverNoXml(xml, tratamento!, 60 - c.absX, 0).xml;

  const d = lerDiagrama(organizarNoXml(xml).xml);
  const x = (id: string) => d.caixas.get(id)!.absX;
  assert.ok(x(tratamento!) > x(s2!), 'o tratamento fica depois das duas service tasks, não na coluna 0');
  assert.ok(x(s2!) > x(s1!), 'a volta do tratamento para s2 não empurra s2 para depois dele');
  assert.ok(x(fim) > x(s2!));
});

/**
 * O acervo de diagramas do Studio (~/fluig/workspaces), quando existe nesta
 * máquina: o Organizar não pode piorar. npm run medir-organizar mostra os números.
 */
const ACERVO = join(homedir(), 'fluig', 'workspaces');
const NOS_DESENHADOS = new Set(['BpmnTask', 'BpmnGateway', 'BpmnStartEvent', 'BpmnEndEvent', 'BpmnIntermediateEvent', 'BpmnSubProcess']);
const temNosDesenhados = (d: ReturnType<typeof lerDiagrama>) => d.objetos.some((o) => {
  const id = o.attrs['id'];
  if (!id || !NOS_DESENHADOS.has(o.tipo)) return false;
  const caixa = d.caixas.get(id);
  return !!caixa && !caixa.pai;
});
test('o Organizar no acervo: quase nenhuma ligação por cima de forma, poucas sobrepostas e cruzadas', { skip: !existsSync(ACERVO) && 'sem acervo nesta máquina' }, () => {
  const arquivos: string[] = [];
  const visitar = (pasta: string) => {
    for (const nome of readdirSync(pasta)) {
      const caminho = join(pasta, nome);
      if (statSync(caminho).isDirectory()) visitar(caminho);
      else if (nome.endsWith('.process')) arquivos.push(caminho);
    }
  };
  visitar(ACERVO);
  const total = { diagramas: 0, cards: 0, sobrepostas: 0, cruzamentos: 0 };
  for (const arquivo of arquivos) {
    let xml: string;
    try {
      xml = readFileSync(arquivo, 'latin1');
      // Processos só com o BpmnProcess não têm forma para organizar e não entram na métrica.
      if (!temNosDesenhados(lerDiagrama(xml))) continue;
    } catch {
      continue;
    }
    const m = medirLayout(organizarNoXml(xml).xml);
    total.diagramas++;
    total.cards += m.cards;
    total.sobrepostas += m.sobrepostas;
    total.cruzamentos += m.cruzamentos;
  }
  assert.ok(total.diagramas > 50);
  // 2026-11-10, acervo desta máquina com 253 diagramas organizáveis (o sebraern
  // clonado de novo trouxe ~58): 2, 10 e 1.559. Os limites acompanham essa
  // medição com margem pequena, como nas calibragens anteriores (94 e depois 197
  // diagramas; em 05/11 eram 4, 22 e 1.096). "Por cima de forma" segue apertado.
  assert.ok(total.cards <= 5, `por cima de forma: ${total.cards}`);
  assert.ok(total.sobrepostas <= 15, `sobrepostas: ${total.sobrepostas}`);
  // Retornos entram por cima e desvios contornam formas, mesmo quando cruzar outra ligação seria mais curto.
  assert.ok(total.cruzamentos <= 1600, `cruzamentos: ${total.cruzamentos}`);
});

test('toda ligação sai pela direita e entra pela esquerda, ou por cima no retorno, fora o padrão de recuperação', async () => {
  const { pontasDoFluxo } = await import('../src/diagram/route.js');
  const { ladoDoSegmento } = await import('../src/diagram/layout-medida.js');
  const d = lerDiagrama(organizarNoXml(CONTRATACAO).xml);
  const objeto = (id: string | undefined) => d.objetos.find((o) => o.attrs['id'] === id);
  const fora: string[] = [];
  for (const f of d.objetos.filter((o) => o.tipo === 'SequenceFlow')) {
    const origem = objeto(f.attrs['sourceRef']);
    // A diagonal do evento de erro e a vertical do tratamento de volta para a service task.
    if (origem?.attrs['parentTask']) continue;
    if (d.objetos.some((g) => g.tipo === 'SequenceFlow' && g.attrs['targetRef'] === f.attrs['sourceRef'] && objeto(g.attrs['sourceRef'])?.attrs['parentTask'] === f.attrs['targetRef'])) continue;
    const [a, b] = pontasDoFluxo(d, f.attrs['id']!)!;
    const pts = [a, ...(d.dobras.get(f.attrs['id']!) ?? []), b].map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    const sai = ladoDoSegmento(pts[0]!, pts[1]!);
    const entra = ladoDoSegmento(pts.at(-1)!, pts.at(-2)!);
    if (sai !== 'direita') fora.push(`${f.attrs['id']}: sai por ${sai}`);
    // O retorno "Tem mais? → Sim" entra por cima; as demais, pela esquerda.
    const esperado = f.attrs['id'] === 'flow24' ? 'cima' : 'esquerda';
    if (entra !== esperado) fora.push(`${f.attrs['id']}: entra por ${entra}`);
  }
  assert.deepEqual(fora, []);
});

test('anotação ligada a um nó acompanha o nó no Organizar, na mesma distância em que estava', () => {
  const xml = fixture('processoFase1.process');
  const antes = lerDiagrama(xml);
  const depois = lerDiagrama(organizarNoXml(xml).xml);
  const ca = antes.caixas.get('annotationtask16')!, ct = antes.caixas.get('task8')!;
  const da = depois.caixas.get('annotationtask16')!, dt = depois.caixas.get('task8')!;
  assert.notDeepEqual([dt.absX, dt.absY], [ct.absX, ct.absY], 'o teste só vale se o nó mudou de lugar');
  assert.deepEqual([da.absX - dt.absX, da.absY - dt.absY], [ca.absX - ct.absX, ca.absY - ct.absY]);
});

test('o desvio de uma ligação não fica preso à pool quando as pontas estão fora dela (gateway que pula a tarefa)', async () => {
  const { refinarRotas } = await import('../src/diagram/rotas.js');
  const { cruzaCards, rotaOrtogonal } = await import('../src/diagram/route.js');
  const caixa = (absX: number, absY: number, largura: number, altura: number) => ({ x: absX, y: absY, absX, absY, largura, altura });
  const objetos = [
    { tipo: 'BpmnPool', attrs: { id: 'pool' } },
    { tipo: 'BpmnGateway', attrs: { id: 'g1', type: '120' } },
    { tipo: 'BpmnTask', attrs: { id: 't', type: '82' } },
    { tipo: 'BpmnGateway', attrs: { id: 'g2', type: '120' } },
    { tipo: 'SequenceFlow', attrs: { id: 'sim', sourceRef: 'g1', targetRef: 't' } },
    { tipo: 'SequenceFlow', attrs: { id: 'depois', sourceRef: 't', targetRef: 'g2' } },
    { tipo: 'SequenceFlow', attrs: { id: 'nao', sourceRef: 'g1', targetRef: 'g2' } },
  ];
  // Como no pagamento-pix do sebraern: a pool num canto e os nós soltos fora dela, a tarefa entre os dois gateways.
  const caixas = new Map([['pool', caixa(1130, 48, 754, 2670)], ['g1', caixa(370, 484, 60, 99)], ['t', caixa(547, 481, 106, 67)], ['g2', caixa(770, 484, 60, 99)]]);
  const d = { objetos, caixas, dobras: new Map(objetos.filter((o) => o.tipo === 'SequenceFlow').map((o) => [o.attrs.id!, []])), icones: new Map() };
  const rotas = new Map(['sim', 'depois', 'nao'].map((id) => [id, rotaOrtogonal(d, id)]));
  refinarRotas(d, rotas);
  assert.equal(cruzaCards(d, 'nao', rotas.get('nao')!), false, JSON.stringify(rotas.get('nao')));
  assert.ok(rotas.get('nao')![0]!.x > 430, 'sai pela direita do gateway, não por cima');
});
