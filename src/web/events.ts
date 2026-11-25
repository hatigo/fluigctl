import { mkdirSync, watch, type FSWatcher } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';

import { pastaDoDiario } from '../diario.js';
import { pastaDasPerguntas } from '../perguntas.js';
import { arquivoDaPolitica } from '../politica.js';
import { pastaDasPropostas } from '../propostas.js';
import { pastaDasTarefas } from '../tarefas.js';

export type CanalDeEvento = 'pendentes' | 'atividade' | 'politica';

/**
 * Canal SSE (`/api/events`) para a UI local reagir na hora quando um agente propõe, pergunta, executa um comando ou quando a política muda.
 * Os watchers de disco só sobem enquanto há pelo menos um navegador conectado e são encerrados no `close()` (ou quando o último cliente sai).
 */
export function eventosDaTela() {
  const clientes = new Set<ServerResponse>();
  const watchers: FSWatcher[] = [];
  const pendentes = new Map<CanalDeEvento, ReturnType<typeof setTimeout>>();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let encerrado = false;

  function enviar(canal: CanalDeEvento): void {
    const quadro = `event: estado\ndata: ${JSON.stringify({ canal })}\n\n`;
    for (const res of [...clientes]) {
      try { res.write(quadro); } catch { clientes.delete(res); }
    }
  }

  function agendar(canal: CanalDeEvento): void {
    if (encerrado || clientes.size === 0) return;
    if (pendentes.has(canal)) return;
    pendentes.set(canal, setTimeout(() => { pendentes.delete(canal); enviar(canal); }, 120));
  }

  function observar(pasta: string, canal: CanalDeEvento, filtro?: (nome: string | null) => boolean): void {
    try {
      mkdirSync(pasta, { recursive: true, mode: 0o700 });
      const w = watch(pasta, (_evento, nome) => {
        if (filtro && !filtro(nome ? String(nome) : null)) return;
        agendar(canal);
      });
      w.on('error', () => { /* fallback de polling da UI segue funcionando */ });
      w.unref();
      watchers.push(w);
    } catch { /* pasta indisponível: o polling da UI cobre */ }
  }

  function iniciarWatchers(): void {
    if (watchers.length > 0 || encerrado) return;
    observar(pastaDasPropostas(), 'pendentes');
    observar(pastaDasPerguntas(), 'pendentes');
    observar(pastaDasTarefas(), 'pendentes');
    observar(pastaDoDiario(), 'atividade');
    observar(dirname(arquivoDaPolitica()), 'politica', (n) => !n || n.startsWith('policy.json'));
    heartbeat = setInterval(() => {
      for (const res of [...clientes]) {
        try { res.write(': ping\n\n'); } catch { clientes.delete(res); }
      }
    }, 25_000);
    heartbeat.unref();
  }

  function pararWatchers(): void {
    for (const t of pendentes.values()) clearTimeout(t);
    pendentes.clear();
    if (heartbeat) { clearInterval(heartbeat); heartbeat = undefined; }
    while (watchers.length > 0) { try { watchers.pop()!.close(); } catch { /* ignora */ } }
  }

  return {
    conectar(req: IncomingMessage, res: ServerResponse): void {
      if (encerrado) { res.writeHead(503); res.end(); return; }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        'connection': 'keep-alive',
        'x-accel-buffering': 'no',
      });
      res.write(': conectado\n\n');
      clientes.add(res);
      iniciarWatchers();
      const sair = () => {
        clientes.delete(res);
        if (clientes.size === 0) pararWatchers();
      };
      req.once('close', sair);
      res.once('close', sair);
    },

    notificar(canal: CanalDeEvento): void {
      agendar(canal);
    },

    close(): void {
      encerrado = true;
      pararWatchers();
      for (const res of [...clientes]) { try { res.end(); } catch { /* ignora */ } }
      clientes.clear();
    },
  };
}
