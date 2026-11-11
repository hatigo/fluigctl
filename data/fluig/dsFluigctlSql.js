/*
 * Consulta SQL somente leitura no banco do Fluig, para o fluigctl (`fluigctl sql run --server`, e a aba
 * "Consulta SQL" de `fluigctl ui`). Instalado por `fluigctl sql install`; nao edite no servidor.
 *
 * ATENCAO: sem chave nem restricao de usuario. Qualquer usuario que possa consultar datasets deste
 * servidor consegue executar um SELECT em todo o banco (inclusive dados de outros usuarios). A escolha de
 * instalar assim e de quem instala.
 *
 * Constraints (initialValue):
 *   QUERY_B64  SQL em base64 (UTF-8). Um unico SELECT ou WITH.
 *   LIMIT      maximo de linhas devolvidas (padrao 5000, maximo 20000).
 *   OPERACAO   "VERSAO" devolve so a versao deste script (coluna VERSAO), para o fluigctl saber se precisa atualizar.
 * Retorno: as colunas do SELECT, com todos os valores em texto (nulo vira ""). Em falha, uma linha
 * STATUS=ERROR / MESSAGE=<texto>, como os demais datasets (nunca lanca).
 * Rede de seguranca: conexao somente leitura quando o driver aceita, sem commit, rollback no fim, limite de tempo.
 */
var VERSAO_FLUIGCTL_SQL = "1";
var LIMITE_PADRAO = 5000;
var LIMITE_MAXIMO = 20000;
var TEMPO_LIMITE_SEGUNDOS = 60;
var JNDI_BANCO = "java:/jdbc/AppDS";

function createDataset(fields, constraints, sortFields) {
    try {
        var operacao = String(constraintValue(constraints, "OPERACAO", "")).toUpperCase();
        if (operacao == "VERSAO") {
            var versao = DatasetBuilder.newDataset();
            versao.addColumn("VERSAO");
            versao.addRow([VERSAO_FLUIGCTL_SQL]);
            return versao;
        }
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
            while (i < sql.length && sql.charAt(i) != "\n") i++;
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

function validarSomenteConsulta(sql) {
    if (String(sql).replace(/^\s+|\s+$/g, "") == "") throw "O SQL esta vazio.";
    var limpo = codigoSemTextos(sql);
    if (!/^\s*(select|with)\b/i.test(limpo)) throw "O SQL deve comecar com SELECT (ou WITH).";
    if (/;\s*\S/.test(limpo)) throw "O SQL tem mais de um comando.";
    var proibida = /\b(insert|update|delete|drop|alter|create|truncate|merge|exec|execute|grant|revoke|into|waitfor|dbcc|openrowset|openquery|opendatasource|bulk|backup|restore|shutdown|kill|xlock|updlock|holdlock|tablockx)\b|\b(for\s+update|next\s+value\s+for)\b/i.exec(limpo);
    if (proibida) throw "O SQL usa " + String(proibida[1] || proibida[2]).replace(/\s+/g, " ").toUpperCase() + "; so e permitida consulta.";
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
        while (resultado.next()) {
            var linha = [];
            for (var i = 1; i <= total; i++) linha.push(valorEmTexto(resultado, i, tipos[i - 1]));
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

// Tipos binarios do java.sql.Types: BINARY -2, VARBINARY -3, LONGVARBINARY -4, BLOB 2004.
function valorEmTexto(resultado, indice, tipo) {
    if (tipo == -2 || tipo == -3 || tipo == -4 || tipo == 2004) {
        var bytes = resultado.getBytes(indice);
        return bytes == null ? "" : "[binario " + bytes.length + " bytes]";
    }
    var valor = resultado.getString(indice);
    return valor == null ? "" : String(valor);
}

function datasetDeErro(e) {
    var erro = DatasetBuilder.newDataset();
    erro.addColumn("STATUS");
    erro.addColumn("MESSAGE");
    erro.addRow(["ERROR", String(e)]);
    return erro;
}
