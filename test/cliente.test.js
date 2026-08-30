const { test } = require('node:test');
const assert = require('node:assert');
const { AkPush } = require('../dist/client');

/** Un servidor de mentira, para no depender de ninguno de verdad. */
function servidor(respuestas) {
  const llamadas = [];
  const original = globalThis.fetch;
  let i = 0;
  globalThis.fetch = async (url, opts) => {
    llamadas.push({ url, opts, cuerpo: JSON.parse(opts.body) });
    const r = respuestas[Math.min(i++, respuestas.length - 1)];
    if (r instanceof Error) throw r;
    return { ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.body) };
  };
  return { llamadas, restaurar: () => { globalThis.fetch = original; } };
}

const ACEPTADO = { status: 202, body: { ok: true, id: '6a94', estado: 'aceptado' } };
const nuevo = () => new AkPush({ apiKey: 'pk_live_x.secreto', baseUrl: 'http://x', maxRetries: 2 });

test('el data se convierte a texto antes de salir de esta máquina', async () => {
  // El transporte sólo acepta texto, y quien integra va a escribir {monto: 1500}
  // porque es lo natural. Sin esta conversión falla el mensaje ENTERO, no el campo.
  const s = servidor([ACEPTADO]);
  try {
    await nuevo().send({
      userId: 'u1', title: 'a', body: 'b',
      data: { monto: 1500, vencida: false, detalle: { plan: 'Bronce' }, nada: null },
    });
    const d = s.llamadas[0].cuerpo.datos;
    assert.equal(d.monto, '1500');
    assert.equal(d.vencida, 'false');
    assert.equal(d.detalle, '{"plan":"Bronce"}', 'los objetos van como JSON reversible');
    assert.equal('nada' in d, false, 'un nulo se omite: "null" no es lo que nadie quiere');
  } finally { s.restaurar(); }
});

test('los campos viajan con el nombre que espera el servicio', async () => {
  const s = servidor([ACEPTADO]);
  try {
    await nuevo().send({ userId: 'u1', title: 'Hola', body: 'Qué tal', eventCode: 'NC-1' });
    const c = s.llamadas[0].cuerpo;
    assert.equal(c.titulo, 'Hola');
    assert.equal(c.cuerpo, 'Qué tal');
    assert.equal(c.codigoDeEvento, 'NC-1');
    assert.match(s.llamadas[0].url, /\/api\/v1\/enviar$/);
    assert.equal(s.llamadas[0].opts.headers.authorization, 'Bearer pk_live_x.secreto');
  } finally { s.restaurar(); }
});

test('devuelve el acuse, no el resultado de la entrega', async () => {
  // Es lo que deja encender colas más adelante sin romper a quien ya integró.
  const s = servidor([ACEPTADO]);
  try {
    const r = await nuevo().send({ userId: 'u1', title: 'a', body: 'b' });
    assert.deepEqual(r, { id: '6a94', estado: 'aceptado' });
  } finally { s.restaurar(); }
});

test('reintenta lo transitorio y no lo definitivo', async () => {
  const s = servidor([{ status: 503, body: { ok: false, message: 'no disponible' } }, ACEPTADO]);
  try {
    const r = await nuevo().send({ userId: 'u1', title: 'a', body: 'b' });
    assert.equal(r.estado, 'aceptado');
    assert.equal(s.llamadas.length, 2, 'reintentó una vez y salió');
  } finally { s.restaurar(); }

  const s2 = servidor([{ status: 404, body: { ok: false, message: 'sin dispositivos' } }]);
  try {
    await assert.rejects(() => nuevo().send({ userId: 'u1', title: 'a', body: 'b' }), /dispositivos/);
    assert.equal(s2.llamadas.length, 1, 'un 404 no se reintenta: no va a cambiar');
  } finally { s2.restaurar(); }
});

test('se planta después de agotar los reintentos', async () => {
  const s = servidor([{ status: 503, body: { ok: false, message: 'caído' } }]);
  try {
    await assert.rejects(() => nuevo().send({ userId: 'u1', title: 'a', body: 'b' }));
    assert.equal(s.llamadas.length, 3, 'un intento más dos reintentos, y para');
  } finally { s.restaurar(); }
});

test('valida antes de salir a la red', async () => {
  const s = servidor([ACEPTADO]);
  try {
    await assert.rejects(() => nuevo().send({ title: 'a', body: 'b' }), /userId/);
    await assert.rejects(() => nuevo().send({ userId: 'u1', title: 'a' }), /body/);
    assert.equal(s.llamadas.length, 0, 'ni una petición: el error es del que llama');
  } finally { s.restaurar(); }
});

test('sin llave no se construye', () => {
  assert.throws(() => new AkPush({}), /llave/);
});

test('una respuesta ilegible no se confunde con un éxito', async () => {
  const s = servidor([ACEPTADO]);
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => 'esto no es json' });
  try {
    await assert.rejects(() => nuevo().send({ userId: 'u1', title: 'a', body: 'b' }), /no se pudo leer/);
  } finally { s.restaurar(); }
});
