# @akpush/sdk

Enviar notificaciones push desde tu backend, con una llave y una línea.

```bash
npm install @akpush/sdk
```

```js
import { AkPush } from '@akpush/sdk';

const push = new AkPush({ apiKey: process.env.AKPUSH_SECRET_KEY });

await push.send({
  userId: 'u_123',
  title: 'Tu cuota vence mañana',
  body:  'Cuota 3 de 12 — Bs. 450',
  data:  { monto: 1500, cuota: 3 }
});
```

Eso es todo. No hay archivos de configuración que pegar ni cuentas que elegir.

---

## Las dos llaves

Te entregamos dos, y **no son intercambiables**:

| | dónde va | qué puede |
|---|---|---|
| `akp_sec_…` | **solo en tu servidor** | enviar |
| `akp_pub_…` | dentro de tu aplicación | pedir su configuración y registrar el teléfono |

La secreta **nunca** va dentro de una aplicación móvil ni de una página web: lo
que se distribuye lo puede leer cualquiera, y con esa llave se le puede escribir
a todos tus clientes. Si la pegás acá por error, el paquete te lo dice antes de
salir a la red.

---

## `send()`

| campo | | |
|---|---|---|
| `userId` | **uno de los dos** | el mismo identificador con el que tu app se registró |
| `cedula` | **uno de los dos** | la cédula. Es lo que conoce un sistema que no es del comercio y no tiene por qué saber el identificador interno. La respuesta te devuelve el `userId` al que se resolvió: guardalo y la próxima te ahorrás la traducción |
| `title` · `body` | obligatorios | lo que se ve en el teléfono |
| `data` | opcional | lo que tu app lee. Números, booleanos y objetos van bien |
| `imageUrl` | opcional | |
| `idempotencyKey` | opcional | para que un reintento tuyo no mande el aviso dos veces |

Devuelve:

```js
{ id: '6a9447…', status: 'accepted', devices: 2 }
```

**`accepted` quiere decir aceptado para entrega, no entregado.** La entrega
depende de la red del destinatario. El detalle se consulta después por `id`.

### `data` acepta lo que escribirías naturalmente

```js
data: { monto: 1500, vencida: false, detalle: { cuota: 3 } }
```

El transporte solo admite texto. El paquete convierte antes de enviar —los
objetos van como JSON, así que del otro lado se recuperan enteros—. Sin esa
conversión, un solo número haría fallar el mensaje completo.

### `idempotencyKey`

Usá algo que identifique al aviso, no algo al azar:

```js
idempotencyKey: `cuota-vence-${idCuota}`
```

Si repetís una clave ya usada, te devolvemos el resultado de la primera vez con
`duplicate: true`, sin volver a enviar. Vale 24 horas.

---

## Errores

Todos son `AkPushError`, con un `code` para ramificar y `retryable` para saber
si esperar sirve. **Los que sirven, el paquete ya los reintentó** con espera
creciente antes de lanzártelos.

```js
try {
  await push.send({ ... });
} catch (e) {
  if (e.code === 'USER_NOT_FOUND') {
    // Su aplicación nunca abrió, o nunca inició sesión. Reintentar no ayuda.
  } else if (e.retryable) {
    // Transitorio: volvé a intentar más tarde.
  }
}
```

| `code` | qué pasó | ¿reintentar? |
|---|---|---|
| `MISSING_RECIPIENT` · `MISSING_CONTENT` | falta un campo obligatorio | no |
| `USER_NOT_FOUND` | esa persona no tiene ningún dispositivo registrado | no |
| `NO_DEVICES` | existe, pero ninguno puede recibir ahora | no |
| `UNAUTHORIZED` | la llave falta o es inválida | no |
| `FORBIDDEN` | estás usando la llave pública para enviar | no |
| `DELIVERY_UNAVAILABLE` · `SERVICE_UNAVAILABLE` | el servicio no está disponible | **sí** |
| `NETWORK` | no hubo respuesta: red, DNS o tiempo agotado | **sí** |

---

## Opciones

```js
new AkPush({
  apiKey:     'akp_sec_…',   // obligatorio
  baseUrl:    '…',           // por defecto, el nuestro
  timeoutMs:  10000,
  maxRetries: 2
});
```

---

## Estado

Versión `0.1.0` — primera versión, en prueba de concepto. Sirve para enviar.

Todavía no incluido: el paquete de la aplicación (recibir), el envío a varios
destinatarios en una llamada, y la consulta del estado de un envío por `id`.
