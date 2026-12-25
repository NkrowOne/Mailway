# Cambiar el estado de varios buzones

En «Buzones», el cliente puede seleccionar correo propio, revisar direcciones y confirmar la suspensión o reactivación en un lote. No se eliminan mensajes ni cuentas. Suspender impide entrar y enviar; los mensajes siguen llegando.

## Integraciones

`features.bulkMailboxStatus: true` de la información de integración anuncia `POST /api/mailboxes/bulk-status`.

Cuerpo: `{ "mailboxIds": ["<id>", "<id>"], "status": "suspended" }`. El otro estado admitido es `active`. Una selección contiene de 1 a 100 identificadores distintos de un mismo cliente.

La API aplica las reglas de acceso y estado de la edición individual. Antes de empezar comprueba toda la selección; una selección no autorizada, inválida o entre clientes no aplica cambios. No reactiva buzones de una cuenta suspendida. Una operación puede quedar parcialmente aplicada si falla el motor. La respuesta enumera cada resultado: `{ results: [{ id, ok, status?, code?, error? }], applied, failed }`. No dar por hecho el éxito de todos si `failed` es mayor que cero. Consultar de nuevo el listado y repetir los pendientes es seguro: la operación expresa un estado deseado, no una inversión o incremento.

Las versiones anteriores siguen admitiendo editar buzones uno a uno. La selección de un lote no modifica el plan comercial ni el estado de suspensión del cliente.
