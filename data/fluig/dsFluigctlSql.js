/*
 * Consulta SQL somente leitura no banco do Fluig, para o fluigctl (`fluigctl sql run --server`, e a aba
 * "Consulta SQL" de `fluigctl ui`). Instalado por `fluigctl sql install`; nao edite no servidor.
 *
 * Controle de acesso: exige usuario autenticado (WKUser) que seja administrador ativo do Fluig
 * (colleague.adminUser = true) ou membro do grupo "fluigctl" (colleagueGroup). Usuarios comuns recebem
 * STATUS=ERROR sem abrir conexao com o banco. OPERACAO=VERSAO devolve apenas o numero da versao.
 *
 * Constraints (initialValue):
 *   QUERY_B64  SQL em base64 (UTF-8). Um unico SELECT ou WITH.
 *   LIMIT      maximo de linhas devolvidas (padrao 5000, maximo 20000).
 *   OPERACAO   "VERSAO" devolve so a versao deste script (coluna VERSAO), para o fluigctl saber se precisa atualizar.
 * Retorno: as colunas do SELECT, com todos os valores em texto (nulo vira ""). Em falha, uma linha
 * STATUS=ERROR / MESSAGE=<texto>, como os demais datasets (nunca lanca).
 * Rede de seguranca: conexao somente leitura quando o driver aceita, sem commit, rollback no fim, limite de tempo, limite
 * de linhas, de caracteres por celula (100 mil) e no total (8 milhoes).
 * O validador de SQL e uma LISTA DE PALAVRAS, nao uma garantia: o que ela esquecer passa. O banco e acessado com o usuario do
 * datasource do Fluig (normalmente com escrita); a barreira de verdade e restringir esse usuario a leitura.
 */
var VERSAO_FLUIGCTL_SQL = "3";
var GRUPO_PERMITIDO = "fluigctl";
var LIMITE_PADRAO = 5000;
var LIMITE_MAXIMO = 20000;
var TEMPO_LIMITE_SEGUNDOS = 60;
var JNDI_BANCO = "java:/jdbc/AppDS";
// Memoria: um SELECT pode devolver uma celula de 2 GB (REPLICATE) ou milhares de celulas grandes. Cada celula de texto
// e lida por fluxo, so ate CELULA_MAXIMA caracteres, e o resultado inteiro nao passa de TOTAL_MAXIMO.
var CELULA_MAXIMA = 100000;
var TOTAL_MAXIMO = 8000000;

function createDataset(fields, constraints, sortFields) {
    try {
        var operacao = String(constraintValue(constraints, "OPERACAO", "")).toUpperCase();
        if (operacao == "VERSAO") {
            var versao = DatasetBuilder.newDataset();
            versao.addColumn("VERSAO");
            versao.addRow([VERSAO_FLUIGCTL_SQL]);
            return versao;
        }
        verificarPermissao();
        var codificado = String(constraintValue(constraints, "QUERY_B64", ""));
        if (codificado == "") throw "Informe a constraint QUERY_B64 com o SQL em base64.";
        var sql = decodificar(codificado);
        validarSomenteConsulta(sql);
        var limite = parseInt(String(constraintValue(constraints, "LIMIT", LIMITE_PADRAO)), 10);
        if (isNaN(limite) || limite < 1) limite = LIMITE_PADRAO;
        if (limite > LIMITE_MAXIMO) limite = LIMITE_MAXIMO;
        log.info("dsFluigctlSql: consulta de " + sql.length + " caracteres, limite " + limite);
        return executar(sql, limite);
    } catch (e) {
        log.error("### dsFluigctlSql - erro: " + e);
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
        log.error("dsFluigctlSql verificar admin: " + e);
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
        log.error("dsFluigctlSql verificar grupo: " + e);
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

function decodificar(base64) {
    var bytes = java.util.Base64.getDecoder().decode(base64);
    return String(new java.lang.String(bytes, "UTF-8"));
}

// Mesma regra de validarSomenteConsulta (src/rm/sentenca.ts): le o SQL de uma passada, esvaziando comentarios,
// textos e identificadores entre aspas, para um nao esconder o outro (SELECT '--' ...; DROP ...).
function codigoSemTextos(sql) {
    var saida = "";
    var i = 0;
    while (i < sql.length) {
        var c = sql.charAt(i);
        if (c == "-" && sql.charAt(i + 1) == "-") {
            // O SQL Server termina o comentario em \r sozinho, nao so em \n: terminar em qualquer quebra faz este validador ver mais codigo, nunca menos.
            while (i < sql.length && !ehQuebraDeLinha(sql.charAt(i))) i++;
            saida += " ";
        } else if (c == "/" && sql.charAt(i + 1) == "*") {
            var nivel = 1;
            i += 2;
            while (i < sql.length && nivel > 0) {
                if (sql.charAt(i) == "/" && sql.charAt(i + 1) == "*") { nivel++; i += 2; }
                else if (sql.charAt(i) == "*" && sql.charAt(i + 1) == "/") { nivel--; i += 2; }
                else i++;
            }
            if (nivel > 0) throw "O SQL tem um comentario /* sem o */ que o feche.";
            saida += " ";
        } else if (c == "'" || c == '"' || c == "`" || c == "[") {
            var fecha = c == "[" ? "]" : c;
            i++;
            var fechou = false;
            while (i < sql.length) {
                var d = sql.charAt(i);
                if (d == "\\") throw "O SQL tem uma barra invertida dentro de um texto.";
                if (d == fecha) {
                    if (sql.charAt(i + 1) == fecha) { i += 2; continue; }
                    fechou = true;
                    i++;
                    break;
                }
                i++;
            }
            if (!fechou) throw "O SQL tem um texto ou identificador com " + c + " que nao fecha.";
            saida += c + fecha;
        } else {
            saida += c;
            i++;
        }
    }
    return saida;
}

function ehQuebraDeLinha(c) {
    return c == "\n" || c == "\r" || c == "\u2028" || c == "\u2029" || c == "\u0085";
}

// Mesma lista de PALAVRAS_PROIBIDAS em src/rm/sentenca.ts (o teste de paridade confronta as duas). E uma lista de palavras,
// nao uma garantia: o que ela esquecer passa. O banco e acessado com o usuario do datasource do Fluig; restringi-lo a leitura
// e a barreira de verdade. O limite da palavra nao e o \b: o T-SQL separa numero de palavra sem espaco (1=1DELETE), entao antes
// dela vale tudo que nao seja letra, _, @, # ou $, e depois dela tudo que nao seja letra, digito ou _.
var PALAVRAS_PROIBIDAS = [
    "insert", "update", "delete", "drop", "alter", "create", "truncate", "merge", "writetext", "updatetext",
    "readtext", "exec", "execute", "set", "declare", "print", "use", "begin", "commit", "rollback", "save",
    "raiserror", "throw", "goto", "return", "setuser", "revert", "checkpoint", "reconfigure", "grant", "revoke",
    "deny", "send", "receive", "enable", "disable", "open", "into", "waitfor", "dbcc", "openrowset", "openquery",
    "opendatasource", "bulk", "backup", "restore", "shutdown", "kill", "xlock", "updlock", "holdlock", "tablockx",
    "tablock", "paglock", "repeatableread", "serializable", "fn_trace_gettable", "fn_xe_file_target_read_file",
    "fn_get_audit_file", "fn_dump_dblog", "fn_dblog", "dm_os_enumerate_filesystem", "dm_os_file_exists",
    "xp_cmdshell", "sp_oacreate", "sp_executesql", "for\\s+update", "next\\s+value\\s+for"
];
var PROIBIDA = new RegExp("(^|[^A-Za-z_@#$])(" + PALAVRAS_PROIBIDAS.join("|") + ")(?![A-Za-z0-9_])", "i");

function validarSomenteConsulta(sql) {
    // trim() e linear; /^\s+|\s+$/ e quadratico: 200 mil espacos e um ";" travavam o servidor por segundos.
    if (String(sql).trim() == "") throw "O SQL esta vazio.";
    var limpo = codigoSemTextos(sql);
    if (!/^\s*(select|with)\b/i.test(limpo)) throw "O SQL deve comecar com SELECT (ou WITH).";
    if (/;\s*\S/.test(limpo)) throw "O SQL tem mais de um comando.";
    // As chaves sao o escape do JDBC ({call proc}, {fn ...}): nao existem num SELECT comum.
    if (limpo.indexOf("{") >= 0) throw "O SQL tem { fora de um texto (escape do JDBC); so e permitida consulta.";
    var proibida = PROIBIDA.exec(limpo);
    if (proibida) throw "O SQL usa " + String(proibida[2]).replace(/\s+/g, " ").toUpperCase() + "; so e permitida consulta.";
}

function executar(sql, limite) {
    var ic = new javax.naming.InitialContext();
    var conexao = null, comando = null, resultado = null, autoCommitOriginal = true;
    try {
        conexao = ic.lookup(JNDI_BANCO).getConnection();
        autoCommitOriginal = conexao.getAutoCommit();
        try { conexao.setReadOnly(true); } catch (ignorado) { /* o driver pode so tratar como dica */ }
        conexao.setAutoCommit(false);
        comando = conexao.createStatement();
        comando.setQueryTimeout(TEMPO_LIMITE_SEGUNDOS);
        comando.setMaxRows(limite);
        resultado = comando.executeQuery(sql);
        var meta = resultado.getMetaData();
        var total = meta.getColumnCount();
        var dataset = DatasetBuilder.newDataset();
        var tipos = [];
        var usados = {};
        for (var c = 1; c <= total; c++) {
            var nome = String(meta.getColumnLabel(c));
            if (nome == "") nome = "COLUNA" + c;
            var unico = nome, n = 2;
            while (usados[unico.toUpperCase()]) { unico = nome + "_" + n; n++; }
            usados[unico.toUpperCase()] = true;
            dataset.addColumn(unico);
            tipos.push(Number(meta.getColumnType(c)));
        }
        var caracteres = 0;
        while (resultado.next()) {
            var linha = [];
            for (var i = 1; i <= total; i++) {
                var texto = valorEmTexto(resultado, i, tipos[i - 1]);
                caracteres += texto.length;
                if (caracteres > TOTAL_MAXIMO) throw "O resultado passa de " + TOTAL_MAXIMO + " caracteres: use um LIMIT menor ou menos colunas.";
                linha.push(texto);
            }
            dataset.addRow(linha);
        }
        return dataset;
    } finally {
        // Nunca confirma: o que quer que tenha rodado e desfeito, e a conexao do pool volta como veio.
        try { if (conexao != null) conexao.rollback(); } catch (e1) { log.error("dsFluigctlSql rollback: " + e1); }
        try { if (conexao != null) conexao.setAutoCommit(autoCommitOriginal); } catch (e2) { /* ignora */ }
        try { if (conexao != null) conexao.setReadOnly(false); } catch (e3) { /* ignora */ }
        try { if (resultado != null) resultado.close(); } catch (e4) { /* ignora */ }
        try { if (comando != null) comando.close(); } catch (e5) { /* ignora */ }
        try { if (conexao != null) conexao.close(); } catch (e6) { /* ignora */ }
    }
}

// Tipos do java.sql.Types: binarios BINARY -2, VARBINARY -3, LONGVARBINARY -4, BLOB 2004; texto CHAR 1, VARCHAR 12,
// LONGVARCHAR -1, NCHAR -15, NVARCHAR -9, LONGNVARCHAR -16, CLOB 2005, NCLOB 2011.
function valorEmTexto(resultado, indice, tipo) {
    if (tipo == -2 || tipo == -3 || tipo == -4 || tipo == 2004) {
        var bytes = resultado.getBytes(indice);
        return bytes == null ? "" : "[binario " + bytes.length + " bytes]";
    }
    if (tipo == 1 || tipo == 12 || tipo == -1 || tipo == -15 || tipo == -9 || tipo == -16 || tipo == 2005 || tipo == 2011) {
        return textoLimitado(resultado.getCharacterStream(indice));
    }
    var valor = resultado.getString(indice);
    if (valor == null) return "";
    valor = String(valor);
    return valor.length > CELULA_MAXIMA ? valor.substring(0, CELULA_MAXIMA) + " [... cortado]" : valor;
}

// Le o fluxo so ate CELULA_MAXIMA + 1 caracteres (o a mais diz que houve corte) e o fecha: o resto nunca vai para a memoria.
function textoLimitado(leitor) {
    if (leitor == null) return "";
    try {
        var buffer = java.lang.reflect.Array.newInstance(java.lang.Character.TYPE, CELULA_MAXIMA + 1);
        var lidos = 0;
        while (lidos < CELULA_MAXIMA + 1) {
            var n = leitor.read(buffer, lidos, CELULA_MAXIMA + 1 - lidos);
            if (n < 0) break;
            lidos += n;
        }
        if (lidos > CELULA_MAXIMA) return String(new java.lang.String(buffer, 0, CELULA_MAXIMA)) + " [... cortado]";
        return String(new java.lang.String(buffer, 0, lidos));
    } finally {
        try { leitor.close(); } catch (e) { /* ignora */ }
    }
}

function datasetDeErro(e) {
    var erro = DatasetBuilder.newDataset();
    erro.addColumn("STATUS");
    erro.addColumn("MESSAGE");
    erro.addRow(["ERROR", String(e)]);
    return erro;
}
