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
  /** Falta userId, o title/body. Reintentar no cambia nada. */
  | 'MISSING_RECIPIENT'
  | 'MISSING_CONTENT'
  /** El usuario no está registrado: su aplicación nunca abrió, o nunca inició sesión. */
  | 'USER_NOT_FOUND'
  /** Existe, pero ninguno de sus dispositivos puede recibir ahora. */
  | 'NO_DEVICES'
  /** La llave falta, es inválida, o es la que no corresponde. */
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  /** El servicio no está disponible. Es transitorio: reintentar tiene sentido. */
  | 'DELIVERY_UNAVAILABLE'
  | 'SERVICE_UNAVAILABLE'
  /** No hubo respuesta: red, DNS, tiempo agotado. También transitorio. */
  | 'NETWORK'
  /** Cualquier otra cosa. Si aparece seguido, es un hueco de este catálogo. */
  | 'UNKNOWN';

/** Los únicos códigos que mejoran esperando. El resto, reintentar es ruido. */
const REINTENTABLES: ReadonlySet<AkPushErrorCode> = new Set<AkPushErrorCode>([
  'DELIVERY_UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
  'NETWORK'
]);

export class AkPushError extends Error {
  readonly code: AkPushErrorCode;
  readonly status?: number;
  readonly details?: string;

  constructor(code: AkPushErrorCode, message: string, opts: { status?: number; details?: string } = {}) {
    super(message);
    this.name = 'AkPushError';
    this.code = code;
    this.status = opts.status;
    this.details = opts.details;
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

/** Traduce el estado HTTP y el código del servidor a un error de este catálogo. */
export function errorDesdeRespuesta(status: number, cuerpo: any): AkPushError {
  const details = typeof cuerpo?.details === 'string' ? cuerpo.details : undefined;
  const mensaje = typeof cuerpo?.error === 'string' ? cuerpo.error : `Error ${status}`;

  // El servidor manda su propio código cuando el caso lo amerita; se respeta.
  const delServidor = cuerpo?.code as AkPushErrorCode | undefined;
  if (delServidor) {
    return new AkPushError(delServidor, mensaje, { status, details });
  }

  const porEstado: Record<number, AkPushErrorCode> = {
    401: 'UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'USER_NOT_FOUND',
    503: 'SERVICE_UNAVAILABLE'
  };

  return new AkPushError(porEstado[status] ?? 'UNKNOWN', mensaje, { status, details });
}
