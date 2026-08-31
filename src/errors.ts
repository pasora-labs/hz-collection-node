/**
 * Errores del SDK.
 *
 * Existen para que quien integra pueda ramificar sin leer textos. «Este usuario
 * no existe» y «el servicio no responde» piden reacciones opuestas: la primera
 * es un dato mal y reintentar no la arregla nunca; la segunda se arregla sola
 * esperando. Distinguirlas comparando mensajes en castellano es cómo se
 * escriben integraciones que se rompen el día que alguien corrige una tilde.
 *
 * Y nunca se filtra la respuesta cruda de Firebase: encadenaría este contrato a
 * la forma que tenga un tercero de nombrar sus errores.
 */

export type AkPushErrorCode =
  /** Falta userId, o título/cuerpo. Reintentar no cambia nada. */
  | 'MISSING_RECIPIENT'
  | 'MISSING_CONTENT'
  /** La persona no tiene ningún teléfono registrado en este comercio. */
  | 'NO_DEVICES'
  /**
   * El comercio que declaraste no es el de la llave.
   *
   * Tiene código propio porque es el error de configuración más caro que se puede
   * cometer, y el único que **sin esto no fallaría**: pegar la llave de otro comercio.
   * Sin la comprobación, el aviso sale y le llega a los clientes equivocados; se
   * descubre cuando alguien se queja. Acá falla en la primera llamada y dice cuál es
   * cuál. Reintentar no sirve: hay que corregir la llave o el comercio declarado.
   */
  | 'COMERCIO_MISMATCH'
  /** La llave falta o es inválida. */
  | 'UNAUTHORIZED'
  /**
   * La llave es válida pero **no tiene el alcance** que esta operación pide.
   *
   * Tiene código propio y no se mezcla con UNAUTHORIZED porque el arreglo es
   * distinto y es el error más fácil de cometer integrando: casi siempre
   * significa que se puso en el servidor la llave de la aplicación, que puede
   * registrar teléfonos pero **no puede enviar**. «Revisá tu llave» manda a
   * buscar en el lugar equivocado; «estás usando la otra» se arregla solo.
   */
  | 'FORBIDDEN'
  /**
   * El comercio no está en condiciones de enviar: sin cuenta de Firebase, o con
   * una credencial que es de otro proyecto.
   *
   * Es distinto de UNAUTHORIZED —la llave está bien— y de NO_DEVICES —la persona
   * está bien—: lo que falta es configuración del comercio, y el `message` dice
   * cuál. Reintentar no ayuda hasta que alguien la corrija.
   */
  | 'CONFIG'
  /** El servicio no está disponible. Transitorio: reintentar tiene sentido. */
  | 'SERVICE_UNAVAILABLE'
  /** No hubo respuesta: red, DNS, tiempo agotado. También transitorio. */
  | 'NETWORK'
  /** Cualquier otra cosa. Si aparece seguido, es un hueco de este catálogo. */
  | 'UNKNOWN';

/** Los únicos códigos que mejoran esperando. El resto, reintentar es ruido. */
const REINTENTABLES: ReadonlySet<AkPushErrorCode> = new Set<AkPushErrorCode>([
  'SERVICE_UNAVAILABLE',
  'NETWORK'
]);

export class AkPushError extends Error {
  readonly code: AkPushErrorCode;
  readonly status?: number;

  constructor(code: AkPushErrorCode, message: string, opts: { status?: number } = {}) {
    super(message);
    this.name = 'AkPushError';
    this.code = code;
    this.status = opts.status;
  }

  /**
   * Si vale la pena reintentar. Se expone como propiedad y no se deja que cada
   * integrador arme su propia lista: la lista es nuestra y cambia con el
   * servicio, no con quien lo usa.
   */
  get retryable(): boolean {
    return REINTENTABLES.has(this.code);
  }
}

/**
 * Traduce la respuesta del servicio a un error de este catálogo.
 *
 * El servicio contesta `{ ok:false, error?, message }`. El campo `error` viene
 * en los rechazos de credencial; en los demás sólo hay `message`, y el estado
 * HTTP es lo que discrimina.
 */
export function errorDesdeRespuesta(status: number, cuerpo: any): AkPushError {
  const mensaje =
    (typeof cuerpo?.message === 'string' && cuerpo.message) ||
    (typeof cuerpo?.error === 'string' && cuerpo.error) ||
    `Error ${status}`;

  if (status === 401) {
    return new AkPushError('UNAUTHORIZED', mensaje, { status });
  }

  if (status === 403) {
    return new AkPushError(
      'FORBIDDEN',
      `${mensaje} Para enviar hace falta la llave con alcance push:send, no la de la aplicación.`,
      { status }
    );
  }

  // El comercio declarado no coincide con el de la llave. No se envió nada.
  if (status === 409) {
    return new AkPushError('COMERCIO_MISMATCH', mensaje, { status });
  }

  // El único 404 de este camino es «esa persona no registró ningún teléfono».
  if (status === 404) {
    return new AkPushError('NO_DEVICES', mensaje, { status });
  }

  // 400 cubre dos cosas: falta un campo del pedido, o el comercio no está en
  // condiciones de enviar. Se separan porque una la arregla quien llama y la
  // otra no.
  if (status === 400) {
    if (/falta userid/i.test(mensaje) || /falta a qui[eé]n/i.test(mensaje)) {
      return new AkPushError('MISSING_RECIPIENT', mensaje, { status });
    }
    return new AkPushError('CONFIG', mensaje, { status });
  }

  if (status === 503 || status === 502) {
    return new AkPushError('SERVICE_UNAVAILABLE', mensaje, { status });
  }

  return new AkPushError('UNKNOWN', mensaje, { status });
}
