import { AkPushError, errorDesdeRespuesta } from './errors';

export interface AkPushOptions {
  /**
   * La llave secreta del comercio (`akp_sec_…`). Va SOLO en tu servidor.
   *
   * No la pongas nunca en una aplicación móvil ni en una página web: lo que va
   * dentro de una aplicación lo puede leer cualquiera que la descomprima, y con
   * esta llave se pueden enviar avisos a todos tus clientes. La aplicación usa
   * otra llave distinta (`akp_pub_…`), que no puede enviar.
   */
  apiKey: string;
  /** Dónde vive el servicio. Por defecto, el nuestro. */
  baseUrl?: string;
  /** Milisegundos antes de darse por vencido con una petición. */
  timeoutMs?: number;
  /** Cuántas veces reintentar los errores que mejoran esperando. */
  maxRetries?: number;
}

export interface SendInput {
  /** A quién. Es el mismo identificador con el que tu aplicación se registró. */
  userId: string;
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
  imageUrl?: string;
  /**
   * Clave para que un reintento tuyo no mande el aviso dos veces.
   *
   * Si repetís una clave ya usada, te devolvemos el resultado de aquella vez en
   * lugar de enviar de nuevo. Usá algo que identifique al aviso, no al azar:
   * por ejemplo `cuota-vence-{idCuota}`.
   */
  idempotencyKey?: string;
}

export interface SendResult {
  /** Identificador del envío. Con esto se consulta después qué pasó. */
  id: string;
  /**
   * Siempre `'accepted'`.
   *
   * Quiere decir que el aviso quedó aceptado para entrega, no que ya llegó a un
   * teléfono. La entrega depende de la red del destinatario y puede tardar. El
   * detalle se consulta por `id`.
   */
  status: 'accepted';
  /** A cuántos dispositivos de esa persona se dirigió. */
  devices?: number;
  /** `true` si esta llamada repitió una clave de idempotencia y no se reenvió. */
  duplicate?: boolean;
}

const BASE_POR_DEFECTO = 'https://api-push.creditotal.online';

export class AkPush {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: AkPushOptions) {
    if (!options?.apiKey) {
      throw new AkPushError('UNAUTHORIZED', 'Falta la llave (apiKey)');
    }

    // Se avisa fuerte y temprano, porque el síntoma de equivocarse es un 403 en
    // producción y la causa —haber copiado la llave de la aplicación en vez de
    // la del servidor— no se deduce de ese 403.
    if (options.apiKey.startsWith('akp_pub_')) {
      throw new AkPushError(
        'FORBIDDEN',
        'Estás usando la llave pública. Esa es la de tu aplicación y no puede enviar; acá va la secreta (akp_sec_…), que vive solo en tu servidor.'
      );
    }

    this.apiKey = options.apiKey;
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
    if (!input?.userId) {
      throw new AkPushError('MISSING_RECIPIENT', 'Falta userId');
    }
    if (!input.title || !input.body) {
      throw new AkPushError('MISSING_CONTENT', 'Faltan title y body');
    }

    const cuerpo = {
      userId: input.userId,
      title: input.title,
      body: input.body,
      ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      data: normalizarDatos(input.data)
    };

    const respuesta = await this.pedirConReintentos('/v1/messages', cuerpo);
    return respuesta.data as SendResult;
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
          'x-akpush-key': this.apiKey
        },
        body: JSON.stringify(cuerpo),
        signal: control.signal
      });
    } catch (e: any) {
      // Sin respuesta: red, DNS o tiempo agotado. Es transitorio por definición.
      throw new AkPushError('NETWORK', e?.name === 'AbortError' ? 'Se agotó el tiempo de espera' : 'No se pudo contactar el servicio');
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

    if (!respuesta.ok || json?.success === false) {
      throw errorDesdeRespuesta(respuesta.status, json);
    }

    return json;
  }
}

/**
 * Convierte el `data` a texto antes de que salga de esta máquina.
 *
 * El transporte solo acepta texto, y quien integra va a escribir
 * `{ monto: 1500 }` — es lo natural. El servidor también normaliza, pero
 * hacerlo acá significa que ese error no llega ni a cruzar la red.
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
