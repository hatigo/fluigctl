import { lerXml, type No } from '../push/diagram/xml.js';
import { normalizar, semDeclaracaoXml } from '../push/process-events.js';

/**
 * Resumo do que a publicação de um processo muda no servidor: compara o XML que
 * o `push diagram` vai importar com a versão exportada do destino. Atividades e
 * ligações são comparadas pela sequência; scripts pelo texto normalizado como o
 * servidor guarda (ver `normalizar`).
 */
export interface ProcessReview {
  states: { added: string[]; removed: string[]; renamed: { from: string; to: string }[] };
  links: { added: number; removed: number };
  scripts: { changed: { id: string; local: string; remote: string }[]; added: string[]; removed: string[]; unchanged: number };
}

interface Summary { states: Map<string, string>; links: Set<string>; events: Map<string, string> }

const child = (no: No, nome: string): No | undefined => no.filhos.find((f) => f.nome === nome);
const text = (no: No | undefined, nome: string): string => (no ? child(no, nome)?.texto ?? '' : '');

function summarize(xml: string): Summary {
  const summary: Summary = { states: new Map(), links: new Set(), events: new Map() };
  const walk = (no: No): void => {
    const pk = child(no, 'processStatePK');
    if (pk && child(no, 'stateName')) summary.states.set(text(pk, 'sequence'), text(no, 'stateName'));
    if (child(no, 'initialStateSequence') && child(no, 'finalStateSequence')) summary.links.add(`${text(no, 'initialStateSequence')}>${text(no, 'finalStateSequence')}`);
    const event = child(no, 'workflowProcessEventPK');
    if (event) summary.events.set(text(event, 'eventId'), normalizar(text(no, 'eventDescription')));
    no.filhos.forEach(walk);
  };
  walk(lerXml(semDeclaracaoXml(xml)));
  return summary;
}

/** O XML exportado diz a própria codificação; sem declaração, UTF-8 (com recuo para Latin-1). */
export function decodeExport(bytes: Buffer): string {
  const declared = /^\s*<\?xml[^>]*encoding=["']([^"']+)["']/i.exec(bytes.subarray(0, 200).toString('latin1'))?.[1]?.toLowerCase();
  if (declared && /^(iso-8859-1|latin-?1|windows-1252)$/.test(declared)) return bytes.toString('latin1');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return bytes.toString('latin1'); }
}

const label = (sequence: string, name: string) => `${name || '(sem nome)'} (#${sequence})`;

export function reviewProcess(localXml: string, remoteXml: string): ProcessReview {
  const local = summarize(localXml), remote = summarize(remoteXml);
  const review: ProcessReview = { states: { added: [], removed: [], renamed: [] }, links: { added: 0, removed: 0 }, scripts: { changed: [], added: [], removed: [], unchanged: 0 } };
  for (const [sequence, name] of local.states) {
    const before = remote.states.get(sequence);
    if (before === undefined) review.states.added.push(label(sequence, name));
    else if (before !== name) review.states.renamed.push({ from: label(sequence, before), to: label(sequence, name) });
  }
  for (const [sequence, name] of remote.states) if (!local.states.has(sequence)) review.states.removed.push(label(sequence, name));
  for (const link of local.links) if (!remote.links.has(link)) review.links.added++;
  for (const link of remote.links) if (!local.links.has(link)) review.links.removed++;
  for (const [id, code] of [...local.events].sort(([a], [b]) => a.localeCompare(b))) {
    const before = remote.events.get(id);
    if (before === undefined) review.scripts.added.push(id);
    else if (before === code) review.scripts.unchanged++;
    else review.scripts.changed.push({ id, local: code, remote: before });
  }
  for (const id of [...remote.events.keys()].sort()) if (!local.events.has(id)) review.scripts.removed.push(id);
  return review;
}
