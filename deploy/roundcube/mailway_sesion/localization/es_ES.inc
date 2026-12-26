<?php

$labels = [];
// Lo habitual es que la contraseña se haya cambiado (desde el panel o «Mi
// buzón»), pero un buzón suspendido da el mismo rechazo: el texto vale para
// los dos sin afirmar la causa.
$labels['clave_cambiada'] = 'Tu contraseña ya no es válida, posiblemente porque ha cambiado, y la sesión se ha cerrado. Vuelve a acceder.';
// Casilla de la pantalla de acceso, sin marcar por defecto.
$labels['recordar'] = 'Recordarme durante 7 días';
// Una sesión con «Recordarme» que ha llegado a sus 7 días.
$labels['recordar_caducada'] = 'Tu sesión ha caducado. Vuelve a acceder.';
