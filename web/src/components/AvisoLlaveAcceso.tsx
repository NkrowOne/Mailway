import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { FingerprintPattern } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import {
  claveLlaves,
  llavesDisponibles,
  MAX_LLAVES,
  mensajeErrorLlave,
  registrarLlave,
  type BaseLlaves,
  type ListaLlaves,
} from '../lib/llaves';
import { Button } from '../ui/Button';
import { AvisoError, Tesela } from '../ui/kit';
import { useToast } from '../ui/toast';
import { TACTIL } from '../pages/portal/comun';

/*
  Aviso desplegable que ofrece añadir una llave de acceso a quien aún no
  tiene ninguna en esta dirección. Lo usan el panel (usuario del panel,
  `/api/auth`) y «Mi buzón» (titular, `/api/portal`).

  Baja desde la cabecera abriéndose hueco en la página, en vez de flotar
  encima: así no tapa la navegación ni la acción principal de la vista, que
  está arriba a la derecha. La llave se añade ahí mismo; «Ahora no» lo aparta
  30 días en este navegador.
*/

/** «Ahora no» lo aparta 30 días. */
const POSPONER_MS = 30 * 24 * 60 * 60 * 1000;

/** Espera antes de desplegarlo: primero se asienta la vista y luego llega el aviso. */
const RETRASO_MS = 700;

/** Lo que dura la animación más larga, por si el navegador no avisa de su final. */
const MARGEN_ANIMACION_MS = 450;

/**
 * Pospuestos en esta carga de la página: si el almacenamiento está bloqueado
 * (navegación privada estricta), al menos no vuelve a salir hasta recargar.
 */
const pospuestosEnMemoria = new Set<string>();

function clavePosponer(area: string, cuenta: string | undefined, host: string): string {
  return ['mailway', 'aviso-llave', area, cuenta, host].filter(Boolean).join(':');
}

function estaPospuesto(clave: string): boolean {
  if (pospuestosEnMemoria.has(clave)) return true;
  try {
    const hasta = Number(window.localStorage.getItem(clave));
    if (hasta > Date.now()) return true;
    // Vencido: se limpia para no acumular claves.
    if (hasta) window.localStorage.removeItem(clave);
  } catch {
    // Almacenamiento bloqueado: se trata como no pospuesto.
  }
  return false;
}

function posponer(clave: string): void {
  pospuestosEnMemoria.add(clave);
  try {
    window.localStorage.setItem(clave, String(Date.now() + POSPONER_MS));
  } catch {
    // Sin almacenamiento solo dura lo que la página abierta.
  }
}

/** Aquí se pueden añadir llaves, ninguna sirve en esta dirección y aún cabe otra. */
function faltaLlaveAqui(lista: ListaLlaves): boolean {
  const host = lista.hostActual.toLowerCase();
  return (
    lista.altaAqui !== false &&
    lista.llaves.length < MAX_LLAVES &&
    !lista.llaves.some((l) => l.host.toLowerCase() === host)
  );
}

/** true desde `ms` después de que `activo` pase a true; ya no vuelve a false. */
function useRetraso(activo: boolean, ms: number): boolean {
  const [listo, setListo] = useState(false);
  useEffect(() => {
    if (!activo || listo) return;
    const espera = window.setTimeout(() => setListo(true), ms);
    return () => window.clearTimeout(espera);
  }, [activo, listo, ms]);
  return listo;
}

/** El foco no se queda en un botón que desaparece: va al contenido de la página. */
function focoAlContenido(): void {
  document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });
}

export function AvisoLlaveAcceso({
  base,
  area,
  cuenta,
  className = '',
  devolverFoco = focoAlContenido,
}: {
  base: BaseLlaves;
  /** Área del aviso: «Ahora no» en el panel no lo aparta en «Mi buzón». */
  area: 'panel' | 'mi-buzon';
  /** Usuario del panel o buzón: lo pospuesto es de esa cuenta en este navegador. */
  cuenta?: string;
  /** Espacio que lo separa de lo de alrededor; se pliega con él. */
  className?: string;
  /** Adónde va el foco si estaba en el aviso al cerrarse. */
  devolverFoco?: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const regionRef = useRef<HTMLElement>(null);
  const tituloId = useId();
  const textoId = useId();
  // Ni el soporte del navegador ni la dirección cambian con la página abierta.
  const [disponible] = useState(llavesDisponibles);
  const [clave] = useState(() => clavePosponer(area, cuenta, window.location.hostname.toLowerCase()));
  const [pospuesto] = useState(() => estaPospuesto(clave));
  const [cerrado, setCerrado] = useState(false);

  // La misma consulta que la tarjeta «Llaves de acceso»: al añadir una aquí
  // la tarjeta se actualiza, y al añadirla allí este aviso se retira solo.
  const lista = useQuery({
    queryKey: claveLlaves(base),
    queryFn: () => api.get<ListaLlaves>(`${base}/llaves`),
    enabled: disponible && !pospuesto,
  });
  // Si la consulta falla (sesión, dirección…), no se ofrece nada.
  const falta = lista.isSuccess && faltaLlaveAqui(lista.data);
  const listo = useRetraso(falta, RETRASO_MS);

  const anadir = useMutation({
    mutationFn: () => registrarLlave(base),
    onSuccess: async () => {
      cerrar();
      toast('ok', 'Se ha añadido la llave de acceso.');
      await queryClient.invalidateQueries({ queryKey: claveLlaves(base) });
    },
  });

  function cerrar() {
    // También si el foco se ha perdido: el botón ocupado se desactiva mientras
    // el navegador crea la llave, y al terminar el foco queda en el <body>.
    const activo = document.activeElement;
    const sinSitio = !activo || activo === document.body;
    const conFoco = sinSitio || (regionRef.current?.contains(activo) ?? false);
    setCerrado(true);
    if (conFoco) devolverFoco();
  }

  function ahoraNo() {
    posponer(clave);
    cerrar();
  }

  function alPulsarTecla(e: KeyboardEvent<HTMLElement>) {
    // Escape equivale a «Ahora no», salvo con el diálogo del navegador abierto.
    if (e.key !== 'Escape' || anadir.isPending) return;
    e.preventDefault();
    ahoraNo();
  }

  const abierto = disponible && !pospuesto && !cerrado && falta && listo;
  // El panel se ha abierto por una dirección en la que no se registran llaves:
  // el error dice cuál es la buena y solo queda «Ahora no».
  const sinAltaAqui = anadir.error instanceof ApiError && anadir.error.code === 'passkey_host';

  return (
    <Desplegable abierto={abierto} className={className}>
      <section
        ref={regionRef}
        role="region"
        aria-labelledby={tituloId}
        aria-describedby={textoId}
        onKeyDown={alPulsarTecla}
        className="hoja-panel overflow-hidden rounded-xl border border-regla bg-hoja [container-type:inline-size]"
      >
        <div className="flex flex-col gap-4 p-4 [@container(min-width:42rem)]:flex-row [@container(min-width:42rem)]:items-center [@container(min-width:42rem)]:gap-6">
          <div className="flex min-w-0 flex-1 items-start gap-3.5">
            <Tesela icono={FingerprintPattern} tamano="pequena" />
            <div className="min-w-0">
              <h2 id={tituloId} className="text-md font-semibold text-tinta">
                Accede sin contraseña
              </h2>
              <p id={textoId} className="mt-0.5 max-w-[60ch] text-base text-tinta-2">
                Añade una llave de acceso y accede con la huella, la cara o el PIN de tu dispositivo.
              </p>
            </div>
          </div>
          {/* En una fila, «Ahora no» a la izquierda de la acción; si no caben,
              la acción queda arriba (wrap-reverse) y las dos a todo el ancho. */}
          <div className="flex shrink-0 flex-wrap-reverse gap-2">
            <Button
              type="button"
              variant="plano"
              disabled={anadir.isPending}
              onClick={ahoraNo}
              className={`grow [@container(min-width:42rem)]:grow-0 ${TACTIL}`}
            >
              Ahora no
            </Button>
            {!sinAltaAqui && (
              <Button
                type="button"
                variant="principal"
                busy={anadir.isPending}
                onClick={() => anadir.mutate()}
                className={`grow [@container(min-width:42rem)]:grow-0 ${TACTIL}`}
              >
                Añadir llave de acceso
              </Button>
            )}
          </div>
        </div>
        {anadir.isError && (
          <div className="px-4 pb-4">
            <AvisoError>{mensajeErrorLlave(anadir.error, 'registrar')}</AvisoError>
          </div>
        )}
      </section>
    </Desplegable>
  );
}

/* ------------------------------ Desplegable -------------------------------- */

type Fase = 'entrando' | 'visible' | 'saliendo';

/** Al acabar de entrar queda visible; al acabar de salir, se retira. */
function terminarFase(fase: Fase, setFase: (f: Fase) => void, setMontado: (m: boolean) => void): void {
  if (fase === 'entrando') setFase('visible');
  else if (fase === 'saliendo') setMontado(false);
}

/**
 * Monta el contenido al abrirse y lo retira cuando ha terminado de plegarse.
 * Las animaciones (y su versión de 1 ms con movimiento reducido) están en
 * styles.css (`.desplegable`).
 */
function Desplegable({ abierto, className, children }: { abierto: boolean; className: string; children: ReactNode }) {
  const [montado, setMontado] = useState(abierto);
  const [fase, setFase] = useState<Fase>('entrando');

  // Ajuste del estado al cambiar `abierto`, durante el render (sin un render
  // intermedio con la fase vieja).
  if (abierto && (!montado || fase === 'saliendo')) {
    setMontado(true);
    setFase('entrando');
  } else if (!abierto && montado && fase !== 'saliendo') {
    setFase('saliendo');
  }

  // Por si el final de la animación no llega (pestaña en segundo plano,
  // animaciones desactivadas): pasado su tiempo, se da por terminada.
  useEffect(() => {
    if (!montado || fase === 'visible') return;
    const espera = window.setTimeout(() => terminarFase(fase, setFase, setMontado), MARGEN_ANIMACION_MS);
    return () => window.clearTimeout(espera);
  }, [montado, fase]);

  if (!montado) return null;

  const animacion = fase === 'entrando' ? 'desplegable-entrada' : fase === 'saliendo' ? 'desplegable-salida' : '';
  return (
    <div
      className={`desplegable ${animacion} ${fase === 'saliendo' ? 'pointer-events-none' : ''}`}
      aria-hidden={fase === 'saliendo' || undefined}
      onAnimationEnd={(e) => {
        // Solo cuenta la del hueco; la de la tarjeta también sube hasta aquí.
        if (e.target === e.currentTarget) terminarFase(fase, setFase, setMontado);
      }}
    >
      <div>
        <div className={className}>{children}</div>
      </div>
    </div>
  );
}
