/*
 * mailway_remitente: «Redirigir» conserva el remitente original y el servidor
 * de correo lo rechazaría siempre. El menú no lo muestra (mailway_remitente.css)
 * y, si se pide igualmente (un atajo, otro tema), se explica y no se abre.
 */
if (window.rcmail) {
  rcmail.addEventListener('beforebounce', function () {
    rcmail.display_message(rcmail.get_label('redirigir', 'mailway_remitente'), 'notice');
    return false;
  });
}
