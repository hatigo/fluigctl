import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { checarDiagrama } from '../diagram/check.js';
import { EdicaoInvalida, aplicarEdicao } from '../diagram/edit.js';
import { encaixarErros, errosForaDoCanto } from '../diagram/erros.js';
import { garantirFontes, textosSemFonte } from '../diagram/fonts.js';
import { garantirLosangos, poligonosSemPontos } from '../diagram/gateways.js';
import { novoProcesso } from '../diagram/novo.js';
import { abrirVisualizador, diretorioDeEstado, executarServidor, fecharVisualizador } from '../diagram/viewer.js';
import { formasSemEstilo, garantirVisual } from '../diagram/visual.js';
import { ErroFluigctl } from '../errors.js';
import { login } from '../fluig/session.js';
import type { ContextoPreview, ModoPreview } from '../form/frame-api.js';
import { abrirPreview, consultaDoServidor, executarServidorPreview, fecharPreview } from '../form/preview-session.js';
import { baixarStyleGuide, diretorioDoCache } from '../form/style-guide.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { comandoEdicaoDiagrama, ehComandoDeEdicao } from './diagram-edit.js';
import { formCheck, textoDoFormCheck } from './form-check.js';
import { comandoFormRecords } from './form-records.js';
import { comandoCopiarRegistros } from './form-records-copy.js';
import { criarFormulario, lerCampo as lerCampoDeFormulario } from './form-new.js';

export async function comandoForm(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (sub === 'records' && argv[1] === 'copy') return comandoCopiarRegistros(argv.slice(2));
  if (sub === 'fields' || sub === 'records') return comandoFormRecords(argv);
  const uso =
    'uso: fluigctl form new <nome> --field <campo[!][:tipo[:Rótulo]]>... [--title T] [--forms <pasta>]\n' +
    '     fluigctl form check --server <nome> [--json]\n' +
    '     fluigctl form bootstrap --server <nome>\n' +
    '     fluigctl form open <pasta-ou-html> [--no-open] [--foreground] [--server <nome>]\n' +
    '                          [--modo ADD|MOD|VIEW] [--atividade <n>] [--usuario <login>]\n' +
    '     fluigctl form close <pasta-ou-html>';

  const lerModo = (valor: string): ModoPreview => {
    if (valor !== 'ADD' && valor !== 'MOD' && valor !== 'VIEW') {
      throw new ErroFluigctl(`--modo "${valor}": use ADD, MOD ou VIEW`, 2);
    }
    return valor;
  };
  const lerAtividade = (valor: string, flag: string): number => {
    if (!/^\d+$/.test(valor) || !Number.isSafeInteger(Number(valor))) {
      throw new ErroFluigctl(`${flag} "${valor}": use um inteiro não negativo`, 2);
    }
    return Number(valor);
  };
  const lerUsuario = (valor: string): string => {
    if (valor.length === 0) throw new ErroFluigctl('--usuario: informe um login não vazio', 2);
    return valor;
  };

  if (sub === 'check') {
    const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { server: { type: 'string' } } });
    if (!values.server || positionals.length > 0) throw new ErroFluigctl(uso, 2);
    const servidor = resolveServer(loadConfig(), values.server);
    const resultado = await formCheck(servidor, resolvePassword(servidor));
    if (saidaJson()) emitirJson({ servidor: values.server, total: resultado.total, semTabela: resultado.semTabela, semInformacao: resultado.semInformacao });
    else console.log(textoDoFormCheck(resultado, values.server));
    return;
  }

  if (sub === 'bootstrap') {
    const { values } = parseArgs({ args: argv.slice(1), options: { server: { type: 'string' } } });
    if (!values.server) throw new ErroFluigctl(uso, 2);
    const servidor = resolveServer(loadConfig(), values.server);
    const senha = resolvePassword(servidor);
    const baseUrl = serverUrl(servidor);
    const cookie = await login(baseUrl, servidor.username, senha);
    const manifesto = await baixarStyleGuide({ baseUrl, cookie });
    console.log(`style guide em cache: ${Object.keys(manifesto.arquivos).length} arquivo(s) em ${diretorioDoCache()}`);
    return;
  }

  if (sub === 'open') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        'no-open': { type: 'boolean', default: false },
        foreground: { type: 'boolean', default: false },
        server: { type: 'string' },
        modo: { type: 'string', default: 'ADD' },
        atividade: { type: 'string', default: '0' },
        usuario: { type: 'string', default: 'preview' },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const contexto: ContextoPreview = {
      modo: lerModo(values.modo),
      atividade: lerAtividade(values.atividade, '--atividade'),
      usuario: lerUsuario(values.usuario),
    };
    const instancia = await abrirPreview({
      arquivo,
      abrirNavegador: !values['no-open'],
      foreground: values.foreground,
      contexto,
      ...(values.server === undefined ? {} : { servidorAlias: values.server }),
    });
    console.log(`${instancia.reutilizada ? 'preview já aberto' : 'preview aberto'}: ${instancia.url}`);
    console.log(`pid: ${instancia.registro.pid}`);
    return;
  }

  if (sub === 'close') {
    const arquivo = argv[1];
    if (!arquivo || argv.length !== 2) throw new ErroFluigctl(uso, 2);
    const fechado = await fecharPreview(arquivo);
    console.log(fechado ? `preview encerrado: ${fechado.arquivo}` : `não havia preview aberto para ${resolve(arquivo)}`);
    return;
  }

  if (sub === 'serve') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        token: { type: 'string' },
        'registry-dir': { type: 'string' },
        'cache-dir': { type: 'string' },
        modo: { type: 'string' },
        atividade: { type: 'string' },
        usuario: { type: 'string' },
        processo: { type: 'string' },
        empresa: { type: 'string' },
        server: { type: 'string' },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || !values.token || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const contexto: ContextoPreview = {
      modo: lerModo(values.modo ?? 'ADD'),
      atividade: lerAtividade(values.atividade ?? '0', '--atividade'),
      usuario: lerUsuario(values.usuario ?? 'preview'),
      ...(values.processo === undefined ? {} : { processo: lerAtividade(values.processo, '--processo') }),
      ...(values.empresa === undefined ? {} : { empresa: lerAtividade(values.empresa, '--empresa') }),
    };
    const dataset = values.server === undefined ? undefined : await consultaDoServidor(values.server);
    await executarServidorPreview({
      arquivo,
      token: values.token,
      contexto,
      ...(dataset === undefined ? {} : { dataset }),
      ...(values['registry-dir'] === undefined ? {} : { registroDir: values['registry-dir'] }),
      ...(values['cache-dir'] === undefined ? {} : { cacheDir: values['cache-dir'] }),
    });
    return;
  }

  if (sub !== 'new') throw new ErroFluigctl(uso, 2);
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      field: { type: 'string', multiple: true },
      title: { type: 'string' },
      forms: { type: 'string', default: 'forms' },
    },
  });
  const nome = positionals[0];
  if (!nome || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
  const campos = (values.field ?? []).map(lerCampoDeFormulario);
  const criados = criarFormulario({ nome, campos, pasta: values.forms, ...(values.title === undefined ? {} : { titulo: values.title }) });
  console.log(`criado o formulário ${nome}: ${campos.length} campo(s)`);
  for (const c of criados) console.log(`  ${c}`);
  console.log(`  próximo passo: fluigctl push form ${values.forms}/${nome} --server <nome> --create --dry-run`);
}

export async function comandoDiagram(argv: string[]): Promise<void> {
  const sub = argv[0];
  const uso =
    'uso: fluigctl diagram open <arquivo.process> [--no-open] [--foreground]\n' +
    '     fluigctl diagram close <arquivo.process>\n' +
    '     fluigctl diagram check <arquivo.process> [--except <id>]... [--group <id>] [--json] [--fix]\n' +
    '     fluigctl diagram new <processId> --name <nome> [--lane <raia>]... [--form <id|nome>] [--category <c>] [--server <nome>] [--workflow <pasta>]';

  if (ehComandoDeEdicao(sub)) return comandoEdicaoDiagrama(sub!, argv.slice(1));

  if (sub === 'new') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        name: { type: 'string' },
        lane: { type: 'string', multiple: true },
        form: { type: 'string' },
        category: { type: 'string' },
        server: { type: 'string' },
        workflow: { type: 'string', default: 'workflow' },
      },
    });
    const id = positionals[0];
    if (!id || positionals.length !== 1 || !values.name) throw new ErroFluigctl(uso, 2);
    const pasta = join(values.workflow, 'diagrams');
    const arquivo = join(pasta, `${id}.process`);
    if (existsSync(arquivo)) throw new ErroFluigctl(`${arquivo} já existe; o diagram new não sobrescreve`, 2);
    let xml: string;
    try {
      xml = novoProcesso({
        id,
        nome: values.name,
        raias: values.lane?.length ? values.lane : ['Solicitante'],
        ...(values.form === undefined ? {} : { formulario: values.form }),
        ...(values.category === undefined ? {} : { categoria: values.category }),
        ...(values.server === undefined ? {} : { servidor: values.server }),
      });
    } catch (e) {
      if (e instanceof EdicaoInvalida) throw new ErroFluigctl(e.message, 2);
      throw e;
    }
    mkdirSync(pasta, { recursive: true });
    writeFileSync(arquivo, xml, { encoding: 'latin1', flag: 'wx' });
    console.log(`criado ${arquivo}: pool "${values.name}", raia(s) ${(values.lane?.length ? values.lane : ['Solicitante']).join(', ')}, início ligado ao fim`);
    if (values.form === undefined) console.log('  sem formulário: --form <id|nome> ou o Studio associam um antes de publicar');
    console.log(`  próximo passo: fluigctl diagram open ${arquivo}`);
    return;
  }

  if (sub === 'check') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        except: { type: 'string', multiple: true },
        group: { type: 'string' },
        json: { type: 'boolean', default: false },
        fix: { type: 'boolean', default: false },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    if (values.fix) {
      const antes = readFileSync(arquivo, 'latin1');
      const fontes = textosSemFonte(antes);
      const losangos = poligonosSemPontos(antes);
      const semEstilo = formasSemEstilo(antes);
      const soltos = errosForaDoCanto(antes);
      const reparar = (xml: string) => encaixarErros(garantirVisual(garantirLosangos(garantirFontes(xml))));
      if (reparar(antes) === antes) console.log(`--fix: nada a reparar em ${arquivo}`);
      else {
        aplicarEdicao(arquivo, join(diretorioDeEstado(), 'edicoes'), reparar);
        const feito = [
          fontes ? `fonte em ${fontes} texto(s)` : '',
          losangos ? `pontos em ${losangos} polígono(s)` : '',
          semEstilo ? `estilo do Studio em ${semEstilo} forma(s) e ligação(ões)` : '',
          soltos ? `${soltos} evento(s) de erro de volta ao canto da tarefa` : '',
        ].filter(Boolean).join(', ');
        console.log(`--fix: ${feito || 'cores do fundo'} em ${arquivo} (desfaz pelo visualizador)`);
      }
    }
    const achados = checarDiagrama(readFileSync(arquivo, 'utf8'), {
      excecoes: values.except ?? [],
      ...(values.group === undefined ? {} : { grupo: values.group }),
    });
    const erros = achados.filter((a) => a.nivel === 'erro').length;
    if (values.json) console.log(JSON.stringify(achados, null, 2));
    else {
      for (const a of achados) console.log(`${a.nivel === 'erro' ? 'erro ' : 'aviso'}  ${a.grupo === 'estrutura' ? 'estrutura' : 'padrão   '}  ${a.onde}: ${a.mensagem}`);
      console.log(`${achados.length === 0 ? 'ok: ' : ''}${erros} erro(s), ${achados.length - erros} aviso(s) em ${arquivo}`);
    }
    if (erros > 0) throw new ErroFluigctl(`${arquivo}: ${erros} erro(s)`, 6);
    return;
  }

  if (sub === 'open') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        'no-open': { type: 'boolean', default: false },
        foreground: { type: 'boolean', default: false },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const instancia = await abrirVisualizador({
      arquivo,
      abrirNavegador: !values['no-open'],
      foreground: values.foreground,
    });
    console.log(`${instancia.reutilizada ? 'visualizador já aberto' : 'visualizador aberto'}: ${instancia.url}`);
    console.log(`pid: ${instancia.registro.pid}`);
    return;
  }

  if (sub === 'close') {
    const arquivo = argv[1];
    if (!arquivo || argv.length !== 2) throw new ErroFluigctl(uso, 2);
    const fechado = await fecharVisualizador(arquivo);
    console.log(fechado ? `visualizador encerrado: ${fechado.arquivo}` : `não havia visualizador aberto para ${resolve(arquivo)}`);
    return;
  }

  if (sub === 'serve') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        token: { type: 'string' },
        'registry-dir': { type: 'string' },
        'undo-dir': { type: 'string' },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || !values.token || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    await executarServidor({
      arquivo,
      token: values.token,
      ...(values['registry-dir'] === undefined ? {} : { registroDir: values['registry-dir'] }),
      ...(values['undo-dir'] === undefined ? {} : { undoDir: values['undo-dir'] }),
    });
    return;
  }

  throw new ErroFluigctl(uso, 2);
}
