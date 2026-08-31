import { AkPushError, errorDesdeRespuesta } from './errors';

export interface AkPushOptions {
  /**
   * La llave del comercio, con alcance `push:send`. Va SOLO en tu servidor.
   *
   * No la pongas nunca en una aplicación móvil ni en una página web: lo que va
   * dentro de una aplicación lo puede leer cualquiera que la descomprima, y con
   * esta llave se pueden enviar avisos a todos tus clientes. La aplicación usa
   * otra llave distinta, con alcance `devices:write`, que **no puede enviar** —
   * y eso no es una recomendación: el servicio lo hace cumplir con un 403.
   */
  apiKey: string;
  /**
   * El comercio que este backend DICE ser.
   *
   * No es lo que da acceso —eso es la llave— y por eso no es secreto. Sirve para
   * que **una llave mal pegada falle en el arranque** en vez de mandarle avisos
   * a los clientes de otro comercio.
   */
  comercio?: string;
  /** Dónde vive el servicio. Por defecto, el nuestro. */
  baseUrl?: string;
  /** Milisegundos antes de darse por vencido con una petición. */
  timeoutMs?: number;
  /** Cuántas veces reintentar los errores que mejoran esperando. */
  maxRetries?: number;
}

export interface SendInput {
  /**
   * A quién, por el identificador con el que tu aplicación lo registró.
   *
   * Con `userId` o con `cedula` alcanza: hace falta uno de los dos, no los dos.
   */
  userId?: string;
  /**
   * A quién, por su cédula.
   *
   * Es lo que conoce un sistema que no es del comercio: la plataforma de notificaciones
   * tiene la cédula y no tiene por qué conocer el identificador interno del comercio.
   *
   * Cuando enviás así, el resultado trae el `userId` al que se resolvió. Guardalo: la
   * próxima vez podés mandarlo directo y te ahorrás la traducción.
   */
  cedula?: string;
  title: string;
  body: string;
  /**
   * Datos que viajan con el aviso y que tu aplicación lee.
   *
   * Podés mandar números, booleanos y objetos: el paquete los convierte a texto,
   * que es lo único que acepta el transporte. Sin esta conversión, un
   * `{ monto: 1500 }` haría fallar el mensaje entero.
   */
  data?: Record<string, unknown>;
  /** Imagen del aviso. */
  imageUrl?: string;
  /** Enlace que abre el aviso al tocarlo. */
  url?: string;
  /** Qué clase de enlace es, para que la aplicación sepa cómo abrirlo. */
  urlType?: string;
  /** Código de este envío, para poder cruzarlo con tu propio sistema. */
  eventCode?: string;
  /**
   * Clave para que un reintento tuyo no mande el aviso dos veces.
   *
   * ⚠️ **El servicio todavía no la hace cumplir.** Viaja en la firma desde la
   * primera versión para que activarla más adelante no rompa a quien ya integró,
   * pero hoy dos llamadas con la misma clave mandan dos avisos. Hasta que se
   * implemente, la deduplicación es tuya.
   */
  idempotencyKey?: string;
}

export interface SendResult {
  /** Identificador del envío. Con esto se consulta después qué pasó. */
  id: string;
  /**
   * Siempre `'aceptado'`.
   *
   * Quiere decir que el aviso quedó aceptado para entrega, **no que llegó a un
   * teléfono**. Son dos cosas distintas, y entre una y otra están la red del
   * destinatario, su batería y su modo de ahorro. El detalle se consulta por
   * `id` en el historial.
   */
  estado: 'aceptado';
  /**
   * A quién se le mandó, cuando enviaste por `cedula`.
   *
   * Guardalo: la próxima vez mandás `userId` directo y te ahorrás la traducción.
   */
  userId?: string;
  /**
   * `true` cuando este pedido YA se había atendido: mandaste la misma `idempotencyKey`
   * y no se envió de nuevo. El `id` es el del envío original.
   *
   * No es un error. Es exactamente lo que hace falta que pase cuando tu cola reintenta.
   */
  repetido?: true;
}

const BASE_POR_DEFECTO = 'https://api-push.creditotal.online';

export class AkPush {
  private readonly apiKey: string;
  private readonly comercio?: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: AkPushOptions) {
    if (!options?.apiKey) {
      throw new AkPushError('UNAUTHORIZED', 'Falta la llave (apiKey)');
    }
    this.apiKey = options.apiKey;
    this.comercio = options.comercio;
    this.baseUrl = (options.baseUrl ?? BASE_POR_DEFECTO).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 2;
  }

  /**
   * Envía un aviso a una persona, a todos sus dispositivos.
   *
   * Lanza `AkPushError` con un `code` que se puede ramificar, y con `retryable`
   * indicando si tiene sentido volver a intentar. Los errores que sí lo tienen
   * ya se reintentaron internamente antes de llegar acá.
   */
  async send(input: SendInput): Promise<SendResult> {
    // Uno de los dos, no los dos. El mensaje lo dice completo porque este error se lee
    // en una consola a las tres de la mañana: «Falta userId» mandaba a buscar un dato
    // que quizás no se tiene, sin decir que había otro camino.
    if (!input?.userId && !input?.cedula) {
      throw new AkPushError(
        'MISSING_RECIPIENT',
        'Falta a quién enviarle: mandá userId (el identificador con el que se registró) o cedula. Con uno alcanza.'
      );
    }
    if (!input.title || !input.body) {
      throw new AkPushError('MISSING_CONTENT', 'Faltan title y body');
    }

    const cuerpo = {
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.cedula ? { cedula: input.cedula } : {}),
      titulo: input.title,
      cuerpo: input.body,
      datos: normalizarDatos(input.data),
      ...(input.imageUrl ? { imagen: input.imageUrl } : {}),
      ...(input.url ? { url: input.url } : {}),
      ...(input.urlType ? { tipoDeUrl: input.urlType } : {}),
      ...(input.eventCode ? { codigoDeEvento: input.eventCode } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {})
    };

    const respuesta = await this.pedirConReintentos('/api/v1/enviar', cuerpo);
    return {
      id: respuesta.id,
      estado: respuesta.estado,
      // Sólo vienen cuando se envió por cédula. `userId` es el que conviene guardar;
      // `repetido` avisa que este pedido ya se había atendido y no se mandó de nuevo.
      ...(respuesta.userId ? { userId: respuesta.userId } : {}),
      ...(respuesta.repetido ? { repetido: true as const } : {})
    };
  }

  /**
   * Reintenta solo lo que mejora esperando, con espera creciente.
   *
   * La espera crece al doble en cada vuelta y lleva un ruido aleatorio: sin ese
   * ruido, si el servicio se cae un momento, todos los que integraron vuelven a
   * la vez y lo tumban de nuevo justo cuando se estaba levantando.
   */
  private async pedirConReintentos(ruta: string, cuerpo: unknown): Promise<any> {
    let ultimo: AkPushError | undefined;

    for (let intento = 0; intento <= this.maxRetries; intento++) {
      try {
        return await this.pedir(ruta, cuerpo);
      } catch (e) {
        const error = e instanceof AkPushError ? e : new AkPushError('UNKNOWN', String(e));
        if (!error.retryable || intento === this.maxRetries) throw error;
        ultimo = error;
        const espera = 300 * 2 ** intento + Math.floor(Math.random() * 200);
        await new Promise((r) => setTimeout(r, espera));
      }
    }

    throw ultimo ?? new AkPushError('UNKNOWN', 'Falló sin motivo conocido');
  }

  private async pedir(ruta: string, cuerpo: unknown): Promise<any> {
    const control = new AbortController();
    const corte = setTimeout(() => control.abort(), this.timeoutMs);

    let respuesta: Response;
    try {
      respuesta = await fetch(`${this.baseUrl}${ruta}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
          ...(this.comercio ? { 'x-comercio': this.comercio } : {})
        },
        body: JSON.stringify(cuerpo),
        signal: control.signal
      });
    } catch (e: any) {
      // Sin respuesta: red, DNS o tiempo agotado. Es transitorio por definición.
      throw new AkPushError(
        'NETWORK',
        e?.name === 'AbortError' ? 'Se agotó el tiempo de espera' : 'No se pudo contactar el servicio'
      );
    } finally {
      clearTimeout(corte);
    }

    const texto = await respuesta.text();
    let json: any;
    try {
      json = texto ? JSON.parse(texto) : {};
    } catch {
      throw new AkPushError('UNKNOWN', 'El servicio devolvió una respuesta que no se pudo leer', {
        status: respuesta.status
      });
    }

    if (!respuesta.ok || json?.ok === false) {
      throw errorDesdeRespuesta(respuesta.status, json);
    }

    return json;
  }
}

/**
 * Convierte el `data` a texto antes de que salga de esta máquina.
 *
 * El transporte solo acepta texto, y quien integra va a escribir
 * `{ monto: 1500 }` — es lo natural. Sin esta conversión el mensaje entero
 * falla, no ese campo.
 */
function normalizarDatos(entrada?: Record<string, unknown>): Record<string, string> {
  const salida: Record<string, string> = {};
  if (!entrada) return salida;

  for (const [clave, valor] of Object.entries(entrada)) {
    // Un campo ausente y un campo con el texto "null" son cosas distintas para
    // quien lo lee del otro lado, y "null" es la que nadie quiere.
    if (valor === null || valor === undefined) continue;

    if (typeof valor === 'string') salida[clave] = valor;
    else if (typeof valor === 'number' || typeof valor === 'boolean') salida[clave] = String(valor);
    else salida[clave] = JSON.stringify(valor);
  }

  return salida;
}
