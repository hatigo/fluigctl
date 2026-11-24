/**
 * Mapa das APIs REST do RM que a aba "APIs do RM" oferece para chamar à mão. Mesmo formato do mapa do Fluig
 * (`src/fluig/api-catalogo.ts`): cada entrada diz o método, o caminho (com `{parametro}` onde a pessoa preenche) e o EFEITO.
 * É o efeito, e não o método, que decide o portão; fora do mapa só GET, HEAD e OPTIONS leem.
 *
 * `fonte`: "fluigctl" é o que o próprio fluigctl chama (a execução de consulta SQL); "testado" foi conferido por leitura contra um RM
 * real (homologação); "documentacao" são as convenções públicas da API REST do RM (RM.Host) e NÃO foram exercitadas aqui: o que está
 * publicado muda com a versão e com a instalação, então o mapa é um ponto de partida, e o caminho pode ser digitado à mão.
 */
import type { EfeitoDaApi, EntradaDaApi } from '../fluig/api-catalogo.js';

const JSON_CT = 'application/json';
const AVISO_VERSAO = 'Não exercitado pelo fluigctl: o que o RM publica varia com a versão e a instalação. Confira a resposta.';

export const CATALOGO_DE_APIS_RM: readonly EntradaDaApi[] = [
  {
    id: 'rm-consulta-executar', grupo: 'Consulta SQL (framework)', nome: 'Executar consulta SQL', metodo: 'GET',
    caminho: '/api/framework/v1/consultaSQLServer/RealizaConsulta/{codigo}/{coligada}/{aplicacao}',
    descricao: 'Executa uma consulta já salva no RM (a mesma que "Rodar" na aba RM) e devolve as linhas.',
    efeito: 'leitura', fonte: 'fluigctl',
    query: [{ nome: 'parameters', descricao: 'Parâmetros no formato nativo do RM: NOME=VALOR;NOME=VALOR.', exemplo: 'CODCOLIGADA=1' }],
  },
  {
    id: 'rm-dataserver-listar', grupo: 'DataServer REST', nome: 'Listar registros do DataServer', metodo: 'GET',
    caminho: '/rmsrestdataserver/rest/{dataserver}',
    descricao: 'Lê os registros de um DataServer do RM (por exemplo GlbConsSqlData) pela API REST dos DataServers. A resposta é { messages, length, data: [...] } e cada registro traz um "id".',
    efeito: 'leitura', fonte: 'testado',
    aviso: 'Conferido num RM de homologação (GlbConsSqlData). Sem paginação confirmada: $top, $skip, $filter e pageSize são ignorados e a tabela inteira volta (a tela corta em 2 MB), então prefira ler um registro pela chave. O parâmetro filter espera uma lista JSON cujo formato não foi confirmado.',
  },
  {
    id: 'rm-dataserver-ler', grupo: 'DataServer REST', nome: 'Ler um registro do DataServer', metodo: 'GET',
    caminho: '/rmsrestdataserver/rest/{dataserver}/{chave}',
    descricao: 'Lê um registro pela chave, que é o "id" que a listagem devolve: os campos da chave unidos por $_$ (coligada, aplicação e código no GlbConsSqlData).',
    efeito: 'leitura', fonte: 'testado',
    aviso: 'Conferido num RM de homologação: 0$_$0$_$NUCSQL0002 no GlbConsSqlData devolve { data: { ... } }. Ponto e vírgula entre os campos não acha o registro. Chave que não existe responde 200 com data nulo.',
  },
  {
    id: 'rm-dataserver-criar', grupo: 'DataServer REST', nome: 'Criar registro no DataServer', metodo: 'POST',
    caminho: '/rmsrestdataserver/rest/{dataserver}',
    descricao: 'Grava um registro novo no RM. É uma escrita no ERP.',
    efeito: 'escrita', fonte: 'documentacao', tipoDoCorpo: JSON_CT, corpo: '{\n}', aviso: AVISO_VERSAO,
  },
  {
    id: 'rm-dataserver-atualizar', grupo: 'DataServer REST', nome: 'Atualizar registro do DataServer', metodo: 'PUT',
    caminho: '/rmsrestdataserver/rest/{dataserver}',
    descricao: 'Altera um registro existente no RM. É uma escrita no ERP.',
    efeito: 'escrita', fonte: 'documentacao', tipoDoCorpo: JSON_CT, corpo: '{\n}', aviso: AVISO_VERSAO,
  },
  {
    id: 'rm-dataserver-excluir', grupo: 'DataServer REST', nome: 'Excluir registro do DataServer', metodo: 'DELETE',
    caminho: '/rmsrestdataserver/rest/{dataserver}/{chave}',
    descricao: 'Exclui um registro pela chave (o "id" da listagem). É uma escrita no ERP e não tem desfazer.',
    efeito: 'escrita', fonte: 'documentacao', aviso: AVISO_VERSAO,
  },
];

const REGEX = new Map(CATALOGO_DE_APIS_RM.map((e) => [e.id, new RegExp(`^${e.caminho.split(/\{[^}]+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}/?$`)]));

/** O efeito de uma chamada ao RM: o do mapa quando casa (na dúvida vale a que escreve); fora do mapa só GET, HEAD e OPTIONS leem. */
export function efeitoDaRequisicaoRm(metodo: string, caminho: string): EfeitoDaApi {
  const m = metodo.toUpperCase();
  const sem = caminho.split(/[?#]/, 1)[0] ?? '';
  const casam = CATALOGO_DE_APIS_RM.filter((e) => e.metodo === m && REGEX.get(e.id)!.test(sem));
  const entrada = casam.find((e) => e.efeito === 'escrita') ?? casam[0];
  if (entrada) return entrada.efeito;
  return m === 'GET' || m === 'HEAD' || m === 'OPTIONS' ? 'leitura' : 'escrita';
}

export function entradaRmPorId(id: string): EntradaDaApi | undefined {
  return CATALOGO_DE_APIS_RM.find((e) => e.id === id);
}

/** O efeito do `api call --rm` visto só pelos argumentos, com a mesma regra de `efeitoDaRequisicaoRm`: `servidor` quando escreve ou quando não dá para saber. */
export function efeitoDosOperandosRm(operandos: readonly string[]): 'leitura' | 'servidor' {
  const [a, b] = operandos;
  if (operandos.length === 1 && a !== undefined) {
    const e = entradaRmPorId(a);
    return e && e.efeito === 'leitura' ? 'leitura' : 'servidor';
  }
  if (operandos.length === 2 && a !== undefined && b !== undefined) return efeitoDaRequisicaoRm(a, b) === 'leitura' ? 'leitura' : 'servidor';
  return 'servidor';
}
