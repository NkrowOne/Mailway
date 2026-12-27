# Estado de acceso pendiente de conciliación

Referencia complementaria a [Integraciones de Mailway](INTEGRACIONES.md).

- `features.suspensionPending: true` anuncia que las vistas del cliente incluyen `client.suspensionPending`.
- `suspended` expresa el estado elegido para el cliente; `suspensionPending` indica si falta conciliarlo con el motor de correo. Para dar por aplicado el cambio, comprobar también que el segundo campo sea `false`.
- El campo se consulta en la ficha, la búsqueda por referencia externa y el resumen de integración. El formato anterior del resultado de suspensión se conserva.
- El vigilante retoma la conciliación cada diez minutos cuando el motor responde y no está en mantenimiento. Si sigue pendiente, se abre un aviso de administración. Repetir el cambio sigue siendo válido.
- Reactivar un cliente conserva el estado individual de sus buzones. El cierre de recepción y la eliminación de datos siguen siendo operaciones distintas.

**Compatibilidad:** un integrador que desconozca esta capacidad puede seguir usando las respuestas de la API anterior. Si la capacidad está anunciada, no mostrar una operación pendiente como completada.
