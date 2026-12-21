<?php

$labels = [];
$labels['boton'] = 'Usar llave de acceso';
// El código de un solo uso no existe, caducó (2 minutos), ya se usó o el
// estado no coincide (el enlace se abrió en otro navegador o es de otra
// persona). En todos los casos basta con volver a empezar.
$labels['enlace'] = 'El enlace para acceder con tu llave de acceso ha caducado o ya se ha usado. Vuelve a intentarlo.';
$labels['fallo'] = 'No se ha podido acceder con tu llave de acceso. Vuelve a intentarlo o accede con tu contraseña.';
$labels['portal'] = 'En este momento no es posible acceder con llave de acceso. Vuelve a intentarlo en unos minutos o accede con tu contraseña.';
$labels['caducada'] = 'La sesión que iniciaste con tu llave de acceso ha caducado. Vuelve a acceder.';
// El servidor de correo dejó de aceptar la contraseña temporal antes de
// tiempo: el panel la retira al borrar la llave, al cambiar la contraseña del
// buzón o al abrirse demasiadas sesiones. El texto no afirma la causa.
$labels['terminada'] = 'La sesión que iniciaste con tu llave de acceso ya no es válida y se ha cerrado. Vuelve a acceder.';

// Añadir una llave desde el correo: el aviso de la bandeja (textos comunes con
// el panel y «Mi buzón»), la sección de Preferencias y los avisos de la acción.
$labels['aviso_titulo'] = 'Accede sin contraseña';
$labels['aviso_texto'] = 'Añade una llave de acceso y accede con la huella, la cara o el PIN de tu dispositivo.';
$labels['anadir'] = 'Añadir llave de acceso';
$labels['anadir_otra'] = 'Añadir otra llave';
$labels['ahora_no'] = 'Ahora no';
$labels['seccion'] = 'Llaves de acceso';
$labels['pref_texto'] = 'Accede a tu correo con la huella, la cara o el PIN de tu dispositivo, sin escribir la contraseña.';
$labels['pref_tiene'] = 'Ya tienes una llave de acceso para este correo.';
// Sesión abierta con llave o con una contraseña de aplicación: el panel solo
// acepta la contraseña principal.
$labels['pref_principal'] = 'Para añadir una llave de acceso, accede a tu correo con tu contraseña principal o hazlo desde «Mi buzón».';
$labels['pref_principal_otra'] = 'Para añadir otra llave, accede a tu correo con tu contraseña principal o hazlo desde «Mi buzón».';
$labels['ir_mi_buzon'] = 'Accede a «Mi buzón»';
$labels['alta_hecha'] = 'Se ha añadido la llave de acceso.';
$labels['alta_aplicacion'] = 'Para añadir una llave de acceso, accede a tu correo con tu contraseña principal.';
// La contraseña de la sesión ya no coincide con la del buzón (se cambió por
// fuera después de acceder).
$labels['alta_contrasena'] = 'No se ha podido comprobar tu contraseña. Cierra la sesión y vuelve a acceder.';
$labels['alta_intentos'] = 'Se han realizado demasiados intentos. Espera unos minutos y vuelve a intentarlo.';
$labels['alta_sin_comprobar'] = 'No se puede comprobar tu contraseña en este momento. Añade la llave desde «Mi buzón».';
$labels['alta_limite'] = 'Ya tienes el máximo de llaves de acceso. Elimina alguna en «Mi buzón» para añadir otra.';
$labels['alta_no_disponible'] = 'Las llaves de acceso no están disponibles para tu correo.';
$labels['alta_fallo'] = 'En este momento no se puede añadir una llave de acceso. Vuelve a intentarlo en unos minutos.';
