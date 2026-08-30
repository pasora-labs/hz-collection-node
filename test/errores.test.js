const { test } = require('node:test');
const assert = require('node:assert');
const { errorDesdeRespuesta, AkPushError } = require('../dist/errors');

test('el 401 y el 403 no son el mismo error', () => {
  // Es la distinción que más rinde de todo el catálogo: un 401 manda a revisar
  // la llave, que puede estar perfecta; un 403 significa que es la llave de la
  // aplicación, que no puede enviar. El arreglo es distinto.
  assert.equal(errorDesdeRespuesta(401, { message: 'x' }).code, 'UNAUTHORIZED');
  assert.equal(errorDesdeRespuesta(403, { message: 'x' }).code, 'FORBIDDEN');
});

test('el 403 dice cuál llave hay que usar', () => {
  const e = errorDesdeRespuesta(403, { message: 'Sin permisos.' });
  assert.match(e.message, /push:send/);
});

test('el 404 de este camino siempre es «no tiene dispositivos»', () => {
  const e = errorDesdeRespuesta(404, { message: 'Esa persona todavía no registró…' });
  assert.equal(e.code, 'NO_DEVICES');
  assert.equal(e.retryable, false, 'reintentar no le va a instalar la app');
});

test('el 400 separa el dato mal del comercio mal configurado', () => {
  // Uno lo arregla quien llama; el otro no, y hasta que alguien lo corrija
  // reintentar es ruido.
  assert.equal(errorDesdeRespuesta(400, { message: 'Falta userId.' }).code, 'MISSING_RECIPIENT');
  assert.equal(
    errorDesdeRespuesta(400, { message: 'El comercio no tiene cuenta de Firebase.' }).code,
    'CONFIG'
  );
});

test('sólo son reintentables los que mejoran esperando', () => {
  for (const c of ['SERVICE_UNAVAILABLE', 'NETWORK']) {
    assert.equal(new AkPushError(c, 'x').retryable, true, c);
  }
  for (const c of ['UNAUTHORIZED', 'FORBIDDEN', 'NO_DEVICES', 'CONFIG', 'MISSING_RECIPIENT']) {
    assert.equal(new AkPushError(c, 'x').retryable, false, c);
  }
});

test('un cuerpo sin mensaje no deja al integrador sin nada', () => {
  const e = errorDesdeRespuesta(500, {});
  assert.equal(e.code, 'UNKNOWN');
  assert.match(e.message, /500/);
});
