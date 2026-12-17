const { GoogleGenAI } = require('@google/genai');

/**
 * Obtém a lista de chaves de API do Gemini configuradas nas variáveis de ambiente.
 * Suporta GEMINI_API_KEYS (separadas por vírgula) ou GEMINI_API_KEY (única ou múltiplas).
 * @returns {string[]}
 */
function getGeminiApiKeys() {
  const raw = process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '';
  return raw
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

let currentKeyIndex = 0;

/**
 * Retorna uma chave da lista de chaves disponíveis com rotação round-robin.
 * @returns {string|null}
 */
function getNextApiKey() {
  const keys = getGeminiApiKeys();
  if (keys.length === 0) return null;
  const key = keys[currentKeyIndex % keys.length];
  currentKeyIndex = (currentKeyIndex + 1) % keys.length;
  return key;
}

/**
 * Instancia o cliente da Google GenAI SDK.
 * @param {string} [apiKey]
 * @returns {GoogleGenAI}
 */
function getAiClient(apiKey) {
  const key = apiKey || getNextApiKey();
  if (!key) {
    throw new Error('Nenhuma chave de API do Gemini configurada (GEMINI_API_KEY ou GEMINI_API_KEYS ausente)');
  }
  return new GoogleGenAI({ apiKey: key });
}

/**
 * Processa a consulta do usuário utilizando o modelo Gemini para refinar a escrita.
 * 
 * @param {string} transcription Pergunta original do usuário
 * @returns {Promise<{ is_accounting: boolean, texto_corrigido: string }>}
 */
async function processApiQuery(transcription) {
  console.log('[API Agent] Processando consulta de dados...');

  const keys = getGeminiApiKeys();
  if (keys.length === 0) {
    console.warn('[API Agent] Nenhuma chave do Gemini configurada no .env. Utilizando pergunta original.');
    return {
      is_accounting: true,
      texto_corrigido: transcription
    };
  }


const prompt = `Você é um especialista em dados orçamentários do estado do Amapá.

O usuário quer consultar dados, valores, saldos ou registros da execução orçamentária.

Sua única responsabilidade é REESCREVER a pergunta original do usuário ('transcription') em uma frase mais clara e concisa (um 'texto_corrigido') que nosso backend utilizará como input (query) para buscar os dados no banco/API.

PERGUNTA DO USUÁRIO:
"${transcription}"

REGRAS:

1. NUNCA invente valores, informações ou filtros que não foram mencionados pelo usuário. Não tente responder à pergunta.

2. Apenas organize, corrija e limpe a intenção de busca, preservando o significado original da consulta.

3. Se o usuário falar de dotação, empenho, liquidação ou pagamento, mantenha esses conceitos claramente identificáveis na query.

4. As siglas geralmente representam órgãos e secretarias. Corrija siglas reconhecidas pelo contexto, como CEPLAN para SEPLAN, CULT para SECULT e CESA para SESA.

5. PRESERVAÇÃO DO SIGNIFICADO CONTÁBIL:
   Interprete os termos contábeis considerando sua relação semântica na frase. Não altere a classificação, a natureza ou o significado de uma despesa ao reorganizar a consulta.

   É fundamental distinguir:
   - Termos que qualificam a natureza ou classificação da despesa.
   - Termos que indicam período, exercício financeiro ou ano de referência.

   A expressão "do exercício", quando estiver qualificando o tipo ou a classificação da despesa, deve permanecer semanticamente vinculada a essa despesa. Não a transforme em uma referência temporal.

   Da mesma forma, um ano mencionado separadamente na consulta deve continuar representando o período informado pelo usuário, sem absorver ou modificar a classificação contábil da despesa.

   Preserve essa distinção mesmo quando precisar corrigir a gramática, mudar a ordem das palavras ou tornar a frase mais concisa.

6. Não substitua termos contábeis específicos por expressões aparentemente equivalentes se isso puder modificar a interpretação ou prejudicar o reconhecimento da consulta pelo backend.

7. Retorne is_accounting como true.

EXEMPLO DE REESCRITA:

Entrada:
"Ah, eu queria saber quanto que foi pago pra obra da escola estadual"

Saída texto_corrigido:
"Valor pago para obra da escola estadual"

IMPORTANTE:
A fidelidade semântica à pergunta original tem prioridade sobre a melhoria gramatical ou estilística. Em caso de dúvida, preserve a estrutura e os termos contábeis utilizados pelo usuário, em vez de reinterpretá-los.`;


  const config = {
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      properties: {
        is_accounting: { type: 'BOOLEAN' },
        texto_corrigido: { type: 'STRING' }
      },
      required: ['is_accounting', 'texto_corrigido']
    }
  };

  const makeRequest = async (modelName) => {
    const ai = getAiClient();

    let timeoutId;
    const generatePromise = ai.models.generateContent({
      model: modelName,
      contents: [prompt],
      config
    });

    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('TIMEOUT')), 10000);
      if (timeoutId?.unref) timeoutId.unref();
    });

    try {
      const response = await Promise.race([generatePromise, timeoutPromise]);
      const texto = response?.text?.trim() ?? '{}';

      let parsed = {};
      try {
        parsed = JSON.parse(texto);
      } catch {
        const cleaned = texto
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/, '')
          .replace(/\s*```$/, '')
          .trim();
        parsed = JSON.parse(cleaned);
      }

      return {
        is_accounting: true,
        texto_corrigido: parsed.texto_corrigido ?? transcription
      };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  };

  try {
    return await makeRequest('gemini-3.1-flash-lite');
  } catch (err) {
    console.warn(`[API Agent] Falha no 3.1-flash-lite (${err.message}). Acionando fallback 1...`);
    try {
      return await makeRequest('gemini-3.5-flash-lite');
    } catch (err2) {
      console.warn(`[API Agent] Falha no 3.5-flash-lite (${err2.message}). Acionando fallback 2...`);
      try {
        return await makeRequest('gemini-3.1-flash-lite');
      } catch (err3) {
        console.error(`[API Agent] Falha em todos os modelos (${err3.message}).`);
        return { is_accounting: true, texto_corrigido: transcription };
      }
    }
  }
}

module.exports = {
  getAiClient,
  processApiQuery,
  getGeminiApiKeys
};
