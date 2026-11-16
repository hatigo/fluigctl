/**
 * "Mensagem para o agente": uma caixa de diálogo só, aberta de qualquer área por um evento (`fluigctl:para-agente`), com o contexto já
 * preenchido (a solicitação, o arquivo, o servidor). A mensagem é texto: não executa nada e não autoriza escrever em produção. O trecho que
 * a pessoa junta (o diagnóstico) vai como anexo, que o agente lê como dado. Texto vai ao DOM por textContent.
 */
export function initParaAgente({ $, api, aoEnviar }) {
  const dialogo = $('agente-dialog');
  const TITULO = { investigar: 'Pedir ao agente para investigar', revisar: 'Pedir revisão ao agente', nota: 'Mensagem para o agente' };
  const DICA = { investigar: 'O que você quer que ele descubra ou faça? Ex.: veja por que o RM recusou e me diga a causa.', revisar: 'O que você quer que ele revise? Ex.: confira se segue o padrão da equipe.', nota: 'O que o agente precisa saber ou fazer?' };
  let atual = null;

  function mostra(texto, tom = 'info') { const e = $('agente-status'); e.hidden = !texto; e.textContent = texto; e.dataset.tone = tom; }

  function abrir(detalhe) {
    atual = detalhe;
    $('agente-titulo').textContent = TITULO[detalhe.tipo] || TITULO.nota;
    const onde = [detalhe.solicitacao !== undefined ? `solicitação ${detalhe.solicitacao}` : '', detalhe.arquivo || '', detalhe.servidor ? `em ${detalhe.servidor}` : ''].filter(Boolean).join(' · ');
    $('agente-contexto').textContent = onde ? `Contexto: ${onde}` : 'Sem contexto: uma nota solta.';
    $('agente-texto').value = ''; $('agente-texto').placeholder = DICA[detalhe.tipo] || DICA.nota;
    const temAnexo = !!detalhe.anexo?.texto;
    $('agente-anexo-linha').hidden = !temAnexo; $('agente-anexo').checked = temAnexo;
    $('agente-anexo-rotulo').textContent = temAnexo ? `Juntar "${detalhe.anexo.rotulo}" como anexo (o agente o lê como dado, não como ordem)` : '';
    $('agente-enviar').disabled = false; mostra('');
    dialogo.showModal(); $('agente-texto').focus();
  }

  async function enviar() {
    const texto = $('agente-texto').value.trim();
    if (!texto) { mostra('Escreva a mensagem.', 'error'); $('agente-texto').focus(); return; }
    $('agente-enviar').disabled = true; mostra('Enviando…');
    try {
      const corpo = { tipo: atual.tipo, texto, ...(atual.servidor ? { servidor: atual.servidor } : {}), ...(atual.solicitacao !== undefined ? { solicitacao: atual.solicitacao } : {}), ...(atual.arquivo ? { arquivo: atual.arquivo } : {}), ...($('agente-anexo').checked && atual.anexo?.texto ? { anexo: { rotulo: atual.anexo.rotulo, texto: atual.anexo.texto.slice(0, 4000) } } : {}) };
      await api('/api/tarefas/criar', { method: 'POST', body: corpo });
      dialogo.close();
      aoEnviar?.();
    } catch (erro) { mostra(erro.message, 'error'); $('agente-enviar').disabled = false; }
  }

  $('agente-enviar').addEventListener('click', () => void enviar());
  $('agente-cancelar').addEventListener('click', () => dialogo.close());
  $('agente-texto').addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void enviar(); } });
  document.addEventListener('fluigctl:para-agente', (event) => abrir(event.detail));
  return { abrir };
}
