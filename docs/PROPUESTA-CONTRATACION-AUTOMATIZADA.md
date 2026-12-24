# Propuesta: contratación de correo, puesta en marcha y reconciliación de servicios

**Estado:** propuesta para revisión; no cambia el comportamiento de Mailway ni implica que se hayan desplegado cambios.  
**Referencia examinada:** rama `main`, commit `3e30a72449e1cd5ed28a4d7d36fb54e18ea51a1b` (24 de diciembre de 2026).  
**Alcance:** Mailway como proveedor de capacidad de correo en un flujo comercial que orquesta Skyway. El catálogo, los pagos y la relación contractual pertenecen al sistema comercial que invoca Skyway, no a Mailway. Las referencias a ese sistema son requisitos de integración, no una auditoría de sus repositorios.

## 1. Componentes que ya existen y conviene conservar

| Capacidad | Evidencia y contrato existente |
|---|---|
| Alta idempotente y asociación de clientes | [Referencia de integración](INTEGRACIONES.md#22-rutas-pensadas-para-integraciones), [implementación](../server/src/modules/integrations.ts), [pruebas](../server/test/integrations.test.ts): `externalRef` y `clients/ensure`, búsqueda por referencia y resumen. |
| Capacidad contratada y ciclo de vida | [Gestión desde Skyway](INTEGRACIONES.md#36-gestión-desde-skyway-y-el-área-de-clientes-de-nubimio), [clientes](../server/src/modules/clients.ts), [pruebas de buzones contratados](../server/test/buzones-contratados.test.ts), [gestión Skyway](../server/test/gestion-skyway.test.ts). Capacidad expresada como cantidad absoluta, límites aplicados por el servidor, baja no destructiva. |
| Propiedad y DNS | [Integraciones](INTEGRACIONES.md), [dominios](../server/src/modules/domains.ts), [pruebas de dominios](../server/test/domains.test.ts), [Cloudflare](../server/test/cloudflare.test.ts). La propiedad precede a la creación de buzones y los cambios DNS requieren respetar los registros existentes. |
| Acceso y autogestión | [Cuenta Nubimio](INTEGRACIONES.md), [puesta en marcha](../web/src/pages/PuestaEnMarcha.tsx), [pruebas SSO](../server/test/sso.test.ts), [cuenta Nubimio obligatoria](../server/test/cuenta-nubimio-obligatoria.test.ts). Separar acceso del administrador del cliente del acceso de titulares de buzones. |
| Entrega de avisos | [API de envío](API.md), [pruebas transaccionales](../server/test/transactional.test.ts), [reintentos](../server/test/envio-reintentos.test.ts). Reintentos con identidad de operación, seguimiento del resultado, sin duplicar avisos. |
| Calidad de entrega | [CI](../.github/workflows/ci.yml), [pila](../.github/workflows/stack.yml), [pila nocturna](../.github/workflows/pila-noche.yml), [parches](../.github/workflows/parches-automaticos.yml), [Dependabot](../.github/dependabot.yml), [seguridad](SEGURIDAD.md). No sustituir estas comprobaciones; ampliarlas. |

## 2. Contrato funcional de extremo a extremo (propuesto)

El estado contractual no se deduce de la creación de un recurso. Una misma orden puede pasar por diferentes esperas legítimas (pago confirmado, DNS, propagación, motor, entrega de bienvenida). Skyway debe reconciliar el estado deseado con lo observado en Mailway. Cada transición persistida tiene causa, fecha, referencia de contrato y versión de la orden; no guarda credenciales ni enlaces de un solo uso.

| Estado objetivo | Acción | Condición verificable para avanzar |
|---|---|---|
| Pendiente de confirmación | Validar producto, plan y cantidad en el catálogo comercial; registrar aceptación y condición de pago aplicable. | Confirmación verificada por el sistema comercial, o política explícita para alta sin pago inicial. |
| Preparando | Resolver la referencia externa estable y asegurar el cliente con el plan correspondiente. Aplicar capacidad autorizada. | Un cliente identificable y una lectura de vuelta que concuerda con plan y capacidad autorizados. Todas las operaciones se pueden repetir. |
| Pendiente de dominio | Guiar prueba propiedad, configuración DNS y verificación; con el proveedor integrado aplicar solo cambios autorizados. | Propiedad confirmada y registros mínimos de recepción, autenticación y envío correctos, o espera visible. No automatizar cambios destructivos de MX. |
| Configurando | Crear solo los buzones elegidos/contratados, no todos los posibles por defecto; permitir al titular configurar dispositivos. | Recursos reales coinciden con la selección y la cuota; se verifica acceso permitido y función del motor en pruebas de aceptación. |
| Listo | Mostrar al cliente acceso mediante cuenta Nubimio y guía de puesta en marcha; notificar vía autorizada. | Contrato y capacidad conciliados; DNS/motor en condiciones de uso; bienvenida registrada y reintentable. |
| Cambio de capacidad | Sustituir la cantidad por el nuevo valor completo, validar plan y conservar datos existentes si hay uso por encima del nuevo límite. | Lectura posterior coincide; se muestra tarea de reducción de uso, si procede. |
| Suspendido / baja | Seguir política comercial explícita: suspensión de acceso, recepción temporal o cierre definitivo de recepción, conservación y exportación. | Operación conciliada con motor; la baja no implica destrucción de datos. Retención/borrado son operaciones separadas y autorizadas. |
| Excepción recuperable | Clasificar 429/503, fallo de red, DNS o motor frente a validación/conflicto; programar reintento con espera creciente y límite. | Recuperación automática o tarea visible con motivo, próximo intento y opción de asistencia. |

**Límite del flujo sin intervención:** el cliente puede necesitar demostrar control de su dominio, autorizar modificación de DNS o configurar dispositivos. No se debe falsear el estado «Listo» ni saltarse esas pruebas para automatizar el alta.

## 3. Backlog priorizado de implementación

### P0 — Contrato de alta consistente y reconciliación (Mailway + integrador)

- [ ] Definir en las dos API la referencia externa (estable e inmutable), producto/plan, cantidad y versión del cambio. Documentar diferencia entre crear y modificar un cliente; no sobrescribir ajustes existentes con un reintento de alta.
- [ ] Ofrecer una operación de aprovisionamiento inicial consistente con la capacidad autorizada, o mantener el alta en preparación hasta que plan, cantidad y estado estén conciliados. Conservar compatibilidad de las rutas actuales de gestión y detectar la nueva capacidad mediante `features`.
- [ ] Definir respuesta de operación (resultado esperado, identidad externa, estado, versión, errores recuperables), lectura posterior de estado y política de reintentos. Un éxito HTTP no sustituye la comprobación funcional del resultado.
- [ ] No introducir nuevas rutas de pago en Mailway: la confirmación comercial es responsabilidad del integrador (especificar su contrato fuera de este repositorio).

**Criterios/tests:** misma orden 10 veces y concurrentemente → un cliente, cuota final exacta; respuesta perdida entre pasos → recuperar estado sin crear duplicados; alta sin confirmación comercial no se presenta como lista; evento antiguo o duplicado no revierte la capacidad más reciente; caída temporal del motor → recuperación verificable; repetir una solicitud de cambio converge. Extender `server/test/integrations.test.ts`, `server/test/buzones-contratados.test.ts`, `server/test/gestion-skyway.test.ts` y añadir pruebas de contrato de integración.

### P0 — Suspensión, reactivación y baja conciliables (Mailway + integrador)

- [ ] Distinguir intención comercial, configuración persistida y resultado observado del motor; consumir resultado de suspensión y recepción de la API de gestión. Mostrar estado pendiente o error hasta convergencia.
- [ ] Diseñar tareas de conciliación periódica y reconciliación al reinicio; usar una revisión de operación por cliente y evitar aplicar respuestas/eventos obsoletos.
- [ ] Documentar política de impago/cancelación separando suspensión reversible, cierre de recepción y retención; la eliminación requiere autorización aparte.

**Criterios/tests:** simular error parcial al suspender, reintentar sin efectos duplicados y verificar resultado del motor; reactivación recupera la recepción según contrato; bajar cuota por debajo del uso no elimina buzones ni correo; no se pierde información ante reinicio. Ampliar `server/test/suspensiones.test.ts` y `server/test/recepcioncerrada.test.ts`.

### P1 — DNS y puesta en marcha guiados por estado (Mailway + integrador)

- [ ] Exponer un resumen de lo que falta para iniciar servicio que distinga propiedad, DNS, propagación, disponibilidad del motor y acciones del usuario.
- [ ] Reutilizar comprobaciones de dominio y la integración Cloudflare; en proveedor externo dar pasos exactos y comprobar automáticamente la propagación. Registrar la causa de espera sin almacenar tokens DNS o enlaces temporales en los eventos.
- [ ] Mostrar progreso persistido en la puesta en marcha y recuperar el paso tras reconectar; la reanudación no recrea invitaciones ni buzones.

**Criterios/tests:** TXT ausente → espera; TXT válido → continuar; DNS externo o conflicto MX → pasos guiados sin cambios destructivos; fallo transitorio → reintento; reinicio de la UI → mismo paso. Ampliar `server/test/domains.test.ts`, `server/test/comprobacion-dns.test.ts` y `server/test/reinicio-puesta-en-marcha.test.ts`.

### P1 — Identidad, mínima autoridad y trazabilidad (Mailway + integrador)

- [ ] Especificar un límite de confianza documentado para las APIs de aprovisionamiento; evaluar credenciales dedicadas de máquina limitadas a las operaciones requeridas, con rotación solapada, revocación y separación de credenciales de envío.
- [ ] Mantener identidad Nubimio y las reglas de aislamiento y caducidad de acceso; no duplicar cuentas ni solicitar contraseñas de buzones en el sistema comercial.
- [ ] Correlacionar orden, referencia de cliente y operación en la actividad de administración; filtrar datos personales innecesarios, credenciales y contenido de correo. Definir políticas de retención y consultas de diagnóstico sin datos reales.
- [ ] Usar una bandeja de salida de avisos en el orquestador: entrega, fallo recuperable y estado incierto separados; retry con clave estable según [API.md](API.md).

**Criterios/tests:** las credenciales se rotan sin interrumpir aprovisionamiento y se revocan efectivamente; pruebas negativas de permisos y aislamiento por cliente; actividad vinculada a la orden sin secretos; repetir la entrega tras un timeout no produce correos duplicados durante la ventana documentada; errores inciertos quedan visibles para conciliación. Ampliar pruebas de `tokens`, `auth-sessions`, `aislamiento-rutas`, `audit`, `transactional` y `envio-reintentos`.

### P1 — CI y seguridad de la cadena de suministro (Mailway)

- [ ] Añadir una prueba automatizada de contrato comercial que encadene alta, capacidad, DNS simulado, SSO, cambio, suspensión y reactivación usando servicios de prueba; no usar cuentas, dominios ni infraestructura de clientes.
- [ ] Mantener los actuales jobs de CI y la pila de correo; incorporar controles de análisis de dependencias, secretos, código e imagen de forma gradual (primero línea base, después bloquear nuevas incidencias altas/críticas según política); publicar resultados para revisión de mantenedores.
- [ ] Establecer controles requeridos por versión de commit y una política de actualización automatizada con rollback; probar que los controles de seguridad requeridos se evalúan antes de integrar un parche automático.
- [ ] Generar inventario de componentes de la imagen (SBOM) y registrar versiones de artefactos; ejecutar ejercicios de restauración y verificar salud post-actualización en entorno aislado.

**Criterios/tests:** una comprobación requerida en espera o fallida impide integrar; los permisos de CI permanecen mínimos y las acciones externas se fijan a revisiones verificables; una actualización de dependencia conserva los tests de contrato; la restauración de un entorno descartable conserva las invariantes. Conservar los tiempos límite y separar el trabajo más pesado en ejecución programada.

### P2 — Operación y documentación

- [ ] Añadir guía de estados comerciales enlazada desde `README.md`, `docs/INTEGRACIONES.md` y el plan técnico una vez implementado; identificar responsables y alertas de órdenes atascadas.
- [ ] Normalizar plantilla de PR: motivación, alcance, evidencia, riesgo, migración/compatibilidad, pruebas y recuperación; documentar hallazgos sensibles por canal privado, no en PR públicos.
- [ ] Medir tiempo hasta lista, porcentaje de altas sin intervención, reintentos, causas de espera, divergencias de cuota y tiempo de recuperación. No enviar telemetría de correo o identidad a servicios externos.

## 4. Secuencia recomendada de PRs de implementación

1. **Contrato y fixtures de pruebas** (primero): estado deseado/observado, revisión, errores normalizados y casos de repetición.
2. **Alta/capacidad + reconciliación de cambios** (P0): compatible con las versiones previas, lectura de estado y pruebas de concurrencia; revisar junto con Skyway.
3. **Ciclo de suspensión/reactivación/baja** (P0): comprobación de salud del motor y trabajos recuperables.
4. **Puesta en marcha y avisos** (P1): DNS, progreso, entrega y SSO; pruebas de resultado incierto.
5. **Calidad y cadena de suministro** (P1): controles CI, evidencia, pruebas de reversión.
6. **Guía operativa y métricas** (P2): procedimiento de excepción y cambios de contrato.

Ninguno de estos pasos requiere activar pagos reales ni desplegar correos de prueba en producción. La prueba integral requiere un integrador de prueba, un entorno Mailway desechable y casos simulados de confirmación comercial. No se propone fusión automática de estas funcionalidades.

## 5. Alcance y validación de esta revisión

Revisión estática de código, documentación, pruebas existentes y configuración CI; no se han ejecutado los tests ni escaneos activos, no se ha consultado infraestructura de producción y no se han evaluado secretos/configuración de rama privados. No se afirma que la contratación esté automatizada de extremo a extremo ni que el sistema esté libre de vulnerabilidades. La revisión de seguridad operativa y hallazgos sensibles debe tratarse privadamente.

En la revisión inicial de PRs no había PR abierto; los recientes #271, #272, #273, #274 y #276 ya tratan mejoras de envío, límites y webmail. No duplicar esos trabajos: las propuestas anteriores son ampliaciones de pruebas e integración del ciclo contractual.
