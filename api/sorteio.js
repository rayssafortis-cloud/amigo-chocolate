// Backend do Amigo Chocolate (Vercel Serverless Function).
// Substitui o antigo api.php, que a Vercel não executa.
// Guarda os dados no Redis (Upstash, criado pela aba Storage da Vercel).
const crypto = require('crypto');

const IDS = ['elisa', 'math', 'ana', 'camila', 'rayssa'];
const PREFIXO = 'amigo2026:';

const URL_REDIS = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN_REDIS = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(comandos) {
  const r = await fetch(URL_REDIS.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN_REDIS, 'Content-Type': 'application/json' },
    body: JSON.stringify(comandos),
  });
  if (!r.ok) throw new Error('Redis respondeu ' + r.status);
  const res = await r.json();
  return res.map((x) => {
    if (x.error) throw new Error(x.error);
    return x.result;
  });
}

const hashPin = (id, pin) => crypto.createHash('sha256').update(PREFIXO + id + ':' + pin).digest('hex');

// Sorteio sem ninguém tirar a si mesmo. Gravado uma única vez (SET NX).
async function pares() {
  const [atual] = await redis([['GET', PREFIXO + 'pares']]);
  if (atual) return JSON.parse(atual);
  let s;
  do {
    s = [...IDS];
    for (let i = s.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [s[i], s[j]] = [s[j], s[i]];
    }
  } while (s.some((x, i) => x === IDS[i]));
  const novo = Object.fromEntries(IDS.map((id, i) => [id, s[i]]));
  await redis([['SET', PREFIXO + 'pares', JSON.stringify(novo), 'NX']]);
  const [final] = await redis([['GET', PREFIXO + 'pares']]);
  return JSON.parse(final);
}

async function estado() {
  const res = await redis(IDS.flatMap((id) => [['EXISTS', PREFIXO + 'pin:' + id], ['GET', PREFIXO + 'pedido:' + id]]));
  return {
    pessoas: IDS.map((id, i) => ({ id, sorteou: res[2 * i] === 1, pedido: res[2 * i + 1] || '' })),
  };
}

class Erro extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') throw new Erro('Use POST.', 405);
    if (!URL_REDIS || !TOKEN_REDIS) throw new Erro('Banco de dados não configurado.', 500);

    const d = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const acao = d.acao;

    if (acao === 'estado') return res.status(200).json(await estado());
    if (acao !== 'entrar' && acao !== 'pedido') throw new Erro('Ação inválida.');

    const id = String(d.id || '');
    const pin = String(d.pin || '');
    if (!IDS.includes(id)) throw new Erro('Nome inválido.');
    if (!/^\d{4}$/.test(pin)) throw new Erro('O PIN precisa ter 4 números.');

    const chavePin = PREFIXO + 'pin:' + id;
    const h = hashPin(id, pin);
    // Cria o PIN só se ainda não existir; senão confere.
    const [criado, salvo] = await redis([['SET', chavePin, h, 'NX'], ['GET', chavePin]]);
    if (salvo !== h) throw new Erro('PIN errado.', 403);
    const novo = criado === 'OK';

    if (acao === 'pedido') {
      const texto = String(d.texto || '').trim().slice(0, 160);
      await redis([['SET', PREFIXO + 'pedido:' + id, texto]]);
    }

    const par = await pares();
    const alvo = par[id];
    const [pedidoAlvo, meuPedido] = await redis([
      ['GET', PREFIXO + 'pedido:' + alvo],
      ['GET', PREFIXO + 'pedido:' + id],
    ]);
    const pub = await estado();
    return res.status(200).json({ ...pub, novo, alvo, pedidoAlvo: pedidoAlvo || '', meuPedido: meuPedido || '' });
  } catch (e) {
    const status = e.status || 500;
    return res.status(status).json({ erro: status === 500 && !(e instanceof Erro) ? 'Erro no servidor.' : e.message });
  }
};
