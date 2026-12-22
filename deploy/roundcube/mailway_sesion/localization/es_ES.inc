<?php

$labels = [];
// Lo habitual es que la contraseña se haya cambiado (desde el panel o «Mi
// buzón»), pero un buzón suspendido da el mismo rechazo: el texto vale para
// los dos sin afirmar la causa.
$labels['clave_cambiada'] = 'Su contraseña ya no es válida (puede que haya cambiado) y la sesión se ha cerrado. Vuelva a acceder.';
// Casilla de la pantalla de acceso, sin marcar por defecto.
$labels['recordar'] = 'Recordarme durante 7 días';
// Una sesión con «Recordarme» que ha llegado a sus 7 días.
$labels['recordar_caducada'] = 'Su sesión ha caducado. Vuelva a acceder.';
