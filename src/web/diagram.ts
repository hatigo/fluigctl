import { lerDiagrama } from '../push/diagram/modelo.js';
import { gerarSvg } from '../push/diagram/svg.js';
import { PROJECT_LIMITS, ProjectError, type ProjectFile } from './project.js';

/** Reuse the existing pure renderer, not the viewer server or its editor routes. */
export function renderProjectDiagram(file: ProjectFile) {
  if (!file.path.toLowerCase().endsWith('.process')) throw new ProjectError(400, 'Selecione um diagrama .process.');
  if (file.kind !== 'text') throw new ProjectError(422, file.kind === 'too-large'
    ? `Diagrama acima do limite de ${PROJECT_LIMITS.diagramBytes / (1024 * 1024)} MiB: não exibido.`
    : 'O diagrama precisa ser um arquivo de texto UTF-8.');
  try {
    const model = lerDiagrama(file.content);
    if (!model.caixas.size || model.objetos.length > PROJECT_LIMITS.diagramObjects) throw new Error('Invalid drawing');
    const coordinate = (value: number) => Number.isFinite(value) && Math.abs(value) <= 100_000;
    for (const box of model.caixas.values()) {
      if (![box.absX, box.absY, box.largura, box.altura].every(coordinate) || box.largura <= 0 || box.altura <= 0) throw new Error('Invalid geometry');
    }
    for (const points of model.dobras.values()) {
      if (points.some((p) => !coordinate(p.x) || !coordinate(p.y))) throw new Error('Invalid geometry');
    }
    for (const icons of model.icones.values()) {
      if (icons.some((p) => !coordinate(p.absX) || !coordinate(p.absY))) throw new Error('Invalid geometry');
    }
    const svg = gerarSvg(model);
    // A pictogram can contain orphan/unsupported boxes but draw nothing. Check
    // primitives emitted by the existing renderer instead of duplicating its types.
    if (!/<(?:rect|ellipse|polygon|path)\b/.test(svg)) throw new Error('No drawable forms');
    const dimensions = /<svg\b[^>]*\bwidth="([^"]+)" height="([^"]+)"/.exec(svg);
    const width = Number(dimensions?.[1]);
    const height = Number(dimensions?.[2]);
    if (![width, height].every((v) => Number.isFinite(v) && v > 0 && v <= 100_000) || Buffer.byteLength(svg) > PROJECT_LIMITS.diagramSvgBytes) throw new Error('Drawing exceeds limits');
    return { kind: 'diagram' as const, path: file.path, size: file.size, revision: file.revision, svg, width, height };
  } catch {
    // Do not echo XML fragments, attributes or absolute paths in an error.
    throw new ProjectError(422, 'Não foi possível desenhar este .process: arquivo inválido, sem formas ou com geometria fora dos limites.');
  }
}
