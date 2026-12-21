/*
 * mailway_spam: en la lista de Spam, una nota con el borrado automático y el
 * botón «Vaciar Spam» (el vaciado de carpeta de Roundcube, que pide
 * confirmación). Fuera de Spam no se muestra.
 */
if (window.rcmail) {
  (function () {
    function nota() {
      var datos = rcmail.env.mailway_spam;
      var caja = document.getElementById('mailway-spam-nota');
      if (!datos || !datos.carpeta) return;
      if (rcmail.env.mailbox !== datos.carpeta) {
        if (caja) caja.hidden = true;
        return;
      }
      if (!caja) {
        var lista = document.getElementById('messagelist-content') || document.getElementById('messagelist');
        if (!lista || !lista.parentNode) return;
        caja = document.createElement('div');
        caja.id = 'mailway-spam-nota';
        caja.className = 'mailway-spam-nota';
        caja.setAttribute('role', 'note');
        var texto = document.createElement('span');
        texto.className = 'mailway-spam-nota-texto';
        if (datos.dias > 0) {
          texto.textContent = rcmail.get_label('nota', 'mailway_spam').replace('$dias', String(datos.dias));
        }
        var boton = document.createElement('button');
        boton.type = 'button';
        boton.className = 'btn btn-secondary btn-sm mailway-spam-vaciar';
        boton.textContent = rcmail.get_label('vaciar', 'mailway_spam');
        boton.addEventListener('click', function () {
          rcmail.command('purge');
        });
        caja.appendChild(texto);
        caja.appendChild(boton);
        lista.parentNode.insertBefore(caja, lista);
      }
      caja.hidden = false;
      var vaciar = caja.querySelector('button');
      if (vaciar) vaciar.disabled = !(rcmail.env.messagecount > 0);
    }

    rcmail.addEventListener('init', nota);
    rcmail.addEventListener('listupdate', nota);
  })();
}
