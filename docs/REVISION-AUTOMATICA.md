# Revisión automática de seguridad

Complementa Dependabot semanal, CI de panel y Pila de correo. Diario a 03:21 UTC npm y semanal lunes 04:37 UTC imágenes, ejecución manual sólo main de Mailway. No cambia el auto-merge actual, no despliega ni inicia servicios. npm consulta los avisos del registro público sólo sobre el lock ya público de Mailway, workspaces server/web, sin scripts, instalación ni .npmrc/tokens. Para privados utilizar el vigilante OSV offline central de Skyway-tools (#25), no este flujo.

Trivy oficial fijado por versión y SHA analiza la imagen del panel construida desde el commit, la base y referencias de ambas topologías y todos los motores, incluyendo auxiliares. Se verifica la cobertura contra Compose resuelto con información ficticia y se deduplican referencias. El escaneo utiliza ID local de imagen, base pública descargada antes, sin telemetría ni resolución remota de dependencias. Sólo Linux amd64; otras arquitecturas pendientes. No se monta el servidor ni .env local. Si falta una imagen, falla el análisis completo y no se sube un informe parcial.

Los resultados detallados SARIF se envían únicamente a Security del repositorio en main. No hay artefactos públicos ni anotaciones de PR, ni publicación de informes crudos. Actions sólo registra cifras agregadas y estado. Un resultado completo con avisos prioritarios (2) requiere triaje privado, no una nueva incidencia por cada ejecución; 0 completo sin prioridad, 1 incompleto. Validar alcance/versión y aplicar correcciones revisadas. No se modifica la facturación ni configura ningún runner.

Local, checkout público dedicado, sin datos de producción:
```sh
umask 077
node --test scripts/seguridad/informes.test.mjs
node scripts/seguridad/informes.mjs npm /ruta/privada/nuevo.sarif
bash scripts/seguridad/imagenes.sh /ruta/privada/directorio-de-analisis
```
No usar rutas de repositorio para resultados, no compartir reportes en PRs públicos. La primera ejecución en GitHub debe confirmar recepción y visibilidad restringida de Security. Si falla, revisar en runner privado dedicado. Escaneo de avisos conocidos, no certificación, SAST ni secret scanning. Continúa revisión de seguridad independiente.
