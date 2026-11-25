/*
 * Leitura do fim do server.log do Fluig, para o fluigctl (`fluigctl logs`). Instalado por
 * `fluigctl logs install`; nao edite no servidor.
 *
 * Controle de acesso: exige usuario autenticado (WKUser) que seja administrador ativo do Fluig
 * (colleague.adminUser = true) ou membro do grupo "fluigctl" (colleagueGroup). Usuarios comuns recebem
 * STATUS=ERROR sem abrir o server.log. OPERACAO=VERSAO devolve apenas o numero da versao. Le so o arquivo
 * server.log da pasta de logs do servidor (jboss.server.log.dir); nenhum caminho vem de fora.
 *
 * Constraints (initialValue):
 *   OPERACAO      "VERSAO" devolve so a versao deste script (coluna VERSAO).
 *   LINHAS        maximo de entradas devolvidas, as ultimas (padrao 200, maximo 5000). Uma entrada e a linha
 *                 com data e hora mais as linhas de continuacao (a pilha de uma excecao).
 *   GREP          so as entradas que contem este texto (sem diferenciar maiusculas; texto simples, nao regex).
 *   NIVEL         so as entradas deste nivel ou acima: TRACE, DEBUG, INFO, WARN, ERROR, FATAL.
 *   DESDE_MIN     so as entradas dos ultimos N minutos.
 *   A_PARTIR_DE   posicao em bytes devolvida pela chamada anterior: le so o que foi escrito depois (--follow).
 * Retorno: colunas TIPO, POSICAO, TAMANHO, ROTACIONADO, PULADO, ARQUIVO, TEXTO. A primeira linha e TIPO=META
 * (POSICAO para a proxima chamada; ROTACIONADO=1 se o arquivo foi trocado; PULADO = bytes que nao couberam em 4 MB);
 * depois, uma linha TIPO=LOG por entrada. Em falha, uma linha STATUS=ERROR / MESSAGE=<texto> (nunca lanca).
 */
var VERSAO_FLUIGCTL_LOG = "2";
var GRUPO_PERMITIDO = "fluigctl";
var LINHAS_PADRAO = 200;
var LINHAS_MAXIMO = 5000;
var BYTES_MAXIMO = 4 * 1024 * 1024;
var TEXTO_MAXIMO = 20000;
var ARQUIVO_DE_LOG = "server.log";
var NIVEIS = { TRACE: 1, DEBUG: 2, INFO: 3, WARN: 4, WARNING: 4, ERROR: 5, SEVERE: 5, FATAL: 6 };

function createDataset(fields, constraints, sortFields) {
    try {
        var operacao = String(constraintValue(constraints, "OPERACAO", "")).toUpperCase();
        if (operacao == "VERSAO") {
            var versao = DatasetBuilder.newDataset();
            versao.addColumn("VERSAO");
            versao.addRow([VERSAO_FLUIGCTL_LOG]);
            return versao;
        }
        verificarPermissao();
        var pasta = java.lang.System.getProperty("jboss.server.log.dir");
        if (pasta == null) throw "Nao achei a pasta de logs do servidor (jboss.server.log.dir).";
        var arquivo = new java.io.File(String(pasta), ARQUIVO_DE_LOG);
        if (!arquivo.isFile()) throw "Nao achei o " + ARQUIVO_DE_LOG + " em " + String(pasta) + ".";
        var linhas = inteiro(constraintValue(constraints, "LINHAS", LINHAS_PADRAO), LINHAS_PADRAO);
        if (linhas < 1) linhas = LINHAS_PADRAO;
        if (linhas > LINHAS_MAXIMO) linhas = LINHAS_MAXIMO;
        var nivelTexto = String(constraintValue(constraints, "NIVEL", "")).toUpperCase();
        var nivel = 0;
        if (nivelTexto != "") {
            nivel = NIVEIS[nivelTexto] || 0;
            if (nivel == 0) throw "NIVEL deve ser TRACE, DEBUG, INFO, WARN, ERROR ou FATAL.";
        }
        var desdeMin = inteiro(constraintValue(constraints, "DESDE_MIN", 0), 0);
        var aPartirDeTexto = String(constraintValue(constraints, "A_PARTIR_DE", ""));
        var aPartirDe = aPartirDeTexto == "" ? -1 : inteiro(aPartirDeTexto, -1);
        return ler(arquivo, {
            linhas: linhas,
            grep: String(constraintValue(constraints, "GREP", "")).toLowerCase(),
            nivel: nivel,
            desdeMin: desdeMin,
            aPartirDe: aPartirDe
        });
    } catch (e) {
        log.error("### dsFluigctlLog - erro: " + e);
        return datasetDeErro(e);
    }
}

function verificarPermissao() {
    var bruto = typeof getValue == "function" ? getValue("WKUser") : null;
    var usuario = bruto == null ? "" : String(bruto).trim();
    if (usuario == "") throw "Acesso negado: usuario nao identificado (WKUser vazio).";
    if (ehAdministrador(usuario) || estaNoGrupo(usuario, GRUPO_PERMITIDO)) return;
    throw "Acesso negado para o usuario " + usuario + ": e preciso ser administrador do Fluig ou pertencer ao grupo " + GRUPO_PERMITIDO + ".";
}

function ehAdministrador(usuario) {
    if (typeof DatasetFactory == "undefined" || DatasetFactory == null || typeof ConstraintType == "undefined" || ConstraintType == null) return false;
    try {
        var c1 = DatasetFactory.createConstraint("colleaguePK.colleagueId", usuario, usuario, ConstraintType.MUST);
        var c2 = DatasetFactory.createConstraint("active", "true", "true", ConstraintType.MUST);
        var ds = DatasetFactory.getDataset("colleague", ["adminUser"], [c1, c2], null);
        if (ds == null || ds.rowsCount < 1) return false;
        var admin = ds.getValue(0, "adminUser");
        return admin === true || String(admin).toLowerCase() == "true";
    } catch (e) {
        log.error("dsFluigctlLog verificar admin: " + e);
        return false;
    }
}

function estaNoGrupo(usuario, grupo) {
    if (grupo == "" || typeof DatasetFactory == "undefined" || DatasetFactory == null || typeof ConstraintType == "undefined" || ConstraintType == null) return false;
    try {
        var c1 = DatasetFactory.createConstraint("colleagueGroupPK.colleagueId", usuario, usuario, ConstraintType.MUST);
        var c2 = DatasetFactory.createConstraint("colleagueGroupPK.groupId", grupo, grupo, ConstraintType.MUST);
        var ds = DatasetFactory.getDataset("colleagueGroup", null, [c1, c2], null);
        return ds != null && ds.rowsCount > 0;
    } catch (e) {
        log.error("dsFluigctlLog verificar grupo: " + e);
        return false;
    }
}

function constraintValue(constraints, fieldName, defaultValue) {
    if (constraints != null && constraints.length) {
        for (var i = 0; i < constraints.length; i++) {
            if (String(constraints[i].fieldName || "").toUpperCase() == String(fieldName || "").toUpperCase()) {
                var value = constraints[i].initialValue;
                if (value == null || String(value).trim() === "") return defaultValue;
                return value;
            }
        }
    }
    return defaultValue;
}

function inteiro(valor, padrao) {
    var n = parseInt(String(valor), 10);
    return isNaN(n) ? padrao : n;
}

function ler(arquivo, o) {
    var raf = new java.io.RandomAccessFile(arquivo, "r");
    try {
        var tamanho = Number(raf.length());
        var inicio, rotacionado = 0, pulado = 0;
        if (o.aPartirDe < 0) {
            inicio = Math.max(0, tamanho - BYTES_MAXIMO);
        } else if (o.aPartirDe > tamanho) {
            // O arquivo e menor do que a posicao anterior: foi trocado (rotacao). Le do fim para tras, como na primeira vez.
            rotacionado = 1;
            inicio = Math.max(0, tamanho - BYTES_MAXIMO);
        } else {
            inicio = o.aPartirDe;
            if (tamanho - inicio > BYTES_MAXIMO) {
                pulado = tamanho - inicio - BYTES_MAXIMO;
                inicio = tamanho - BYTES_MAXIMO;
            }
        }
        var quantidade = tamanho - inicio;
        var bytes = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, quantidade);
        raf.seek(inicio);
        raf.readFully(bytes);
        // So vai ate a ultima quebra de linha: o que o servidor esta escrevendo agora fica para a proxima chamada.
        var consumido = quantidade;
        while (consumido > 0 && bytes[consumido - 1] != 10) consumido--;
        var primeiro = 0;
        // Comecou no meio do arquivo (leitura do fim, ou salto): a primeira linha pode estar cortada. Descarta.
        if ((o.aPartirDe < 0 || rotacionado == 1 || pulado > 0) && inicio > 0) {
            while (primeiro < consumido && bytes[primeiro] != 10) primeiro++;
            primeiro++;
        }
        var texto = "";
        if (consumido > primeiro) {
            texto = String(new java.lang.String(bytes, primeiro, consumido - primeiro, "UTF-8"));
        }
        var dataset = DatasetBuilder.newDataset();
        var colunas = ["TIPO", "POSICAO", "TAMANHO", "ROTACIONADO", "PULADO", "ARQUIVO", "TEXTO"];
        for (var c = 0; c < colunas.length; c++) dataset.addColumn(colunas[c]);
        dataset.addRow(["META", String(inicio + consumido), String(tamanho), String(rotacionado), String(pulado), String(arquivo.getPath()), ""]);
        var entradas = entradasDe(texto);
        var escolhidas = [];
        for (var i = 0; i < entradas.length; i++) {
            if (passa(entradas[i], o)) escolhidas.push(entradas[i]);
        }
        var de = escolhidas.length > o.linhas ? escolhidas.length - o.linhas : 0;
        for (var j = de; j < escolhidas.length; j++) {
            var t = escolhidas[j].texto;
            if (t.length > TEXTO_MAXIMO) t = t.substring(0, TEXTO_MAXIMO) + " [... cortado]";
            dataset.addRow(["LOG", "", "", "", "", "", t]);
        }
        return dataset;
    } finally {
        try { raf.close(); } catch (e1) { /* ignora */ }
    }
}

// Linha que abre uma entrada: data e hora (a data pode faltar) e milissegundos, como o WildFly escreve.
var ABRE_ENTRADA = /^(?:(\d{4})-(\d{2})-(\d{2})[ T])?(\d{2}):(\d{2}):(\d{2})[,.]\d{3}\b/;
var NIVEL_NA_LINHA = /\b(TRACE|DEBUG|INFO|WARNING|WARN|ERROR|SEVERE|FATAL)\b/;

function entradasDe(texto) {
    var linhas = texto.split("\n");
    var entradas = [];
    var atual = null;
    for (var i = 0; i < linhas.length; i++) {
        var linha = linhas[i].replace(/\r$/, "");
        if (i == linhas.length - 1 && linha == "") break;
        var abre = ABRE_ENTRADA.exec(linha);
        if (abre) {
            atual = { texto: linha, abre: abre, cabecalho: linha };
            entradas.push(atual);
        } else if (atual != null) {
            atual.texto += "\n" + linha;
        } else {
            // Continuacao de uma entrada que comecou antes do que foi lido.
            atual = { texto: linha, abre: null, cabecalho: "" };
            entradas.push(atual);
        }
    }
    return entradas;
}

function passa(entrada, o) {
    var temFiltro = o.grep != "" || o.nivel > 0 || o.desdeMin > 0;
    if (entrada.abre == null) return !temFiltro;
    if (o.grep != "" && entrada.texto.toLowerCase().indexOf(o.grep) < 0) return false;
    if (o.nivel > 0) {
        var m = NIVEL_NA_LINHA.exec(entrada.cabecalho.substring(0, 80));
        if (m == null || NIVEIS[m[1]] < o.nivel) return false;
    }
    if (o.desdeMin > 0) {
        var a = entrada.abre;
        var agora = new Date();
        var quando = new Date(a[1] ? parseInt(a[1], 10) : agora.getFullYear(), a[2] ? parseInt(a[2], 10) - 1 : agora.getMonth(), a[3] ? parseInt(a[3], 10) : agora.getDate(), parseInt(a[4], 10), parseInt(a[5], 10), parseInt(a[6], 10));
        // Sem data na linha, uma hora que ainda nao chegou hoje e de ontem.
        if (!a[1] && quando.getTime() > agora.getTime() + 60000) quando = new Date(quando.getTime() - 86400000);
        if (quando.getTime() < agora.getTime() - o.desdeMin * 60000) return false;
    }
    return true;
}

function datasetDeErro(e) {
    var erro = DatasetBuilder.newDataset();
    erro.addColumn("STATUS");
    erro.addColumn("MESSAGE");
    erro.addRow(["ERROR", String(e)]);
    return erro;
}
