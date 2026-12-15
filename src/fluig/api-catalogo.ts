/**
 * Mapa das APIs do Fluig que o `fluigctl api` e a aba "APIs" oferecem para chamar à mão, como num cliente de requisições.
 *
 * Cada entrada diz o método, o caminho (com `{parametro}` onde a pessoa preenche) e o EFEITO: `leitura` não altera nada no
 * servidor, `escrita` altera. É o efeito, e não o método, que decide o portão: o `POST` de consulta de dataset lê.
 * Quem usa também acha a entrada de uma chamada concreta (`acharEntrada`), então editar o caminho ou o corpo na tela não
 * troca o efeito, e um método ou caminho fora do mapa vale pelo método (só GET/HEAD/OPTIONS leem).
 *
 * `fonte`: "fluigctl" são os endpoints que o próprio fluigctl chama (e testa); "documentacao" vêm da documentação pública do
 * Fluig e não foram exercitados aqui: a versão do servidor pode variar, então confira a resposta.
 */
import { CATALOGO_ANTIGO } from './api-catalogo-antigo.js';
import { CATALOGO_OFICIAL } from './api-catalogo-oficial.js';

export type EfeitoDaApi = 'leitura' | 'escrita';

export interface ParametroDaApi {
  nome: string;
  descricao: string;
  exemplo?: string;
}

export interface EntradaDaApi {
  id: string;
  grupo: string;
  nome: string;
  metodo: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Com `{nome}` onde a pessoa preenche; o que vem depois do `?` não entra (vai em `query`). */
  caminho: string;
  descricao: string;
  efeito: EfeitoDaApi;
  fonte: 'fluigctl' | 'documentacao' | 'testado';
  query?: ParametroDaApi[];
  /** Exemplo do corpo (JSON ou XML) para a pessoa editar. */
  corpo?: string;
  tipoDoCorpo?: string;
  aviso?: string;
}

const JSON_CT = 'application/json';
const NAO_IMPRIMIR = 'Em produção só o terminal faz esta escrita, com a senha digitada.';

const wsdl = (servico: string, descricao: string): EntradaDaApi => ({
  id: `soap-${servico.replace(/^ECM/, '').replace(/Service$/, '').toLowerCase()}-wsdl`,
  grupo: 'SOAP (WSDL)', nome: `${servico} (WSDL)`, metodo: 'GET', caminho: `/webdesk/${servico}`,
  descricao: `${descricao} Lê o contrato do serviço SOAP; as operações em si pedem um envelope XML com usuário e senha, o que esta tela não monta.`,
  efeito: 'leitura', fonte: 'fluigctl', query: [{ nome: 'wsdl', descricao: 'Sem valor: pede o contrato (WSDL).', exemplo: '' }],
});

const MAPA_MANUAL: readonly EntradaDaApi[] = [
  // Sessão
  { id: 'sessao-ping', grupo: 'Sessão', nome: 'Ping', metodo: 'POST', caminho: '/portal/p/api/servlet/ping', descricao: 'Confere se a sessão está de pé: responde pong.', efeito: 'leitura', fonte: 'fluigctl' },
  { id: 'sessao-usuario-por-login', grupo: 'Sessão', nome: 'Usuário por login', metodo: 'GET', caminho: '/portal/api/rest/wcmservice/rest/user/findUserByLogin', descricao: 'O usuário (tenantId e userCode) de um login.', efeito: 'leitura', fonte: 'fluigctl', query: [{ nome: 'login', descricao: 'O login do usuário.', exemplo: 'admin' }] },

  // Datasets
  {
    id: 'dataset-consultar', grupo: 'Datasets', nome: 'Consultar dataset', metodo: 'POST', caminho: '/api/public/ecm/dataset/datasets',
    descricao: 'O mesmo que o DatasetFactory do navegador. Executa o script do dataset: um dataset que escreve, escreve. Dataset que não existe responde 200 com o content vazio.',
    efeito: 'leitura', fonte: 'fluigctl', tipoDoCorpo: JSON_CT,
    corpo: JSON.stringify({ name: 'colleague', fields: ['colleaguePK.colleagueId', 'colleagueName'], constraints: [{ _field: 'active', _initialValue: 'true', _finalValue: 'true', _type: 1, _likeSearch: false }], order: ['colleagueName'] }, null, 2),
  },
  // https://api.fluig.com/old/resource_DatasetServiceRest.html
  { id: 'antiga-datasetservicerest-editabledatasets-get', grupo: 'API pública antiga · DatasetServiceRest', nome: 'Cadastro para sincronização', metodo: 'GET', caminho: '/api/public/ecm/dataset/editable', descricao: 'O cadastro inclui o código do dataset. Use o registro exato para updateServerSync e resetCache.', query: [{ nome: 'datasetIds', descricao: 'ID do dataset', exemplo: 'dsExemplo' }], efeito: 'leitura', fonte: 'fluigctl' },
  { id: 'antiga-datasetservicerest-synchronizedataset-post', grupo: 'API pública antiga · DatasetServiceRest', nome: 'Sincronizar dataset (obsoleto)', metodo: 'POST', caminho: '/api/public/ecm/dataset/synchronizeDataset', descricao: 'O corpo é uma string JSON. A partir do Fluig 1.6.5 prefira /{datasetId}/synchronize.', tipoDoCorpo: JSON_CT, corpo: '"dsExemplo"', efeito: 'escrita', fonte: 'documentacao', aviso: NAO_IMPRIMIR },
  { id: 'antiga-datasetservicerest-synchronize-post', grupo: 'API pública antiga · DatasetServiceRest', nome: 'Sincronizar dataset pelo ID', metodo: 'POST', caminho: '/api/public/ecm/dataset/{datasetId}/synchronize', descricao: 'Solicita a sincronização sem corpo a partir do Fluig 1.6.5.', efeito: 'escrita', fonte: 'documentacao', aviso: NAO_IMPRIMIR },
  { id: 'dataset-sync-lista', grupo: 'Sincronização de datasets', nome: 'Listar datasets', metodo: 'GET', caminho: '/dataset/api/v1/datasets', descricao: 'Estado da sincronização e configuração móvel.', query: [{ nome: 'datasetId', descricao: 'ID do dataset', exemplo: 'dsExemplo' }], efeito: 'leitura', fonte: 'fluigctl' },
  { id: 'dataset-sync', grupo: 'Sincronização de datasets', nome: 'datasetSync', metodo: 'POST', caminho: '/ecm/api/rest/ecm/dataset/datasetSync', descricao: 'Iniciar a sincronização agora', fonte: 'fluigctl', efeito: 'escrita', aviso: NAO_IMPRIMIR, tipoDoCorpo: JSON_CT, corpo: '{"datasetId":"dsExemplo"}' },
  { id: 'dataset-sync-config', grupo: 'Sincronização de datasets', nome: 'updateServerSync', metodo: 'POST', caminho: '/ecm/api/rest/ecm/dataset/updateServerSync', descricao: 'Enviar o cadastro inteiro de editable com serverOffline atualizado. Desligar apaga o cache.', fonte: 'fluigctl', efeito: 'escrita', aviso: NAO_IMPRIMIR, tipoDoCorpo: JSON_CT },
  { id: 'dataset-sync-reset', grupo: 'Sincronização de datasets', nome: 'resetCache', metodo: 'POST', caminho: '/ecm/api/rest/ecm/dataset/resetCache', descricao: 'Apagar o cache. Envie o cadastro inteiro de editable.', fonte: 'fluigctl', efeito: 'escrita', aviso: NAO_IMPRIMIR, tipoDoCorpo: JSON_CT },
  { id: 'dataset-sync-mobile', grupo: 'Sincronização de datasets', nome: 'updateMobileSettings', metodo: 'POST', caminho: '/ecm/api/rest/ecm/dataset/updateMobileSettings', descricao: 'Enviar o cadastro da lista com mobileCache, offlineMobileCache e updateInterval em ms.', fonte: 'fluigctl', efeito: 'escrita', aviso: NAO_IMPRIMIR, tipoDoCorpo: JSON_CT },
  { id: 'job-listar', grupo: 'Sincronização de datasets', nome: 'getJobs', metodo: 'GET', caminho: '/ecm/api/rest/ecm/jobscheduler/getJobs', descricao: 'Listar jobs do agendador. Use page=1 e rows=200.', fonte: 'fluigctl', efeito: 'leitura' },
  { id: 'job-adicionar', grupo: 'Sincronização de datasets', nome: 'addJob', metodo: 'POST', caminho: '/ecm/api/rest/ecm/jobscheduler/addJob/', descricao: 'Agendar sincronização de dataset', fonte: 'fluigctl', efeito: 'escrita', aviso: NAO_IMPRIMIR, tipoDoCorpo: JSON_CT, corpo: '{"description":"Diário","expression":"0 0 2 * * ?","jobType":"23","datasetId":"dsExemplo"}' },
  { id: 'job-rodar', grupo: 'Sincronização de datasets', nome: 'runJob', metodo: 'POST', caminho: '/ecm/api/rest/ecm/jobscheduler/runJob', descricao: 'Disparar jobs pelos IDs', fonte: 'fluigctl', efeito: 'escrita', aviso: NAO_IMPRIMIR, tipoDoCorpo: JSON_CT, corpo: '["idDoJob"]' },
  { id: 'job-apagar', grupo: 'Sincronização de datasets', nome: 'deleteJob', metodo: 'DELETE', caminho: '/ecm/api/rest/ecm/jobscheduler/deleteJob/', descricao: 'Excluir um agendamento', fonte: 'fluigctl', efeito: 'escrita', aviso: NAO_IMPRIMIR, tipoDoCorpo: JSON_CT, corpo: '{"toDelete":[{"jobId":"idDoJob","jobType":23}]}' },
  { id: 'dataset-carregar', grupo: 'Datasets', nome: 'Ler o código de um dataset', metodo: 'GET', caminho: '/ecm/api/rest/ecm/dataset/loadDataset', descricao: 'O cadastro de um dataset customizado: descrição e código (impl).', efeito: 'leitura', fonte: 'fluigctl', query: [{ nome: 'datasetId', descricao: 'O nome do dataset.', exemplo: 'dsFluigctlSql' }] },

  // Solicitações
  { id: 'solicitacao-buscar', grupo: 'Solicitações', nome: 'Buscar solicitação', metodo: 'GET', caminho: '/process-management/api/v2/requests', descricao: 'Procura solicitações; com processInstanceId devolve uma. expand=formFields traz os campos do formulário (dados pessoais podem estar ali).', efeito: 'leitura', fonte: 'fluigctl', query: [{ nome: 'processInstanceId', descricao: 'O número da solicitação.', exemplo: '14693' }, { nome: 'expand', descricao: 'O que trazer junto.', exemplo: 'formFields' }] },
  { id: 'solicitacao-abrir', grupo: 'Solicitações', nome: 'Abrir solicitação', metodo: 'POST', caminho: '/process-management/api/v2/processes/{processId}/start', descricao: 'Abre uma solicitação do processo. Escreve no servidor.', efeito: 'escrita', fonte: 'fluigctl', tipoDoCorpo: JSON_CT, corpo: JSON.stringify({ targetState: 5, targetAssignee: 'admin', subProcessTargetState: 0, comment: '', formFields: {} }, null, 2), aviso: NAO_IMPRIMIR },
  { id: 'solicitacao-movimentar', grupo: 'Solicitações', nome: 'Movimentar solicitação', metodo: 'POST', caminho: '/process-management/api/v2/requests/{processInstanceId}/move', descricao: 'Move a solicitação para outra atividade. Escreve no servidor.', efeito: 'escrita', fonte: 'fluigctl', tipoDoCorpo: JSON_CT, corpo: JSON.stringify({ movementSequence: 1, assignee: 'admin', targetState: 5, targetAssignee: 'admin', comment: '' }, null, 2), aviso: NAO_IMPRIMIR },
  { id: 'processo-listar', grupo: 'Solicitações', nome: 'Listar processos', metodo: 'GET', caminho: '/process-management/api/v2/processes', descricao: 'Os processos publicados.', efeito: 'leitura', fonte: 'documentacao', query: [{ nome: 'pageSize', descricao: 'Itens por página.', exemplo: '50' }, { nome: 'page', descricao: 'A página (de 1).', exemplo: '1' }] },
  { id: 'processo-obter', grupo: 'Solicitações', nome: 'Um processo', metodo: 'GET', caminho: '/process-management/api/v2/processes/{processId}', descricao: 'Os dados de um processo.', efeito: 'leitura', fonte: 'documentacao' },
  { id: 'tarefa-listar', grupo: 'Solicitações', nome: 'Listar tarefas', metodo: 'GET', caminho: '/process-management/api/v2/tasks', descricao: 'As tarefas pendentes do usuário da conexão.', efeito: 'leitura', fonte: 'documentacao', query: [{ nome: 'pageSize', descricao: 'Itens por página.', exemplo: '50' }] },

  // Documentos
  { id: 'documento-ativo', grupo: 'Documentos', nome: 'Documento ativo', metodo: 'GET', caminho: '/api/public/ecm/document/activedocument/{documentId}', descricao: 'A versão ativa de um documento (formulário, anexo, pasta).', efeito: 'leitura', fonte: 'fluigctl' },

  // Eventos globais
  { id: 'evento-listar', grupo: 'Eventos globais', nome: 'Listar eventos globais', metodo: 'GET', caminho: '/ecm/api/rest/ecm/globalevent/getEventList', descricao: 'Os eventos globais e o código de cada um.', efeito: 'leitura', fonte: 'fluigctl' },
  { id: 'evento-salvar', grupo: 'Eventos globais', nome: 'Salvar eventos globais', metodo: 'POST', caminho: '/ecm/api/rest/ecm/globalevent/saveEventList', descricao: 'Grava (e compila) a lista de eventos globais. Escreve no servidor e vale para todos os processos.', efeito: 'escrita', fonte: 'fluigctl', tipoDoCorpo: JSON_CT, corpo: '[]', aviso: NAO_IMPRIMIR },
  { id: 'evento-remover', grupo: 'Eventos globais', nome: 'Remover evento global', metodo: 'POST', caminho: '/ecm/api/rest/ecm/globalevent/deleteGlobalEvent', descricao: 'Remove um evento global. Escreve no servidor.', efeito: 'escrita', fonte: 'fluigctl', tipoDoCorpo: JSON_CT, corpo: JSON.stringify({ globalEventPK: { eventId: 'nomeDoEvento' } }, null, 2), aviso: NAO_IMPRIMIR },

  // Mecanismos de atribuição
  { id: 'mecanismo-listar', grupo: 'Mecanismos', nome: 'Listar mecanismos de atribuição', metodo: 'GET', caminho: '/ecm/api/rest/ecm/mechanism/getCustomAttributionMechanismList', descricao: 'Os mecanismos de atribuição customizados.', efeito: 'leitura', fonte: 'fluigctl' },
  { id: 'mecanismo-criar', grupo: 'Mecanismos', nome: 'Criar mecanismo', metodo: 'POST', caminho: '/ecm/api/rest/ecm/mechanism/createAttributionMechanism', descricao: 'Cria um mecanismo de atribuição. Escreve no servidor.', efeito: 'escrita', fonte: 'fluigctl', tipoDoCorpo: JSON_CT, corpo: '{}', aviso: NAO_IMPRIMIR },
  { id: 'mecanismo-atualizar', grupo: 'Mecanismos', nome: 'Atualizar mecanismo', metodo: 'POST', caminho: '/ecm/api/rest/ecm/mechanism/updateAttributionMechanism', descricao: 'Atualiza um mecanismo. Escreve no servidor.', efeito: 'escrita', fonte: 'fluigctl', tipoDoCorpo: JSON_CT, corpo: '{}', aviso: NAO_IMPRIMIR },
  { id: 'mecanismo-remover', grupo: 'Mecanismos', nome: 'Remover mecanismo', metodo: 'POST', caminho: '/ecm/api/rest/ecm/mechanism/deleteAttributionMechanism', descricao: 'Remove um mecanismo. Escreve no servidor.', efeito: 'escrita', fonte: 'fluigctl', tipoDoCorpo: JSON_CT, corpo: '{}', aviso: NAO_IMPRIMIR },

  // Widgets
  { id: 'widget-enviar', grupo: 'Widgets', nome: 'Enviar pacote (.war/.ear)', metodo: 'POST', caminho: '/portal/api/rest/wcmservice/rest/product/uploadfile', descricao: 'Instala um pacote enviado em multipart. Escreve no servidor; esta tela não envia arquivo, use fluigctl push widget.', efeito: 'escrita', fonte: 'fluigctl', aviso: NAO_IMPRIMIR },

  // SOAP: só os contratos
  wsdl('ECMDatasetService', 'Datasets: listar, ler e gravar.'),
  wsdl('ECMCardIndexService', 'Formulários: criar, atualizar e listar.'),
  wsdl('ECMWorkflowEngineService', 'Solicitações e processos: iniciar, mover, cancelar e ler a definição.'),
  wsdl('ECMGroupService', 'Grupos.'),
  wsdl('ECMColleagueGroupService', 'Usuários nos grupos.'),
  wsdl('ECMGlobalParamService', 'Parâmetros globais.'),
  wsdl('ECMBusinessPeriodService', 'Períodos de negócio.'),
];

const semNomes = (caminho: string): string => caminho.replace(/\{[^}]+\}/g, '{}');

const chaveDe = (e: { metodo: string; caminho: string }): string => `${e.metodo} ${semNomes(e.caminho)}`;

/** Junta as listas na ordem dada; quem repete o método e o caminho de uma anterior (ou de si mesma) fica de fora. */
function juntar(...listas: ReadonlyArray<readonly EntradaDaApi[]>): readonly EntradaDaApi[] {
  const vistas = new Set<string>();
  const saida: EntradaDaApi[] = [];
  for (const lista of listas) for (const e of lista) { const k = chaveDe(e); if (!vistas.has(k)) { vistas.add(k); saida.push(e); } }
  return saida;
}

/**
 * O mapa inteiro, em ordem de confiança: as entradas à mão (as que o fluigctl chama, testadas), as da documentação oficial atual
 * (api-catalogo-oficial.ts, dos swagger.json do Fluig) e as da documentação antiga, a API pública sob /api/public
 * (api-catalogo-antigo.ts). Quando duas descrevem o mesmo método e caminho, vale a primeira.
 */
export const CATALOGO_DE_APIS: readonly EntradaDaApi[] = juntar(MAPA_MANUAL, CATALOGO_OFICIAL, CATALOGO_ANTIGO);

const regexDoCaminho = (caminho: string): RegExp =>
  new RegExp(`^${caminho.split(/\{[^}]+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}/?$`);

const REGEX = new Map(CATALOGO_DE_APIS.map((e) => [e.id, regexDoCaminho(e.caminho)]));

export function entradaPorId(id: string): EntradaDaApi | undefined {
  return CATALOGO_DE_APIS.find((e) => e.id === id);
}

/** A entrada do mapa que casa com o método e o caminho (sem a query); se mais de uma casa, a que escreve. */
export function acharEntrada(metodo: string, caminho: string): EntradaDaApi | undefined {
  const sem = caminho.split(/[?#]/, 1)[0] ?? '';
  const casam = CATALOGO_DE_APIS.filter((e) => e.metodo === metodo.toUpperCase() && REGEX.get(e.id)!.test(sem));
  // Um caminho fixo e um com {parametro} podem casar com a mesma chamada: na dúvida vale a que escreve, o lado seguro.
  return casam.find((e) => e.efeito === 'escrita') ?? casam[0];
}

/**
 * O efeito de uma chamada: o do mapa quando ela casa com uma entrada; fora do mapa, só GET, HEAD e OPTIONS leem.
 * O caminho pode trazer `..` ou `%2e%2e` para sair de uma entrada de leitura e bater noutra rota: quem chama já recusou isso.
 */
export function efeitoDaRequisicao(metodo: string, caminho: string): EfeitoDaApi {
  const m = metodo.toUpperCase();
  const entrada = acharEntrada(m, caminho);
  if (entrada) return entrada.efeito;
  return m === 'GET' || m === 'HEAD' || m === 'OPTIONS' ? 'leitura' : 'escrita';
}

/**
 * O efeito do `api call` visto só pelos argumentos, para o diário e o portão do agente: `servidor` quando escreve, ou quando
 * não dá para saber (o lado seguro). Usa a mesma regra de `efeitoDaRequisicao`, então os dois nunca discordam.
 */
export function efeitoDosOperandos(operandos: readonly string[]): 'leitura' | 'servidor' {
  const [a, b] = operandos;
  if (operandos.length === 1 && a !== undefined) {
    const e = entradaPorId(a);
    return e && e.efeito === 'leitura' ? 'leitura' : 'servidor';
  }
  if (operandos.length === 2 && a !== undefined && b !== undefined) return efeitoDaRequisicao(a, b) === 'leitura' ? 'leitura' : 'servidor';
  return 'servidor';
}
