import crypto from 'node:crypto';

/*
 * Autenticador de llaves de acceso por programa para las pruebas: genera la
 * llave P-256, el attestationObject «none» y las firmas igual que un gestor
 * de verdad (Proton Pass, 1Password…), así que las rutas pasan por la
 * verificación real de @simplewebauthn/server.
 */

export const PROTON_PASS = '50726f74-6f6e-5061-7373-50726f746f6e';
export const ORIGEN = 'http://localhost';

/* ----------------------------- CBOR mínimo ------------------------------- */

function cabecera(mayor: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(mayor << 5) | n]);
  if (n < 256) return Buffer.from([(mayor << 5) | 24, n]);
  const b = Buffer.alloc(3);
  b[0] = (mayor << 5) | 25;
  b.writeUInt16BE(n, 1);
  return b;
}

type Cbor = number | string | Buffer | Map<Cbor, Cbor>;

function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? cabecera(0, v) : cabecera(1, -1 - v);
  if (typeof v === 'string') {
    const t = Buffer.from(v, 'utf8');
    return Buffer.concat([cabecera(3, t.length), t]);
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([cabecera(2, v.length), v]);
  const partes: Buffer[] = [cabecera(5, v.size)];
  for (const [k, val] of v) partes.push(cbor(k), cbor(val));
  return Buffer.concat(partes);
}

/* ------------------------- Autenticador por programa ---------------------- */

const b64 = (b: Buffer) => b.toString('base64url');

export class Autenticador {
  readonly claves = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly credId = crypto.randomBytes(16);
  contador = 0;
  userHandle: Buffer | null = null;

  constructor(private readonly aaguid = PROTON_PASS) {}

  private datos(rpId: string, flags: number, conCredencial: boolean): Buffer {
    const contador = Buffer.alloc(4);
    contador.writeUInt32BE(this.contador);
    const partes = [crypto.createHash('sha256').update(rpId).digest(), Buffer.from([flags]), contador];
    if (conCredencial) {
      const jwk = this.claves.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
      const cose = new Map<Cbor, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x, 'base64url')],
        [-3, Buffer.from(jwk.y, 'base64url')],
      ]);
      const largo = Buffer.alloc(2);
      largo.writeUInt16BE(this.credId.length);
      partes.push(Buffer.from(this.aaguid.replace(/-/g, ''), 'hex'), largo, this.credId, cbor(cose));
    }
    return Buffer.concat(partes);
  }

  registro(opciones: { challenge: string; rp: { id: string }; user: { id: string } }, origen = ORIGEN) {
    this.userHandle = Buffer.from(opciones.user.id, 'base64url');
    const cliente = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge: opciones.challenge, origin: origen, crossOrigin: false }),
    );
    // UP + UV + BE + BS + AT: presente, verificado, sincronizable y sincronizada.
    const authData = this.datos(opciones.rp.id, 0x01 | 0x04 | 0x08 | 0x10 | 0x40, true);
    const attestation = cbor(new Map<Cbor, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: b64(this.credId),
      rawId: b64(this.credId),
      type: 'public-key',
      response: { clientDataJSON: b64(cliente), attestationObject: b64(attestation), transports: ['internal'] },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }

  acceso(opciones: { challenge: string; rpId: string }, origen = ORIGEN, flags = 0x01 | 0x04 | 0x08 | 0x10) {
    this.contador += 1;
    const cliente = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: opciones.challenge, origin: origen, crossOrigin: false }),
    );
    const authData = this.datos(opciones.rpId, flags, false);
    const firma = crypto
      .createSign('SHA256')
      .update(Buffer.concat([authData, crypto.createHash('sha256').update(cliente).digest()]))
      .sign(this.claves.privateKey);
    return {
      id: b64(this.credId),
      rawId: b64(this.credId),
      type: 'public-key',
      response: {
        clientDataJSON: b64(cliente),
        authenticatorData: b64(authData),
        signature: b64(firma),
        userHandle: this.userHandle ? b64(this.userHandle) : undefined,
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }
}
